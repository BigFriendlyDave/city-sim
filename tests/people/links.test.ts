import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { buildPopulation, relativesOf } from '../../src/people/population';
import { ACADEMY_PLACES, PRIMARY_PLACES, staffOf } from '../../src/people/work';
import { sizeRange } from '../../src/gen/business';
import { OCCUPATIONS, ROLES } from '../../src/people/types';
import type { Population } from '../../src/people/types';
import type { Business, City, Plot } from '../../src/model/types';

const OCC = (o: string): number => OCCUPATIONS.indexOf(o as never);
const ROLE_STUDENT = ROLES.indexOf('student');

const rangeOf = (b: Business, p: Plot): readonly [number, number] => sizeRange(b, p);

interface Built { city: City; pop: Population; ms: number }
const built = new Map<string, Built>();
let again: Population;
let againMs = 0;

beforeAll(() => {
  for (const [seed, size] of [[1, 15000], [2, 3000]] as const) {
    const city = generateCity(seed, { size });
    const t = performance.now();
    const pop = buildPopulation(city);
    built.set(`${seed}@${size}`, { city, pop, ms: performance.now() - t });
  }
  const t = performance.now();
  again = buildPopulation(built.get('1@15000')!.city);
  againMs = performance.now() - t;
}, 300_000);

const centre = (p: Plot): [number, number] => {
  let x = 0, y = 0;
  for (const v of p.footprint) { x += v.x; y += v.y; }
  return [x / p.footprint.length, y / p.footprint.length];
};
const homeOf = (p: Population, c: City, i: number): number => p.homeKey[p.plot[i]] + p.dwelling[i];

function plotIndex(c: City): Map<string, number> {
  const m = new Map<string, number>();
  c.plots.forEach((p, i) => m.set(p.id, i));
  return m;
}

function checkLinks(c: City, p: Population): void {
  expect(p.relStart.length).toBe(p.count + 1);
  expect(p.relStart[p.count]).toBe(p.relTo.length);
  expect(p.relKind.length).toBe(p.relTo.length);
  const has = (a: number, b: number, kind: string): boolean => relativesOf(p, a).some((r) => r.i === b && r.kind === kind);
  for (let a = 0; a < p.count; a++) {
    const rels = relativesOf(p, a);
    expect(rels.length).toBeLessThanOrEqual(12);
    for (const { i: b, kind } of rels) {
      expect(homeOf(p, c, b), `link inside a household ${a}->${b}`).not.toBe(homeOf(p, c, a));
      if (kind === 'parent') {
        expect(has(b, a, 'child'), `parent ${a}->${b} without child back`).toBe(true);
        const d = p.age[b] - p.age[a];
        expect(d).toBeGreaterThanOrEqual(16); expect(d).toBeLessThanOrEqual(50);
      } else if (kind === 'child') {
        expect(has(b, a, 'parent')).toBe(true);
      } else {
        expect(kind).toBe('sibling');
        expect(has(b, a, 'sibling')).toBe(true);
        expect(Math.abs(p.age[b] - p.age[a])).toBeLessThanOrEqual(20);
      }
    }
  }
}

function adultsWithRelatives(p: Population): number {
  let all = 0, linked = 0;
  for (let i = 0; i < p.count; i++) {
    if (p.age[i] < 25 || p.age[i] > 70) continue;
    all++;
    if (p.relStart[i + 1] > p.relStart[i]) linked++;
  }
  return linked / all;
}

function employment(p: Population): number {
  let all = 0, working = 0;
  for (let i = 0; i < p.count; i++) {
    if (p.age[i] < 18 || p.age[i] > 66 || p.occupation[i] === OCC('student')) continue;
    all++;
    if (p.occupation[i] === OCC('worker') && p.work[i] >= 0) working++;
  }
  return working / all;
}

