import { makeRng, deriveSeed } from '../core/rng';
import type { CampusUse, Plot } from '../model/types';

// Dwellings and business units per plot, calibrated to the resident target.
//
// Houses (terrace, semi, detached, villa) always hold one dwelling. Calibration moves only three
// levers: tenement floors (3-5, bias applied to a per-plot draw), flats block size (4-24) and
// tower size (40-120). Each plot keeps a fixed uniform draw per lever, so a lever shifts every
// plot of its type smoothly and the result is a pure function of (plots, lever state).
//
// The flats and tower floors were 6 and 60 until generator version 2. With 150,000+ plots, most of
// them single-dwelling houses, every lever sat at its floor on several full-size seeds and
// residents still landed at 757-778k, out of reach of the 725k target and close to the 800k cap.
// Four-in-a-block cottage flats and 40-flat slab towers give the calibration room to come down.
//
// A station entrance (`Plot.entrance`) is one business unit. A tenement hosting it has given up flat 0/1, the left
// ground-floor flat; a shop with flats has given up its shop, and keeps every flat.
//
// Halls of residence are fixed: a hall's dwellings are shared student flats of BEDS_PER_FLAT study bedrooms
// (ceil(beds / 5)), and each bed is one resident. Calibration aims the other dwellings at the target less the
// hall beds, so the levers absorb the students.

export const PEOPLE_PER_DWELLING = 2.1;
export const TARGET_RESIDENTS = 725_000;
const TOLERANCE = 0.05;
const MAX_PASSES = 10;

/** Width of a tenement's close (m), the stair between the two front flats of a landing. */
export const TENEMENT_CLOSE_W = 3;
/** Study bedrooms per shared flat in a hall of residence. */
export const BEDS_PER_FLAT = 5;
/** Business units (workplaces) in a campus building, by use. */
const CAMPUS_UNITS: Record<CampusUse, number> = { main: 40, department: 15, library: 6, union: 6, sports: 4, halls: 0 };

const FLATS_MIN = 4, FLATS_MAX = 24;
const TOWER_MIN = 40, TOWER_MAX = 120;
const FLOORS_MIN = 3, FLOORS_MAX = 5;

/**
 * Baseline distributions (not calibration levers). The brief fixes tenements at 2-3 doors and
 * shop_with_flats at 2-6 flats but not how often each value occurs. Uniform draws leave seeds 2 and
 * 3 about 2% above the 800k-resident cap even with every lever at its minimum, so smaller blocks
 * are made the common case: tenements have 2 doors with this probability (else 3), and
 * shop_with_flats flat counts 2..6 follow the cumulative weights below (35/30/20/10/5%).
 */
export const TENEMENT_TWO_DOORS_P = 0.7;
export const SHOP_FLATS_CUMULATIVE: readonly number[] = [0.35, 0.65, 0.85, 0.95, 1];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

interface Levers { floorBias: number; flats: number; tower: number }

/** Per-plot lever draws in [0, 1). */
function draws(p: Plot, base: number): { fl: number; fs: number; tw: number; bu: number } {
  const r = makeRng((p.seed ^ base) >>> 0);
  return { fl: r.next(), fs: r.next(), tw: r.next(), bu: r.next() };
}

function tenementDwellings(u: number, doorsU: number, bias: number): number {
  const floors = clamp(FLOORS_MIN + Math.floor(u * 3) + bias, FLOORS_MIN, FLOORS_MAX);
  const doors = doorsU < TENEMENT_TWO_DOORS_P ? 2 : 3;
  return floors * doors;
}

/** Doors per landing of a tenement plot (2 or 3): fixed by the plot and the city seed, whatever its floors. */
export function tenementDoors(seed: number, p: Plot): number {
  return draws(p, deriveSeed(seed, 'units')).fs < TENEMENT_TWO_DOORS_P ? 2 : 3;
}

function dwellingsFor(p: Plot, d: { fl: number; fs: number; tw: number }, L: Levers): number {
  switch (p.type) {
    case 'terrace': case 'semi': case 'detached': case 'villa': return 1;
    case 'tenement': return tenementDwellings(d.fl, d.fs, L.floorBias) - (p.entrance ? 1 : 0);
    case 'flats': return clamp(L.flats + Math.round((d.fs - 0.5) * L.flats * 0.5), FLATS_MIN, FLATS_MAX);
    case 'tower': return clamp(L.tower + Math.round((d.tw - 0.5) * 20), TOWER_MIN, TOWER_MAX);
    case 'shop_with_flats': { let k = 0; while (k < SHOP_FLATS_CUMULATIVE.length - 1 && d.fs >= SHOP_FLATS_CUMULATIVE[k]) k++; return 2 + k; }
    case 'halls': return Math.ceil((p.campus?.beds ?? 0) / BEDS_PER_FLAT);
    default: return 0;
  }
}

