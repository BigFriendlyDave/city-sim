import { makeRng, deriveSeed } from '../core/rng';
import type { Plot } from '../model/types';

// Dwellings and business units per plot, calibrated to the resident target.
//
// Houses (terrace, semi, detached, villa) always hold one dwelling. Calibration moves only three
// levers: tenement floors (3-5, bias applied to a per-plot draw), flats block size (6-24) and
// tower size (60-120). Each plot keeps a fixed uniform draw per lever, so a lever shifts every
// plot of its type smoothly and the result is a pure function of (plots, lever state).

export const PEOPLE_PER_DWELLING = 2.1;
export const TARGET_RESIDENTS = 725_000;
const TOLERANCE = 0.05;
const MAX_PASSES = 10;

const FLATS_MIN = 6, FLATS_MAX = 24;
const TOWER_MIN = 60, TOWER_MAX = 120;
const FLOORS_MIN = 3, FLOORS_MAX = 5;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

interface Levers { floorBias: number; flats: number; tower: number }

/** Per-plot lever draws in [0, 1). */
function draws(p: Plot, base: number): { fl: number; fs: number; tw: number; bu: number } {
  const r = makeRng((p.seed ^ base) >>> 0);
  return { fl: r.next(), fs: r.next(), tw: r.next(), bu: r.next() };
}

function tenementDwellings(u: number, doorsU: number, bias: number): number {
  const floors = clamp(FLOORS_MIN + Math.floor(u * 3) + bias, FLOORS_MIN, FLOORS_MAX);
  const doors = doorsU < 0.7 ? 2 : 3;
  return floors * doors;
}

function dwellingsFor(p: Plot, d: { fl: number; fs: number; tw: number }, L: Levers): number {
  switch (p.type) {
    case 'terrace': case 'semi': case 'detached': case 'villa': return 1;
    case 'tenement': return tenementDwellings(d.fl, d.fs, L.floorBias);
    case 'flats': return clamp(L.flats + Math.round((d.fs - 0.5) * L.flats * 0.5), FLATS_MIN, FLATS_MAX);
    case 'tower': return clamp(L.tower + Math.round((d.tw - 0.5) * 20), TOWER_MIN, TOWER_MAX);
    case 'shop_with_flats': return d.fs < 0.35 ? 2 : d.fs < 0.65 ? 3 : d.fs < 0.85 ? 4 : d.fs < 0.95 ? 5 : 6;
    default: return 0;
  }
}

function businessFor(p: Plot, u: number): number {
  switch (p.type) {
    case 'shop': case 'shop_with_flats': return 1;
    case 'office': return 1 + Math.floor(clamp((p.s1 - p.s0) / 15, 0, 4) * (0.5 + u * 0.5));
    case 'industrial': case 'warehouse': case 'station': return 1;
    case 'shopping_centre': return 30;
    default: return 0;
  }
}

/**
 * Set dwellings and businessUnits on every plot. Calibrates (at most 10 passes, levers visited
 * in a seeded order) until residents are within 5% of `targetResidents` x `sizeFactor`.
 * Plots of non-residential, gap and car-park types hold no dwellings.
 */
export function assignUnits(seed: number, plots: Plot[], targetResidents = TARGET_RESIDENTS, sizeFactor = 1): void {
  const base = deriveSeed(seed, 'units');
  const rng = makeRng(base);
  const dr = plots.map((p) => draws(p, base));
  const L: Levers = { floorBias: 0, flats: 14, tower: 70 };
  const target = (targetResidents * sizeFactor) / PEOPLE_PER_DWELLING;
  const count = { tenement: 0, flats: 0, tower: 0 };
  for (const p of plots) if (p.type === 'tenement' || p.type === 'flats' || p.type === 'tower') count[p.type]++;
  const total = (): number => {
    let s = 0;
    for (let i = 0; i < plots.length; i++) s += dwellingsFor(plots[i], dr[i], L);
    return s;
  };
  const order = [0, 1, 2];
  for (let i = 2; i > 0; i--) { const j = rng.int(0, i); const t = order[i]; order[i] = order[j]; order[j] = t; }
  let cur = total();
  for (let pass = 0; pass < MAX_PASSES && Math.abs(cur - target) > TOLERANCE * target; pass++) {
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
  }
  for (let i = 0; i < plots.length; i++) {
    const p = plots[i];
    p.dwellings = dwellingsFor(p, dr[i], L);
    p.businessUnits = businessFor(p, dr[i].bu);
  }
}

/** Flat labels for a plot: tenement "f/d" (ground floor 0), flats and towers "Flat n", otherwise none. */
export function subUnits(p: Plot): string[] {
  const n = p.dwellings;
  if (n <= 0) return [];
  if (p.type === 'tenement') {
    // floors 3-5 x doors 2-3: every product is unique, so the split is recoverable.
    const doors = n % 2 === 0 && n / 2 >= FLOORS_MIN && n / 2 <= FLOORS_MAX ? 2 : 3;
    const floors = n / doors;
    const out: string[] = [];
    for (let f = 0; f < floors; f++) for (let d = 1; d <= doors; d++) out.push(`${f}/${d}`);
    return out;
  }
  if (p.type === 'flats' || p.type === 'tower') {
    const out: string[] = [];
    for (let i = 1; i <= n; i++) out.push(`Flat ${i}`);
    return out;
  }
  return [];
}
