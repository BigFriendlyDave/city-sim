import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { plotOverlaps } from './helpers';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { BuildingType, City, Plot } from '../../src/model/types';

const NEW: BuildingType[] = ['hospital', 'council', 'police', 'fire_station', 'bus_depot', 'rail_depot'];
const FULL = [1, 2, 3];
const SMALL = [1, 2, 3, 4, 5, 6];
const cities = new Map<string, City>();
const key = (seed: number, size: number): string => `${seed}@${size}`;

beforeAll(() => {
  for (const s of FULL) cities.set(key(s, 15000), generateCity(s, { size: 15000 }));
  for (const s of SMALL) cities.set(key(s, 4000), generateCity(s, { size: 4000 }));
}, 300_000);

const count = (c: City, t: BuildingType): number => c.plots.filter((p) => p.type === t).length;
const academies = (c: City): Plot[] => c.plots.filter((p) => p.type === 'school' && !!p.address.name?.endsWith('Academy'));
const primaries = (c: City): number => c.plots.filter((p) => p.type === 'school' && !p.address.name?.endsWith('Academy')).length;
const mid = (p: Plot): Vec2 => ({ x: (p.footprint[0].x + p.footprint[2].x) / 2, y: (p.footprint[0].y + p.footprint[2].y) / 2 });
const polyDist = (pt: Vec2, line: Vec2[]): number => projectToPolyline(line, pt).dist;

describe('large employers at full size', () => {
  for (const s of FULL) {
    it(`seed ${s}: counts`, () => {
      const c = cities.get(key(s, 15000))!;
      expect(count(c, 'hospital')).toBeGreaterThanOrEqual(1);
      expect(count(c, 'hospital')).toBeLessThanOrEqual(2);
      expect(count(c, 'council')).toBeGreaterThanOrEqual(3);
      const chambers = c.plots.filter((p) => p.type === 'council' && p.address.name === 'City Chambers');
      expect(chambers.length).toBe(1);
      expect(dist(mid(chambers[0]), c.centre)).toBeLessThanOrEqual(1500);
      expect(count(c, 'police')).toBeGreaterThanOrEqual(4);
      expect(count(c, 'fire_station')).toBeGreaterThanOrEqual(2);
      expect(count(c, 'fire_station')).toBeLessThanOrEqual(3);
      expect(count(c, 'bus_depot')).toBeGreaterThanOrEqual(1);
      expect(count(c, 'rail_depot')).toBeGreaterThanOrEqual(1);
      expect(c.plots.some((p) => p.type === 'hospital' && p.address.name === `${c.name} Royal Infirmary`)).toBe(true);
    });
  }
});

describe('academies', () => {
  for (const [s, size] of [...FULL.map((x) => [x, 15000]), ...SMALL.map((x) => [x, 4000])]) {
    it(`seed ${s} @${size}: count within bounds`, () => {
      const c = cities.get(key(s, size))!;
      const n = academies(c).length, p = primaries(c);
      expect(n).toBeGreaterThanOrEqual(Math.max(1, Math.round(p / 5)));
      expect(n).toBeLessThanOrEqual(Math.max(1, Math.round(p / 3)));
    });
  }
});

describe('small maps', () => {
  for (const s of SMALL) {
    it(`seed ${s} @4000 places one of each`, () => {
      const c = cities.get(key(s, 4000))!;
      expect(count(c, 'hospital')).toBe(1);
      for (const t of ['council', 'police', 'fire_station'] as const) expect(count(c, t), t).toBeGreaterThanOrEqual(1);
      expect(academies(c).length).toBeGreaterThanOrEqual(1);
    });
  }
});

describe('size 3000', () => {
  it('seeds 1-3: generation succeeds and each kind that scales down is present', () => {
    for (const seed of [1, 2, 3]) {
      const c = generateCity(seed, { size: 3000 });
      expect(count(c, 'hospital'), `${seed}`).toBe(1);
      for (const t of ['council', 'police', 'fire_station'] as const) expect(count(c, t), `${seed} ${t}`).toBeGreaterThanOrEqual(1);
      expect(academies(c).length, `${seed}`).toBeGreaterThanOrEqual(1);
    }
  }, 120_000);
});

describe('every new plot', () => {
  for (const [s, size] of [...FULL.map((x) => [x, 15000]), ...SMALL.map((x) => [x, 4000])]) {
    it(`seed ${s} @${size}: shape, siting and no overlaps`, () => {
      const c = cities.get(key(s, size))!;
      const streets = new Map(c.streets.map((st) => [st.id, st]));
      const mine = c.plots.filter((p) => (NEW as string[]).includes(p.type));
      for (const p of mine) {
        expect(p.businessUnits, p.id).toBe(1);
        expect(p.dwellings, p.id).toBe(0);
        expect(p.address.name, p.id).toBeTruthy();
        const st = streets.get(p.streetId)!;
        const nearest = Math.min(...p.footprint.map((v) => polyDist(v, st.line)));
        expect(nearest, p.id).toBeLessThanOrEqual(15);
        if (p.type === 'bus_depot' || p.type === 'fire_station') expect(st.cls, p.id).toBe('main');
        if (p.type === 'rail_depot') {
          const d = Math.min(...c.rail.edges.map((e) => Math.min(...e.pts.map((v) => dist(v, mid(p))))));
          expect(d, p.id).toBeLessThanOrEqual(300);
        }
      }
      for (const p of academies(c)) expect(p.businessUnits).toBe(0);
      const ids = new Set(mine.map((p) => p.id));
      const bad = plotOverlaps(c.plots, c.size).filter((pair) => ids.has(pair.split('~')[0]) || ids.has(pair.split('~')[1]));
      expect(bad).toEqual([]);
    });
  }
});