function checkWork(c: City, p: Population): void {
  let workers = 0;
  const staff = new Int32Array(c.businesses.length);
  for (let i = 0; i < p.count; i++) {
    if (p.occupation[i] === OCC('worker')) {
      workers++;
      expect(p.work[i], `worker ${i}`).toBeGreaterThanOrEqual(0);
      expect(p.work[i]).toBeLessThan(c.businesses.length);
      staff[p.work[i]]++;
    } else expect(p.work[i]).toBe(-1);
    if (p.age[i] < 16) expect(p.work[i]).toBe(-1);
  }
  const er = employment(p);
  expect(er).toBeGreaterThanOrEqual(0.7); expect(er).toBeLessThanOrEqual(0.8);
  const pix = plotIndex(c);
  let total = 0;
  c.businesses.forEach((b, bi) => {
    const s = staff[bi];
    total += s;
    expect(s, `${b.id} ${b.kind}`).toBeGreaterThanOrEqual(1);
    if (b.kind === 'church') expect(s).toBeLessThanOrEqual(4);
    const r = rangeOf(b, c.plots[pix.get(b.plotId)!]);
    expect(s, `${b.id} ${b.kind} ${s}`).toBeGreaterThanOrEqual(0.5 * r[0]);
    expect(s, `${b.id} ${b.kind} ${s}`).toBeLessThanOrEqual(2 * r[1]);
  });
  expect(total).toBe(workers);
  // staffOf agrees with the work column
  for (const bi of [0, Math.floor(c.businesses.length / 2), c.businesses.length - 1]) {
    const s = staffOf(p, bi);
    expect(s.length).toBe(staff[bi]);
    expect(s).toEqual([...s].sort((x, y) => x - y));
    for (const i of s) expect(p.work[i]).toBe(bi);
  }
}

function checkStudy(c: City, p: Population): void {
  const pix = plotIndex(c);
  const at = c.businesses.map((b) => centre(c.plots[pix.get(b.plotId)!]));
  const mainOf = new Map<string, number>();
  for (const u of c.universities) {
    let best = -1, bd = Infinity;
    c.businesses.forEach((b, bi) => {
      const pl = c.plots[pix.get(b.plotId)!];
      if (b.kind !== 'university' || pl.campus?.universityId !== u.id || pl.campus.use !== 'main') return;
      const [x, y] = at[bi];
      const d = (x - u.cores[0].at.x) ** 2 + (y - u.cores[0].at.y) ** 2;
      if (d < bd) { bd = d; best = bi; }
    });
    mainOf.set(u.id, best);
  }
  let homeStudents = 0;
  for (let i = 0; i < p.count; i++) {
    const a = p.age[i], pl = c.plots[p.plot[i]];
    const occ = p.occupation[i];
    if (pl.type === 'halls') {
      expect(occ).toBe(OCC('student'));
      expect(p.study[i]).toBe(mainOf.get(pl.campus!.universityId));
      continue;
    }
    if (occ === OCC('student')) {
      expect(a).toBeGreaterThanOrEqual(18); expect(a).toBeLessThanOrEqual(24);
      expect([...mainOf.values()]).toContain(p.study[i]);
      homeStudents++;
      continue;
    }
    if (occ === OCC('pupil')) {
      expect(a).toBeGreaterThanOrEqual(5);
      const b = c.businesses[p.study[i]];
      expect(b, `pupil ${i}`).toBeDefined();
      const [hx, hy] = centre(pl);
      const [sx, sy] = at[p.study[i]];
      if (a <= 11) {
        expect(b.kind === 'school' && !/Academy$/.test(b.name), b.name).toBe(true);
        expect(Math.sqrt((hx - sx) ** 2 + (hy - sy) ** 2)).toBeLessThanOrEqual(3000);
      } else expect(b.kind === 'school' && /Academy$/.test(b.name), b.name).toBe(true);
      continue;
    }
    expect(p.study[i]).toBe(-1);
    if (a >= 5 && a <= 17) throw new Error(`person ${i} aged ${a} is not a pupil`);
  }
  expect(homeStudents).toBeGreaterThan(0);
}

/** Pupils per school business: [primary rolls, academy rolls]. */
function rolls(c: City, p: Population): [number[], number[]] {
  const roll = new Int32Array(c.businesses.length);
  for (let i = 0; i < p.count; i++) if (p.occupation[i] === OCC('pupil') && p.study[i] >= 0) roll[p.study[i]]++;
  const prim: number[] = [], acad: number[] = [];
  c.businesses.forEach((b, bi) => { if (b.kind === 'school') (/Academy$/.test(b.name) ? acad : prim).push(roll[bi]); });
  return [prim, acad];
}

