import { describe, it, expect, beforeAll } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { polylineLength } from '../../src/core/geom';
import type { City } from '../../src/model/types';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { buildWalkGraph, walkPath } from '../../src/transit/walk';

const cities: [string, City][] = [];
const wet = new Map<string, (x: number, y: number) => boolean>();
beforeAll(() => {
  for (const [seed, size] of [[1, 6000], [4, 6000]]) {
    cities.push([`${seed}@${size}`, generateCity(seed, { size })]);
    wet.set(`${seed}@${size}`, (runPipeline(seed, { size, until: 'water' }) as Pipeline).w.isWater);
  }
}, 600_000);

describe('transit network: rail routes', () => {
  it('rail routes mirror rail lines', () => {
    for (const [what, city] of cities) {
      const routes = city.transit!.routes.filter((r) => r.mode === 'rail');
      const lines = city.rail.lines.filter((l) => l.nodeIds.filter((id) => city.rail.nodes[id].station).length >= 2);
      expect(routes.map((r) => r.id), what).toEqual(lines.map((l) => l.id));
      for (const l of lines) {
        const r = routes.find((x) => x.id === l.id)!;
        const stations = l.nodeIds.filter((id) => city.rail.nodes[id].station).map((id) => `r${id}`);
        expect(r.stopIds, `${what} ${l.id}`).toEqual(stations);
        expect(r.loop).toBe(false);
        expect(r.headway).toBe(l.kind === 'mainline' ? 15 : 30);
      }
    }
  });

  it('every stop has an entrance on the road graph', () => {
    for (const [what, city] of cities) {
      for (const s of city.transit!.stops) {
        expect(s.entrance, `${what} ${s.id}`).toBeGreaterThanOrEqual(0);
        expect(s.entrance).toBeLessThan(city.roads.nodes.length);
        if (s.railNode !== undefined) {
          const t = city.transfers.find((x) => x.kind === 'station_entrance' && x.railNode === s.railNode);
          if (t) expect(s.entrance, `${what} ${s.id}`).toBe(t.roadNode);
        }
      }
    }
  });

  it('ride minutes follow track length', () => {
    for (const [what, city] of cities) {
      for (const r of city.transit!.routes.filter((x) => x.mode === 'rail')) {
        expect(r.minutes.length, `${what} ${r.id}`).toBe(r.stopIds.length - 1);
        const sum = r.minutes.reduce((a, b) => a + b, 0);
        expect(Math.abs(sum - (polylineLength(r.track) / 1000 / 45) * 60), `${what} ${r.id}`).toBeLessThan(1e-6);
        for (const m of r.minutes) expect(m).toBeGreaterThan(0);
      }
    }
  });

  it('stops list their routes', () => {
    for (const [what, city] of cities) {
      const byId = new Map(city.transit!.stops.map((s) => [s.id, s]));
      for (const r of city.transit!.routes) for (const id of r.stopIds) expect(byId.get(id)?.routeIds, `${what} ${r.id} ${id}`).toContain(r.id);
      for (const s of city.transit!.stops) expect(s.routeIds).toEqual([...s.routeIds].sort());
    }
  });
});

describe('transit network: short rail lines', () => {
  it('a rail line with one station is not a route, and no stop is left without one', () => {
    const c = generateCity(19, { size: 3000 });
    const t = c.transit!;
    for (const r of t.routes) expect(r.stopIds.length, r.id).toBeGreaterThanOrEqual(2);
    for (const s of t.stops) expect(s.routeIds.length, s.id).toBeGreaterThan(0);
    for (const s of t.stops) for (const id of s.routeIds) expect(t.routes.some((r) => r.id === id && r.stopIds.includes(s.id)), `${s.id} ${id}`).toBe(true);
  }, 60_000);
});

describe('transit network: interchanges', () => {
  it('interchanges are short walks on roads', () => {
    for (const [what, city] of cities) {
      const g = buildWalkGraph(city.roads);
      const ent = new Map(city.transit!.stops.map((s) => [s.id, s.entrance]));
      for (const i of city.transit!.interchanges) {
        expect(i.a < i.b, `${what} ${i.a}-${i.b}`).toBe(true);
        expect(i.metres).toBeLessThanOrEqual(150);
        const w = walkPath(g, ent.get(i.a)!, ent.get(i.b)!, 150);
        expect(w, `${what} ${i.a}-${i.b}`).not.toBeNull();
        expect(Math.abs(w!.metres - i.metres)).toBeLessThan(1e-6);
      }
    }
  });

  it('interchange walks cross water only on bridges', () => {
    for (const [what, city] of cities) {
      const g = buildWalkGraph(city.roads);
      const isWater = wet.get(what)!;
      const ent = new Map(city.transit!.stops.map((s) => [s.id, s.entrance]));
      for (const i of city.transit!.interchanges) {
        const w = walkPath(g, ent.get(i.a)!, ent.get(i.b)!, 150)!;
        for (let k = 1; k < w.nodes.length; k++) {
          const a = w.nodes[k - 1], b = w.nodes[k];
          const e = city.roads.edges.find((x) => (x.a === a && x.b === b) || (x.a === b && x.b === a))!;
          if (!e.bridge) for (const p of e.pts) expect(isWater(p.x, p.y), `${what} ${i.a}-${i.b} edge ${e.id}`).toBe(false);
        }
      }
    }
  });
});

describe('transit stage time', () => {
  it('builds in 1.5 s at full size (best of 3)', () => {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      let ms = Infinity;
      generateCity(1, { onStageTime: (s, t) => { if (s === 'transit') ms = t; } });
      best = Math.min(best, ms);
    }
    expect(best).toBeLessThanOrEqual(1500);
  }, 600_000);
});