function businessFor(p: Plot, u: number): number {
  if (p.entrance) return 1;
  switch (p.type) {
    case 'shop': case 'shop_with_flats': return 1;
    case 'office': return 1 + Math.floor(clamp((p.s1 - p.s0) / 15, 0, 4) * (0.5 + u * 0.5));
    case 'industrial': case 'warehouse': case 'station': return 1;
    case 'hospital': case 'council': case 'police': case 'fire_station': case 'bus_depot': case 'rail_depot': return 1;
    case 'shopping_centre': return 30;
    case 'university': return p.campus ? CAMPUS_UNITS[p.campus.use] : 0;
    default: return 0;
  }
}

/**
 * Set dwellings and businessUnits on every plot. Calibrates (at most 10 passes, levers visited
 * in a seeded order) until residents (residentsOf) are within 5% of `targetResidents` x `sizeFactor`, then
 * keeps the best state seen. `maxPasses` 0 gives the uncalibrated start (for tests).
 * Plots of non-residential, gap and car-park types hold no dwellings.
 */
export function assignUnits(seed: number, plots: Plot[], targetResidents = TARGET_RESIDENTS, sizeFactor = 1, maxPasses = MAX_PASSES): void {
  const base = deriveSeed(seed, 'units');
  const rng = makeRng(base);
  const dr = plots.map((p) => draws(p, base));
  const L: Levers = { floorBias: 0, flats: 14, tower: 70 };
  let beds = 0;
  for (const p of plots) if (p.type === 'halls') beds += p.campus?.beds ?? 0;
  // dwellings outside the halls; hall beds count as residents one for one
  const target = (targetResidents * sizeFactor - beds) / PEOPLE_PER_DWELLING;
  const count = { tenement: 0, flats: 0, tower: 0 };
  for (const p of plots) if (p.type === 'tenement' || p.type === 'flats' || p.type === 'tower') count[p.type]++;
  const total = (): number => {
    let s = 0;
    for (let i = 0; i < plots.length; i++) if (plots[i].type !== 'halls') s += dwellingsFor(plots[i], dr[i], L);
    return s;
  };
  const order = [0, 1, 2];
  for (let i = 2; i > 0; i--) { const j = rng.int(0, i); const t = order[i]; order[i] = order[j]; order[j] = t; }
  let cur = total();
  // A pass can overshoot (levers clamp, rounding), so the closest state seen is kept and restored.
  let best = { L: { ...L }, err: Math.abs(cur - target) };
  for (let pass = 0; pass < maxPasses && Math.abs(cur - target) > TOLERANCE * target; pass++) {
    const lever = order[pass % 3];
    const delta = target - cur;
    if (lever === 0 && count.tenement) {
      const b = clamp(L.floorBias + (delta > 0 ? 1 : -1), -2, 2);
      L.floorBias = b;
    } else if (lever === 1 && count.flats) {
      L.flats = clamp(L.flats + Math.round(delta / count.flats), FLATS_MIN, FLATS_MAX);
    } else if (lever === 2 && count.tower) {
      L.tower = clamp(L.tower + Math.round(delta / count.tower), TOWER_MIN, TOWER_MAX);
    }
    cur = total();
    if (Math.abs(cur - target) < best.err) best = { L: { ...L }, err: Math.abs(cur - target) };
  }
  Object.assign(L, best.L);
  for (let i = 0; i < plots.length; i++) {
    const p = plots[i];
    p.dwellings = dwellingsFor(p, dr[i], L);
    p.businessUnits = businessFor(p, dr[i].bu);
  }
}

/** Residents: every dwelling outside the halls holds PEOPLE_PER_DWELLING, every hall bed one student. */
export function residentsOf(plots: Plot[]): number {
  let dwellings = 0, beds = 0;
  for (const p of plots) {
    if (p.type === 'halls') beds += p.campus?.beds ?? 0;
    else dwellings += p.dwellings;
  }
  return dwellings * PEOPLE_PER_DWELLING + beds;
}

/** Flat labels for a plot: tenement "f/d" (ground floor 0), flats and towers "Flat n", otherwise none. */
export function subUnits(p: Plot): string[] {
  const n = p.dwellings;
  if (n <= 0) return [];
  if (p.type === 'tenement') {
    // floors 3-5 x doors 2-3: every product is unique, so the split is recoverable from the whole close, counting
    // the flat a station has taken.
    const all = p.entrance ? n + 1 : n;
    const doors = all % 2 === 0 && all / 2 >= FLOORS_MIN && all / 2 <= FLOORS_MAX ? 2 : 3;
    const floors = all / doors;
    const out: string[] = [];
    for (let f = 0; f < floors; f++) for (let d = 1; d <= doors; d++) out.push(`${f}/${d}`);
    return p.entrance ? out.filter((u) => u !== '0/1') : out;
  }
  if (p.type === 'flats' || p.type === 'tower') {
    const out: string[] = [];
    for (let i = 1; i <= n; i++) out.push(`Flat ${i}`);
    return out;
  }
  return [];
}
