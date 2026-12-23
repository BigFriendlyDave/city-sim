import { describe, it, expect } from 'vitest';
import { runPipeline, generateCity, DEFAULT_SIZE } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { OLD_BAND, MERGED_REACH, MERGED_MIN_C, UNI_APART } from '../../src/gen/campus';
import { CORE_R, SPREAD_R } from '../../src/gen/plotcampus';
import { SUBJECTS, SURNAMES } from '../../src/gen/namedata';
import { residentsOf, TARGET_RESIDENTS } from '../../src/gen/units';
import { plotChainageOverlaps, plotFootprintViolations, plotOverlaps } from './helpers';
import type { CampusUse, Plot, University } from '../../src/model/types';
import { dist } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const cache = new Map<string, Required<Pipeline>>();
function build(seed: number, size: number): Required<Pipeline> {
  const key = `${seed}/${size}`;
  let p = cache.get(key);
  // Through units (homes and business units set), without transit: the campus tests read plots, the site tests names.
  if (!p) { p = runPipeline(seed, { size, until: 'units' }) as Required<Pipeline>; cache.set(key, p); }
  return p;
}

const FULL: [number, number][] = [[1, DEFAULT_SIZE], [2, DEFAULT_SIZE], [8, DEFAULT_SIZE]];
const SMALL: [number, number][] = [[1, 4000], [1, 6000]];
const ALL = [...FULL, ...SMALL];
const T = 120_000;

function distToLine(p: Vec2, line: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, dist(p, { x: a.x + dx * t, y: a.y + dy * t }));
  }
  return best;
}

describe('campus sites', () => {
  it.each(ALL)('city name, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    expect(p.cityName.length).toBeGreaterThan(0);
    expect(p.districts.map((d) => d.name)).not.toContain(p.cityName);
    expect(isReal(p.cityName)).toBe(false);
    const again = runPipeline(seed, { size, until: 'names' }) as Required<Pipeline>;
    expect(again.cityName).toBe(p.cityName);
    expect(again.universities).toEqual(p.universities);
  }, T);

  it.each(FULL)('full size has both universities, seed %i', (seed, size) => {
    const u = build(seed, size).universities;
    expect(u.map((x) => x.id)).toEqual(['U1', 'U2']);
    expect(u.map((x) => x.kind)).toEqual(['old', 'merged']);
  }, T);

  it.each(SMALL)('small maps have one, seed %i size %i', (seed, size) => {
    expect(() => build(seed, size)).not.toThrow();
    expect(build(seed, size).universities.length).toBe(1);
  }, T);

  it.each(ALL)('names, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const u1 = p.universities.find((u) => u.id === 'U1');
    const u2 = p.universities.find((u) => u.id === 'U2');
    if (u1) expect(u1.name).toBe(`University of ${p.cityName}`);
    if (u2) {
      expect(u2.name.startsWith('University of ')).toBe(true);
      expect(u2.name).not.toBe(`University of ${p.cityName}`);
      expect(isReal(u2.name)).toBe(false);
    }
    for (const u of p.universities) expect(isReal(u.name)).toBe(false);
  }, T);

  it.each(ALL)('old core site, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const k = size / DEFAULT_SIZE;
    const u1 = p.universities.find((u) => u.id === 'U1');
    if (!u1) return;
    expect(u1.cores.length).toBe(1);
    const c = u1.cores[0];
    const d = p.districts.find((x) => x.id === p.districtAt(c.at.x, c.at.y))!;
    expect(['tenement', 'terrace', 'villa']).toContain(d.type);
    const r = dist(c.at, p.centre);
    expect(r).toBeGreaterThanOrEqual(OLD_BAND[0] * k);
    expect(r).toBeLessThanOrEqual(OLD_BAND[1] * k);
    expect(p.g.nodes[c.node].x).toBe(c.at.x);
    expect(p.g.nodes[c.node].y).toBe(c.at.y);
  }, T);

  it.each(ALL)('merged cores, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const k = size / DEFAULT_SIZE;
    const u2 = p.universities.find((u) => u.id === 'U2');
    if (!u2) return;
    expect(u2.cores.length).toBeGreaterThanOrEqual(2);
    expect(u2.cores.length).toBeLessThanOrEqual(3);
    const centreIds = new Set(p.districts.filter((d) => d.type === 'centre').map((d) => d.id));
    const centreNodes = p.g.nodes.filter((n) => centreIds.has(p.districtAt(n.x, n.y)));
    const old = p.universities.find((u) => u.id === 'U1');
    for (const c of u2.cores) {
      const inCentre = centreIds.has(p.districtAt(c.at.x, c.at.y));
      const near = centreNodes.some((n) => dist(n, c.at) <= MERGED_REACH * k);
      expect(inCentre || near).toBe(true);
      expect(dist(c.at, p.centre)).toBeGreaterThanOrEqual(MERGED_MIN_C * k);
      const nearest = Math.min(...u2.cores.filter((o) => o !== c).map((o) => dist(o.at, c.at)));
      expect(nearest).toBeGreaterThanOrEqual(200 * k);
      expect(nearest).toBeLessThanOrEqual(600 * k);
      if (old) expect(dist(c.at, old.cores[0].at)).toBeGreaterThanOrEqual(UNI_APART * k);
    }
  }, T);

  it.each(ALL)('core names, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    for (const u of p.universities) expect(u.cores[0].name).toBe(u.name);
    const u2 = p.universities.find((u) => u.id === 'U2');
    if (!u2) return;
    for (const c of u2.cores.slice(1)) expect(c.name).toMatch(/\S College$/);
    expect(new Set(u2.cores.map((c) => c.name)).size).toBe(u2.cores.length);
  }, T);

  it.each(FULL)('street named for the university, seed %i', (seed, size) => {
    const p = build(seed, size);
    const near = (at: Vec2) => p.streets.filter((s) => distToLine(at, s.line) <= 300).map((s) => s.name);
    for (const u of p.universities) {
      const stem = u.name.replace(/^University of /, '');
      expect(near(u.cores[0].at).some((n) => n.includes('University') || n.includes(stem))).toBe(true);
    }
    const colleges = p.universities.flatMap((u) => u.cores.slice(1));
    expect(colleges.length).toBeGreaterThan(0);
    expect(colleges.some((c) => near(c.at).some((n) => n.includes('College')))).toBe(true);
  }, T);
});

