import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import type { BuildingType, Plot, Street } from '../model/types';
import { drawnAs, type Drawn } from './names';
import { SPEC } from './plotspec';
import { STEM_POOL } from './namedata';

// UK-style house numbering. Numbers ascend outward along each street (Street.line runs outward),
// odd on the left (side +1) and even on the right (side -1). The positional slot floor(s0 / scale)
// ties each number to frontage distance, so gaps appear wherever land was not built on, including
// inside a terrace. Historical oddities (merged plots, gap sites, a skipped 13) are layered on top.

const GAP_P = 0.01;
const SKIP13_P = 0.08;
const MERGE_P = 0.03;
const MERGE_RATIO = 1.8;

const RESIDENTIAL: ReadonlySet<BuildingType> = new Set<BuildingType>(['tenement', 'terrace', 'semi', 'detached', 'villa', 'flats']);
/** Types that are addressed by name only (no number, no slot). Footpaths never demolish these. */
export const NAME_ONLY: ReadonlySet<BuildingType> = new Set<BuildingType>(['station', 'school', 'church', 'shopping_centre', 'university', 'halls', 'hospital', 'council', 'police', 'fire_station', 'bus_depot', 'rail_depot', 'underground_entrance']);
/** Types that occupy a number slot but show no number. */
const VACANT: ReadonlySet<BuildingType> = new Set<BuildingType>(['gap_site', 'car_park']);

const meanWidth = (t: BuildingType): number => (SPEC[t].w[0] + SPEC[t].w[1]) / 2;

function buildingName(type: BuildingType, stem: string): string {
  switch (type) {
    case 'school': return `${stem} Primary School`;
    case 'church': return `${stem} Parish Church`;
    case 'tower': return `${stem} Court`;
    case 'shopping_centre': return `${stem} Centre`;
    default: return `${stem} House`;
  }
}

function needsName(p: Plot): boolean {
  if (p.address.name) return false;
  if (p.type === 'shopping_centre' || p.type === 'school' || p.type === 'church' || p.type === 'tower') return true;
  return p.type === 'office' && p.s1 - p.s0 >= 40;
}

const cmpPlot = (a: Plot, b: Plot): number => a.s0 - b.s0 || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * Number every street's plots, name the notable buildings and replace the temporary plot ids by
 * `<streetId>|<number or name>|<side>`. Sets street.skip13. Mutates streets and plots.
 */
export function assignAddresses(seed: number, streets: Street[], plots: Plot[], drawn?: Drawn): void {
  const rng: Rng = makeRng(deriveSeed(seed, 'addressing'));
  const byStreet = new Map<string, Plot[]>();
  for (const p of plots) {
    let a = byStreet.get(p.streetId);
    if (!a) { a = []; byStreet.set(p.streetId, a); }
    a.push(p);
  }
  // Building names never repeat a street name ("Mackay Court" the tower vs Mackay Court the street).
  const usedNames = new Set<string>();
  for (const s of streets) usedNames.add(s.name);
  for (const p of plots) if (p.address.name) usedNames.add(p.address.name);
  const usedIds = new Set<string>();
  const claim = (base: string): string => {
    let id = base;
    for (let k = 2; usedIds.has(id); k++) id = `${base}#${k}`;
    usedIds.add(id);
    return id;
  };
  const nameFor = (p: Plot): string => {
    for (let i = 0; i < 40; i++) {
      const nm = buildingName(p.type, rng.pick(STEM_POOL));
      if (!usedNames.has(nm)) { usedNames.add(nm); return nm; }
    }
    for (let k = 2; ; k++) {
      const nm = `${buildingName(p.type, rng.pick(STEM_POOL))} ${k}`;
      if (!usedNames.has(nm)) { usedNames.add(nm); return nm; }
    }
  };

  for (const st of streets) {
    st.skip13 = rng.chance(SKIP13_P);
    const mine = byStreet.get(st.id);
    if (!mine) continue;
    for (const side of [1, -1] as const) {
      const row = mine.filter((p) => p.side === side).sort(cmpPlot);
      // Name-only buildings and stations stand outside the numbering sequence.
      const seq: Plot[] = [];
      for (const p of row) {
        if (needsName(p)) p.address.name = nameFor(p);
        if (NAME_ONLY.has(p.type)) {
          if (!p.address.name) p.address.name = nameFor(p);
          p.address.number = undefined;
          p.address.numberTo = undefined;
          // of the name it was first drawn with, as the order of the ids settles who works where
          p.id = claim(`${st.id}|${drawnAs(drawn, p.address.name, st.id)}|${side}`);
        } else seq.push(p);
      }
      let prev = side === 1 ? -1 : 0;
      for (const p of seq) {
        const pos = Math.floor(p.s0 / st.scale);
        let n = Math.max(side === 1 ? 2 * pos + 1 : 2 * pos + 2, prev + 2);
        if (st.skip13 && n === 13) n += 2;
        prev = n;
        if (RESIDENTIAL.has(p.type) && rng.chance(GAP_P)) {
          p.type = rng.chance(0.5) ? 'gap_site' : 'car_park';
          p.dwellings = 0; p.businessUnits = 0;
        }
        if (VACANT.has(p.type)) {
          p.address.number = undefined;
          p.address.numberTo = undefined;
          p.id = claim(`${st.id}|gap${n}|${side}`);
          continue;
        }
        p.address.number = n;
        p.address.numberTo = undefined;
        const w = p.s1 - p.s0;
        let merged = w > MERGE_RATIO * meanWidth(p.type);
        if ((p.type === 'terrace' || p.type === 'tenement') && rng.chance(MERGE_P)) merged = true;
        if (merged && !(st.skip13 && n + 2 === 13)) { p.address.numberTo = n + 2; prev = n + 2; }
        p.id = claim(`${st.id}|${n}|${side}`);
      }
    }
  }
}

/**
 * "45 Hamilton Street", "12–14 Mill Brae", "Wharf House, 3 Dock Street", "Dalmuir Station"; unit prefixes it
 * ("2/1, 45 Hamilton Street"). A unit above a station entrance is not addressed by the station's name.
 */
export function formatAddress(p: Plot, unit?: string): string {
  const a = p.address;
  let base: string;
  if (a.number === undefined) {
    base = a.name ? (p.type === 'station' ? a.name : `${a.name}, ${a.street}`) : a.street;
  } else {
    const num = a.numberTo !== undefined ? `${a.number}–${a.numberTo}` : `${a.number}`;
    base = `${num} ${a.street}`;
    if (a.name && !(unit && p.entrance)) base = `${a.name}, ${base}`;
  }
  return unit ? `${unit}, ${base}` : base;
}

/**
 * The address where a plot stands for someone's home: as formatAddress, but without the name of a station whose
 * entrance the building holds.
 */
export function homeAddress(p: Plot, unit?: string): string {
  const a = p.address;
  return formatAddress(p.entrance && a.number !== undefined ? { ...p, address: { ...a, name: undefined } } : p, unit);
}
