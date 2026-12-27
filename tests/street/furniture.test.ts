import { beforeAll, describe, expect, it } from 'vitest';
import { bbox, convexOverlap, dist, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { SpatialGrid } from '../../src/core/spatial';
import { generateCity } from '../../src/gen/city';
import type { City, GEdge } from '../../src/model/types';
import { CAR_SIZE } from '../../src/street/furniture';
import { lookOf } from '../../src/street/looks';
import { buildScene, standOf } from '../../src/street/scene';
import type { Scene, SceneCar } from '../../src/street/types';

const around = (p: Vec2, r: number) => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const cases: { city: City; scenes: Scene[]; roads: SpatialGrid<GEdge>; degree: Map<number, number> }[] = [];
beforeAll(() => {
  for (const seed of [4, 7]) {
    const city = generateCity(seed, { size: 4000 });
    const roads = new SpatialGrid<GEdge>(city.size, 100), degree = new Map<number, number>();
    for (const e of city.roads.edges) { roads.insert(e, bbox(e.pts)); for (const n of [e.a, e.b]) degree.set(n, (degree.get(n) ?? 0) + 1); }
    const scenes: Scene[] = [];
    for (const x of [1300, 2000, 2700]) for (const y of [1300, 2000, 2700]) scenes.push(buildScene(city, { pos: { x, y } }));
    cases.push({ city, scenes, roads, degree });
  }
}, 120000);

const box = (c: SceneCar): Vec2[] => {
  const { length: l, width: w } = CAR_SIZE[c.shape];
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([a, b]) => ({ x: c.at.x + (c.along.x * a * l - c.along.y * b * w) / 2, y: c.at.y + (c.along.y * a * l + c.along.x * b * w) / 2 }));
};

describe('street furniture', () => {
  it('puts out plenty of both', () => {
    for (const { scenes } of cases) {
      expect(scenes.reduce((n, s) => n + s.lamps.length, 0)).toBeGreaterThan(200);
      expect(scenes.reduce((n, s) => n + s.cars.length, 0)).toBeGreaterThan(200);
      expect(new Set(scenes.flatMap((s) => s.cars.map((c) => c.shape))).size).toBe(4);
    }
  });

  it('is the same from any viewpoint', () => {
    const { city } = cases[0];
    const a = buildScene(city, { pos: { x: 2700, y: 2700 } }), b = buildScene(city, { pos: { x: 2780, y: 2750 } });
    for (const key of ['lamps', 'cars'] as const) {
      const here = new Map(b[key].map((o) => [`${o.at.x}|${o.at.y}`, o]));
      const both = a[key].filter((o) => dist(o.at, b.centre) < 250);
      expect(both.length).toBeGreaterThan(10);
      for (const o of both) {
        const { z, ...rest } = here.get(`${o.at.x}|${o.at.y}`)!;
        expect(rest).toMatchObject('shape' in o ? { along: o.along, shape: o.shape, colour: o.colour } : { toRoad: (o as Scene['lamps'][number]).toRoad });
        expect(Math.abs(z - o.z)).toBeLessThan(0.1);
      }
    }
  });

  it('parks every car on one side of a local street, clear of junctions, stops and other cars', () => {
    for (const { city, scenes, roads, degree } of cases) for (const s of scenes) {
      const stops = (city.transit?.stops ?? []).filter((t) => dist(t.at, s.centre) < 300);
      for (const [i, c] of s.cars.entries()) {
        const near = [...roads.query(around(c.at, 30))].map((e) => ({ e, d: projectToPolyline(e.pts, c.at).dist })).sort((a, b) => a.d - b.d);
        const { e } = near[0];
        expect(e.cls).toBe('local');
        expect(e.bridge).toBe(false);
        for (const q of box(c)) {
          const d = projectToPolyline(e.pts, q).dist;
          expect(d).toBeLessThan(e.width / 2);
          expect(d).toBeGreaterThan(1.5); // the way through the middle stays open
        }
        for (const { e: o, d } of near.slice(1)) {
          const on = [e.a, e.b].some((n) => (n === o.a || n === o.b) && degree.get(n) === 2) && o.cls === e.cls;
          if (!on && o.cls !== 'footpath') expect(d).toBeGreaterThan(o.width / 2 + 8.9);
        }
        for (const t of stops) expect(dist(t.at, c.at)).toBeGreaterThan(15.9);
        for (const o of s.cars.slice(i + 1)) if (dist(o.at, c.at) < 6) expect(convexOverlap(box(c), box(o))).toBe(false);
      }
    }
  });

  it('stands every lamp on a pavement, clear of carriageways, walls, doors and steps', () => {
    for (const { city, scenes, roads } of cases) for (const s of scenes) {
      for (const l of s.lamps) {
        const near = [...roads.query(around(l.at, 30))].map((e) => ({ e, d: projectToPolyline(e.pts, l.at).dist - e.width / 2 }));
        for (const { d } of near) expect(d).toBeGreaterThan(0.3);
        expect(near.some(({ e, d }) => d < 0.6 && (l.tall ? e.cls === 'main' : e.cls === 'local'))).toBe(true);
      }
      for (const p of city.plots) {
        if (dist(p.footprint[0], s.centre) > 260 || p.type === 'gap_site' || p.type === 'car_park') continue;
        const look = lookOf(city, p);
        const st = look && standOf(city, p, look);
        for (const l of s.lamps) {
          if (dist(l.at, p.footprint[0]) > 60) continue;
          expect(pointInPolygon(l.at, p.footprint)).toBe(false);
          for (const d of st?.doors ?? []) expect(dist(d.at, l.at)).toBeGreaterThan(0.9);
        }
      }
    }
  });

  it('sets cars level with the road under them', () => {
    for (const { scenes } of cases) for (const s of scenes) for (const c of s.cars) {
      expect(Number.isFinite(c.z)).toBe(true);
      expect(Math.abs(c.rise)).toBeLessThan(0.25);
      expect(Math.abs(c.lean)).toBeLessThan(0.25);
    }
  });
});