// ---------------------------------------------------------------- buildings

const centreOf = (p: Plot): Vec2 => ({ x: (p.footprint[0].x + p.footprint[2].x) / 2, y: (p.footprint[0].y + p.footprint[2].y) / 2 });
const campusOf = (p: Required<Pipeline>, u: University): Plot[] => p.plots.filter((x) => x.campus?.universityId === u.id);
const ofUse = (plots: Plot[], use: CampusUse): Plot[] => plots.filter((x) => x.campus!.use === use);
const nearestCore = (u: University, q: Vec2): number => Math.min(...u.cores.map((c) => dist(c.at, q)));
const frontage = (x: Plot): number => x.s1 - x.s0;

describe('campus buildings', () => {
  it.each(ALL)('buildings per university, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const full = size === DEFAULT_SIZE;
    expect(p.universities.length).toBeGreaterThan(0);
    for (const u of p.universities) {
      const mine = campusOf(p, u);
      const n = (use: CampusUse): number => ofUse(mine, use).length;
      expect(n('main'), u.name).toBe(u.cores.length);
      // one per core: each core's nearest main building is a different one
      const mains = ofUse(mine, 'main');
      const nearestMain = u.cores.map((c) => mains.reduce((b, m) => (dist(centreOf(m), c.at) < dist(centreOf(b), c.at) ? m : b), mains[0]));
      expect(new Set(nearestMain).size, u.name).toBe(u.cores.length);
      expect([n('library'), n('union'), n('sports')], u.name).toEqual([1, 1, 1]);
      if (full) {
        const [dLo, dHi] = u.kind === 'old' ? [8, 15] : [6, 10];
        const [hLo, hHi] = u.kind === 'old' ? [3, 5] : [2, 3];
        expect(n('department'), u.name).toBeGreaterThanOrEqual(dLo);
        expect(n('department'), u.name).toBeLessThanOrEqual(dHi);
        expect(n('halls'), u.name).toBeGreaterThanOrEqual(hLo);
        expect(n('halls'), u.name).toBeLessThanOrEqual(hHi);
      } else {
        expect(n('department'), u.name).toBeGreaterThanOrEqual(3);
        expect(n('halls'), u.name).toBeGreaterThanOrEqual(1);
      }
    }
  }, T);

  it.each(ALL)('sizes, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    for (const x of p.plots.filter((q) => q.campus)) {
      const min = { main: 60, library: 35, department: 25, union: 25, sports: 25, halls: 25 }[x.campus!.use];
      expect(frontage(x), `${x.address.name} ${x.campus!.use}`).toBeGreaterThanOrEqual(min - 1e-6);
      expect(dist(x.footprint[1], x.footprint[2]), `${x.address.name} depth`).toBeGreaterThanOrEqual(x.campus!.use === 'halls' ? 20 - 1e-6 : 30 - 1e-6);
    }
  }, T);

  it.each(ALL)('departments, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    for (const u of p.universities) {
      const mine = campusOf(p, u);
      const subjects = mine.flatMap((x) => x.campus!.departments);
      expect(new Set(subjects).size, u.name).toBe(subjects.length);
      for (const s of subjects) expect(SUBJECTS).toContain(s);
      for (const x of mine) {
        if (x.campus!.use === 'department') expect(x.campus!.departments.length).toBeGreaterThanOrEqual(1);
        else if (x.campus!.use !== 'main') expect(x.campus!.departments).toEqual([]);
        if (x.campus!.use === 'halls') {
          expect(x.campus!.beds, x.address.name).toBeGreaterThanOrEqual(150);
          expect(x.campus!.beds, x.address.name).toBeLessThanOrEqual(400);
        } else expect(x.campus!.beds, x.address.name).toBe(0);
      }
      expect(ofUse(mine, 'main').some((m) => m.campus!.departments.length >= 1), u.name).toBe(true);
      if (size === DEFAULT_SIZE) expect(mine.some((x) => x.campus!.departments.length >= 2), u.name).toBe(true);
    }
  }, T);

  it.each(ALL)('names, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    for (const u of p.universities) {
      const mine = campusOf(p, u);
      const names = mine.map((x) => x.address.name ?? '');
      for (const nm of names) { expect(nm.length).toBeGreaterThan(0); expect(isReal(nm), nm).toBe(false); }
      expect(new Set(names).size, u.name).toBe(names.length);
      const collegeBuildings = u.cores.slice(1).map((c) => (c.name === 'Royal College' ? 'Royal College Building' : c.name.replace(/ College$/, ' Building')));
      for (const x of ofUse(mine, 'department')) {
        const m = /^(.+) Building$/.exec(x.address.name!);
        expect(m, x.address.name).not.toBeNull();
        expect(SUBJECTS.includes(m![1]) || SURNAMES.includes(m![1]) || collegeBuildings.includes(x.address.name!), x.address.name).toBe(true);
      }
      for (const x of ofUse(mine, 'halls')) expect(x.address.name!.endsWith(' Halls'), x.address.name).toBe(true);
      if (u.kind === 'merged') expect(names.some((nm) => collegeBuildings.includes(nm)), u.name).toBe(true);
    }
  }, T);

  it.each(ALL)('placement, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const k = size / DEFAULT_SIZE;
    for (const u of p.universities) {
      const mine = campusOf(p, u).filter((x) => x.campus!.use !== 'halls');
      for (const x of mine) expect(nearestCore(u, centreOf(x)), x.address.name).toBeLessThanOrEqual(SPREAD_R[u.kind] * k);
      const inCore = mine.filter((x) => dist(centreOf(x), u.cores[0].at) <= CORE_R[u.kind] * k);
      expect(inCore.length, u.name).toBeGreaterThanOrEqual(3);
      if (size === DEFAULT_SIZE && u.kind === 'old') {
        expect(ofUse(mine, 'department').filter((x) => dist(centreOf(x), u.cores[0].at) > CORE_R.old * k).length).toBeGreaterThanOrEqual(2);
      }
    }
  }, T);

  it.each(FULL)('halls out in the city, seed %i', (seed, size) => {
    const p = build(seed, size);
    const u = p.universities.find((x) => x.kind === 'old')!;
    const out = ofUse(campusOf(p, u), 'halls').filter((x) => {
      const d = nearestCore(u, centreOf(x));
      const c = centreOf(x);
      const t = p.districts.find((dd) => dd.id === p.districtAt(c.x, c.y))?.type;
      return d >= 600 && d <= 1500 && (t === 'tenement' || t === 'terrace' || t === 'scheme');
    });
    expect(out.length).toBeGreaterThanOrEqual(1);
  }, T);

  it.each(ALL)('halls stand in housing or centre districts, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const ok = new Set(['centre', 'tenement', 'terrace', 'villa', 'scheme', 'estate']);
    for (const x of p.plots) {
      if (x.campus?.use !== 'halls') continue;
      const c = centreOf(x);
      const t = p.districts.find((d) => d.id === p.districtAt(c.x, c.y))?.type;
      expect(ok.has(t ?? ''), `${x.address.name} in ${t}`).toBe(true);
    }
  }, T);

  it.each(ALL)('every campus plot is addressed on its street, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const streetBy = new Map(p.streets.map((s) => [s.id, s]));
    for (const x of p.plots.filter((q) => q.campus)) {
      const st = streetBy.get(x.streetId);
      expect(st, x.address.name).toBeDefined();
      expect(x.address.street).toBe(st!.name);
      expect(x.address.number).toBeUndefined();
      expect(x.address.name).toBeTruthy();
      expect(x.type).toBe(x.campus!.use === 'halls' ? 'halls' : 'university');
    }
    for (const x of p.plots) if (x.type === 'university' || x.type === 'halls') expect(x.campus).toBeDefined();
  }, T);

  it.each(ALL)('campus plots keep the plot invariants, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    expect(plotOverlaps(p.plots, size).slice(0, 5)).toEqual([]);
    expect(plotChainageOverlaps(p.plots).slice(0, 5)).toEqual([]);
    const campus = p.plots.filter((q) => q.campus);
    expect(campus.length).toBeGreaterThan(0);
    expect(plotFootprintViolations(p, campus).slice(0, 5)).toEqual([]);
  }, T);

  it.each([[3, DEFAULT_SIZE], [4, DEFAULT_SIZE], [2, 4000], [4, 6000]] as [number, number][])('campus plots keep the plot invariants, other maps seed %i size %i', (seed, size) => {
    const p = runPipeline(seed, { size, until: 'units' }) as Required<Pipeline>; // not cached: one use
    expect(plotOverlaps(p.plots, size).slice(0, 5)).toEqual([]);
    expect(plotChainageOverlaps(p.plots).slice(0, 5)).toEqual([]);
    expect(plotFootprintViolations(p, p.plots.filter((q) => q.campus)).slice(0, 5)).toEqual([]);
  }, T);

  it.each(ALL)('units, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const BU = { main: 40, department: 15, library: 6, union: 6, sports: 4, halls: 0 };
    for (const x of p.plots.filter((q) => q.campus)) {
      const c = x.campus!;
      if (c.use === 'halls') {
        expect(c.beds).toBeGreaterThanOrEqual(150);
        expect(c.beds).toBeLessThanOrEqual(400);
        expect(x.dwellings).toBe(Math.ceil(c.beds / 5));
      } else {
        expect(c.beds).toBe(0);
        expect(x.dwellings).toBe(0);
      }
      expect(x.businessUnits, c.use).toBe(BU[c.use]);
    }
  }, T);

  it.each(FULL)('residents stay calibrated, seed %i', (seed, size) => {
    const p = build(seed, size);
    const r = residentsOf(p.plots);
    const beds = p.plots.reduce((a, x) => a + (x.campus?.beds ?? 0), 0);
    const others = p.plots.reduce((a, x) => a + (x.type === 'halls' ? 0 : x.dwellings), 0);
    expect(r).toBeCloseTo(others * 2.1 + beds, 6);
    const err = (r - TARGET_RESIDENTS) / TARGET_RESIDENTS;
    console.log(`seed ${seed}: residents ${Math.round(r)} (${(err * 100).toFixed(2)}%), hall beds ${beds}`);
    if (err > 0.05) {
      // Seed 8 sat 10.3% over before universities (799,802 residents) with every lever at its floor; it may stay
      // over only that way: tenements 3 floors (6 or 9 homes), flats 4 (+-1), towers 40 (+-10).
      for (const x of p.plots) {
        if (x.type === 'tenement') expect([6, 9]).toContain(x.dwellings + (x.entrance ? 1 : 0)); // a station's host is a flat short
        if (x.type === 'flats') expect(x.dwellings).toBeLessThanOrEqual(5);
        if (x.type === 'tower') expect(x.dwellings).toBeLessThanOrEqual(50);
      }
    } else expect(err).toBeGreaterThanOrEqual(-0.05);
  }, T);

  it('stats.residents counts hall beds (seed 1, size 4000)', () => {
    const c = generateCity(1, { size: 4000 });
    expect(c.stats.residents).toBeCloseTo(residentsOf(c.plots), 6);
    expect(c.plots.some((x) => x.type === 'halls')).toBe(true);
  }, T);

  it.each([...SMALL, [1, DEFAULT_SIZE]] as [number, number][])('deterministic, seed %i size %i', (seed, size) => {
    const snap = (q: Required<Pipeline>) => q.plots.filter((x) => x.campus).map((x) => ({ id: x.id, f: x.footprint, a: x.address, c: x.campus, d: x.dwellings }));
    const again = runPipeline(seed, { size, until: 'units' }) as Required<Pipeline>;
    expect(snap(again)).toEqual(snap(build(seed, size)));
  }, T);
});