function commutes(c: City, p: Population): Float64Array {
  const pix = plotIndex(c);
  const at = c.businesses.map((b) => centre(c.plots[pix.get(b.plotId)!]));
  const out: number[] = [];
  for (let i = 0; i < p.count; i++) {
    if (p.work[i] < 0) continue;
    const [hx, hy] = centre(c.plots[p.plot[i]]);
    const [wx, wy] = at[p.work[i]];
    out.push(Math.sqrt((hx - wx) ** 2 + (hy - wy) ** 2));
  }
  return Float64Array.from(out).sort();
}

for (const key of ['1@15000', '2@3000']) {
  describe(`population ${key}`, () => {
    it('family links hold from both ends, ages fit, none inside a household', () => {
      const { city, pop } = built.get(key)!;
      checkLinks(city, pop);
    }, 120_000);

    it('at least half of adults 25-70 have a relative in another home', () => {
      expect(adultsWithRelatives(built.get(key)!.pop)).toBeGreaterThanOrEqual(0.5);
    });

    it('employment, staffing and staff sizes', () => {
      const { city, pop } = built.get(key)!;
      checkWork(city, pop);
    }, 60_000);

    it('pupils and students study at the right place', () => {
      const { city, pop } = built.get(key)!;
      checkStudy(city, pop);
    }, 60_000);

    it('every pupil aged 5+ has a school', () => {
      const { pop } = built.get(key)!;
      for (let i = 0; i < pop.count; i++) if (pop.occupation[i] === OCC('pupil') && pop.age[i] >= 5) expect(pop.study[i], `pupil ${i}`).toBeGreaterThanOrEqual(0);
    });

    it('Review Focus 3: workplaces in docks and business parks are staffed', () => {
      const { city, pop } = built.get(key)!;
      const far = new Set(city.districts.filter((d) => d.type === 'docks' || d.type === 'business_park').map((d) => d.id));
      const pix = plotIndex(city);
      const staff = new Int32Array(city.businesses.length);
      for (let i = 0; i < pop.count; i++) if (pop.work[i] >= 0) staff[pop.work[i]]++;
      let n = 0;
      city.businesses.forEach((b, bi) => {
        if (!far.has(city.plots[pix.get(b.plotId)!].districtId)) return;
        n++;
        expect(staff[bi], b.id).toBeGreaterThan(0);
      });
      if (key === '1@15000') expect(n).toBeGreaterThan(0);
    });
  });
}

describe('full size only', () => {
  it('commute: median 1.5-5 km, at least 15% over 5 km', () => {
    const { city, pop } = built.get('1@15000')!;
    const d = commutes(city, pop);
    const median = d[Math.floor(d.length / 2)];
    expect(median).toBeGreaterThanOrEqual(1500); expect(median).toBeLessThanOrEqual(5000);
    let over = 0;
    for (const v of d) if (v > 5000) over++;
    expect(over / d.length).toBeGreaterThanOrEqual(0.15);
  });

  it('school rolls stay within places: primaries <= 600, academies <= 1500', () => {
    const { city, pop } = built.get('1@15000')!;
    expect(PRIMARY_PLACES).toBe(600); expect(ACADEMY_PLACES).toBe(1500);
    const [prim, acad] = rolls(city, pop);
    expect(Math.max(...prim)).toBeLessThanOrEqual(600);
    expect(Math.max(...acad)).toBeLessThanOrEqual(1500);
  });

  it('hall residents are the only students in halls; no hall resident is anything but a student', () => {
    const { city, pop } = built.get('1@15000')!;
    for (let i = 0; i < pop.count; i++) if (city.plots[pop.plot[i]].type === 'halls') expect(pop.role[i]).toBe(ROLE_STUDENT);
  });

  it('determinism: two builds are equal', () => {
    const { pop } = built.get('1@15000')!;
    for (const k of ['occupation', 'work', 'study', 'relStart', 'relTo', 'relKind', 'age', 'surname'] as const) expect(again[k], k).toEqual(pop[k]);
  });

  it('buildPopulation at full size takes under 3 s (best of 2)', () => {
    expect(Math.min(built.get('1@15000')!.ms, againMs)).toBeLessThan(3000);
  });
});
