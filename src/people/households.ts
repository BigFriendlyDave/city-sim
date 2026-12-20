import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import type { City, DistrictType, Plot } from '../model/types';
import { residentsOf, PEOPLE_PER_DWELLING, BEDS_PER_FLAT } from '../gen/units';
import { GIVEN_BY_DECADE, GIVEN_CUM, SURNAME_CUM, decadeOf, pickCum } from './peoplenames';
import {
  ROLE_HEAD, ROLE_PARTNER, ROLE_CHILD, ROLE_PARENT, ROLE_SHARER, ROLE_STUDENT,
  OCC_WORKER, OCC_PUPIL, OCC_STUDENT, OCC_RETIRED, OCC_INFANT,
} from './types';
import type { Population } from './types';

// Household kinds, in table order.
const SINGLE = 0, COUPLE = 1, FAMILY = 2, SINGLE_PARENT = 3, PENS_SINGLE = 4, PENS_COUPLE = 5, SHARERS = 6, KINDS = 7;
/** Rough mean head count of each kind, used only to calibrate the weights. */
const KIND_SIZE = [1, 2, 3.55, 2.55, 1, 2, 3];

type Group = 0 | 1 | 2 | 3; // flat, tower, terrace / semi, detached / villa
const GROUPS = 4;
/** Base weights by building group: single, couple, family, single parent, pensioner single, pensioner couple, sharers. */
const BASE: number[][] = [
  [0.27, 0.20, 0.12, 0.08, 0.18, 0.07, 0.08],
  [0.32, 0.20, 0.10, 0.08, 0.15, 0.06, 0.09],
  [0.11, 0.20, 0.30, 0.08, 0.12, 0.15, 0.04],
  [0.05, 0.23, 0.38, 0.04, 0.07, 0.20, 0.03],
];
const DISTRICT_TYPES: DistrictType[] = ['centre', 'tenement', 'terrace', 'villa', 'scheme', 'estate', 'industrial', 'docks', 'business_park'];
const ONES = [1, 1, 1, 1, 1, 1, 1];
const DISTRICT_MULT: Record<DistrictType, number[]> = {
  centre: [1.4, 1, 0.6, 0.8, 0.9, 0.7, 1.8],
  tenement: [1, 1, 1, 1.1, 1, 1, 1],
  terrace: ONES,
  villa: [0.8, 1.1, 1.2, 0.4, 1, 1.2, 0.5],
  scheme: [1, 0.9, 1, 2.2, 1.2, 0.9, 0.6],
  estate: [1, 0.9, 1, 2, 1.2, 0.9, 0.6],
  industrial: ONES, docks: ONES, business_park: ONES,
};

function groupOf(p: Plot): Group {
  switch (p.type) {
    case 'tower': return 1;
    case 'terrace': case 'semi': return 2;
    case 'detached': case 'villa': return 3;
    default: return 0;
  }
}

/** Cumulative kind weights per (group, district type), tilted so the mean household size over the city's dwellings is PEOPLE_PER_DWELLING. */
function kindTables(city: City): Float64Array[] {
  const nD = DISTRICT_TYPES.length;
  const dIndex = new Map<number, number>();
  for (const d of city.districts) dIndex.set(d.id, Math.max(0, DISTRICT_TYPES.indexOf(d.type)));
  const raw: number[][] = [];
  for (let g = 0; g < GROUPS; g++) for (let t = 0; t < nD; t++) raw.push(BASE[g].map((w, k) => w * DISTRICT_MULT[DISTRICT_TYPES[t]][k]));
  const count = new Float64Array(raw.length);
  for (const p of city.plots) if (p.type !== 'halls' && p.dwellings > 0) count[groupOf(p) * nD + (dIndex.get(p.districtId) ?? 0)] += p.dwellings;
  // One deterministic pass: weight_k *= 1 + a (size_k - target); bisect a so the dwelling-weighted mean size hits the target.
  const meanAt = (a: number): number => {
    let num = 0, den = 0;
    raw.forEach((w, i) => {
      let tw = 0, ts = 0;
      for (let k = 0; k < KINDS; k++) { const x = w[k] * (1 + a * (KIND_SIZE[k] - PEOPLE_PER_DWELLING)); tw += x; ts += x * KIND_SIZE[k]; }
      num += count[i] * ts / tw; den += count[i];
    });
    return den > 0 ? num / den : PEOPLE_PER_DWELLING;
  };
  let lo = -0.3, hi = 0.3;
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (meanAt(mid) < PEOPLE_PER_DWELLING) lo = mid; else hi = mid; }
  const a = (lo + hi) / 2;
  return raw.map((w) => {
    const c = new Float64Array(KINDS);
    let t = 0;
    for (let k = 0; k < KINDS; k++) { t += w[k] * (1 + a * (KIND_SIZE[k] - PEOPLE_PER_DWELLING)); c[k] = t; }
    return c;
  });
}

const clampInt = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
/** Triangular-ish integer in [lo, hi] (mean in the middle). */
const tri = (r: Rng, lo: number, hi: number): number => lo + Math.floor((hi - lo + 1) * (r.next() + r.next()) / 2);

function occupationOf(age: number): number {
  return age < 5 ? OCC_INFANT : age < 18 ? OCC_PUPIL : age >= 67 ? OCC_RETIRED : OCC_WORKER;
}

const MAX_PER_HOUSEHOLD = 8;
/** Oldest age at which someone still lives at home as a child. */
const MAX_CHILD_AGE = 24;

/** Age of a single adult living alone: from 18, most often in the twenties, thinning out towards 66. */
const singleAge = (r: Rng): number => (r.chance(0.4) ? tri(r, 18, 36) : tri(r, 24, 66));
/** Age of the head of a couple without children at home. */
const coupleAge = (r: Rng): number => (r.chance(0.35) ? tri(r, 19, 40) : tri(r, 28, 72));
/** Age of an older person living alone or as a couple: rising through the late fifties, thinning out into the nineties. */
const olderAge = (r: Rng): number => { const u = r.next(); return tri(r, 56, 76) + Math.floor(u * u * 20); };

export function buildHouseholds(city: City, seed: number): Population {
  const plots = city.plots;
  const peopleSeed = deriveSeed(seed, 'people');
  const tables = kindTables(city);
  const nD = DISTRICT_TYPES.length;
  const dIndex = new Map<number, number>();
  for (const d of city.districts) dIndex.set(d.id, Math.max(0, DISTRICT_TYPES.indexOf(d.type)));

  const homeKey = new Uint32Array(plots.length + 1);
  for (let i = 0; i < plots.length; i++) homeKey[i + 1] = homeKey[i] + Math.max(0, plots[i].dwellings);
  const slots = homeKey[plots.length];
  const homeStart = new Uint32Array(slots + 1);

  let cap = Math.ceil(residentsOf(plots) * 1.1) + 1024;
  let plot = new Uint32Array(cap), dwelling = new Uint16Array(cap), member = new Uint8Array(cap), sex = new Uint8Array(cap);
  let age = new Uint8Array(cap), role = new Uint8Array(cap), given = new Uint16Array(cap), surname = new Uint16Array(cap);
  let n = 0;
  const grow = (): void => {
    cap = Math.ceil(cap * 1.25);
    const g = <T extends Uint8Array | Uint16Array | Uint32Array>(a: T): T => { const b = new (a.constructor as new (n: number) => T)(cap); b.set(a); return b; };
    plot = g(plot); dwelling = g(dwelling); member = g(member); sex = g(sex); age = g(age); role = g(role); given = g(given); surname = g(surname);
  };

  let curPlot = 0, curDw = 0, curMember = 0;
  const add = (r: Rng, s: number, a: number, rl: number, sn: number): void => {
    if (n >= cap) grow();
    const dec = decadeOf(a);
    const list = GIVEN_BY_DECADE[dec][s];
    plot[n] = curPlot; dwelling[n] = curDw; member[n] = curMember++; sex[n] = s; age[n] = a; role[n] = rl;
    given[n] = list[pickCum(GIVEN_CUM[dec][s], r.next())];
    surname[n] = sn;
    n++;
  };
  const drawSurname = (r: Rng): number => pickCum(SURNAME_CUM, r.next());

  /**
   * Children of a household headed at `parentAge` (the younger parent), at most `max`. The eldest is born when the
   * parent is 18-36 and is at most MAX_CHILD_AGE (an adult child still at home); a draw outside that is redrawn, never
   * clamped, so no single age collects the overflow.
   */
  const addChildren = (r: Rng, parentAge: number, max: number, headSn: number, partnerSn: number): void => {
    const hi = Math.min(MAX_CHILD_AGE, parentAge - 18);
    if (hi < 0) return;
    let a = -1;
    for (let t = 0; t < 8 && (a < 0 || a > hi); t++) a = parentAge - (18 + r.int(0, 18));
    if (a < 0 || a > hi) a = r.int(0, hi);
    const k = r.weighted<number>([[1, 5], [2, 4], [3, 1]]);
    for (let c = 0; c < Math.min(k, max); c++) {
      if (a < 0) break;
      add(r, r.int(0, 1), a, ROLE_CHILD, partnerSn !== headSn && r.chance(0.25) ? partnerSn : headSn);
      a -= r.int(1, 4);
    }
  };

  for (let pi = 0; pi < plots.length; pi++) {
    const p = plots[pi];
    if (p.dwellings <= 0) continue;
    curPlot = pi;
    const isHalls = p.type === 'halls';
    const beds = isHalls ? (p.campus?.beds ?? 0) : 0;
    const table = isHalls ? tables[0] : tables[groupOf(p) * nD + (dIndex.get(p.districtId) ?? 0)];
    const tot = table[KINDS - 1];
    for (let d = 0; d < p.dwellings; d++) {
      const slot = homeKey[pi] + d;
      homeStart[slot] = n;
      curDw = d; curMember = 0;
      const r = makeRng((p.seed ^ peopleSeed ^ Math.imul(d, 0x9e3779b1)) >>> 0);
      if (isHalls) {
        const here = Math.min(BEDS_PER_FLAT, beds - d * BEDS_PER_FLAT);
        for (let b = 0; b < here; b++) {
          const u = r.next();
          add(r, r.int(0, 1), 17 + Math.floor(u * u * 14), ROLE_STUDENT, drawSurname(r));
        }
        continue;
      }
      const u = r.next() * tot;
      let kind = 0;
      while (kind < KINDS - 1 && table[kind] <= u) kind++;
      const headSn = drawSurname(r);
      const headSex = r.int(0, 1);
      const partnerSex = r.chance(0.94) ? 1 - headSex : headSex;
      const partnerSn = r.chance(0.7) ? headSn : drawSurname(r);
      switch (kind) {
        case SINGLE: {
          add(r, headSex, singleAge(r), ROLE_HEAD, headSn);
          break;
        }
        case COUPLE: {
          const a = coupleAge(r);
          add(r, headSex, a, ROLE_HEAD, headSn);
          add(r, partnerSex, a + r.int(Math.max(-5, 18 - a), 5), ROLE_PARTNER, partnerSn);
          break;
        }
        case FAMILY: {
          const a = tri(r, 24, 52);
          const pa = a + r.int(-5, 5);
          add(r, headSex, a, ROLE_HEAD, headSn);
          add(r, partnerSex, pa, ROLE_PARTNER, partnerSn);
          addChildren(r, Math.min(a, pa), 3, headSn, partnerSn);
          if (r.chance(0.05)) add(r, r.int(0, 1), Math.max(a, pa) + r.int(20, 32), ROLE_PARENT, headSn);
          break;
        }
        case SINGLE_PARENT: {
          const a = tri(r, 24, 50);
          add(r, r.chance(0.85) ? 0 : 1, a, ROLE_HEAD, headSn);
          addChildren(r, a, 3, headSn, headSn);
          break;
        }
        case PENS_SINGLE: {
          add(r, r.chance(0.65) ? 0 : 1, olderAge(r), ROLE_HEAD, headSn);
          break;
        }
        case PENS_COUPLE: {
          const a = olderAge(r);
          add(r, headSex, a, ROLE_HEAD, headSn);
          add(r, partnerSex, a + r.int(-5, 5), ROLE_PARTNER, partnerSn);
          break;
        }
        default: { // SHARERS
          const k = r.int(2, 4);
          for (let m = 0; m < k; m++) add(r, r.int(0, 1), tri(r, 18, 34), m === 0 ? ROLE_HEAD : ROLE_SHARER, m === 0 ? headSn : drawSurname(r));
        }
      }
      if (curMember > MAX_PER_HOUSEHOLD) throw new Error(`household of ${curMember} at ${p.id}.${d}`);
    }
  }
  homeStart[slots] = n;

  const occupation = new Uint8Array(n);
  const ageOut = age.slice(0, n), roleOut = role.slice(0, n);
  for (let i = 0; i < n; i++) occupation[i] = roleOut[i] === ROLE_STUDENT ? OCC_STUDENT : occupationOf(ageOut[i]);
  return {
    count: n,
    plot: plot.slice(0, n), dwelling: dwelling.slice(0, n), member: member.slice(0, n), sex: sex.slice(0, n), age: ageOut,
    role: roleOut, given: given.slice(0, n), surname: surname.slice(0, n), occupation,
    work: new Int32Array(n).fill(-1), study: new Int32Array(n).fill(-1),
    homeStart, homeKey,
    relStart: new Uint32Array(n + 1), relTo: new Uint32Array(0), relKind: new Uint8Array(0),
  };
}
