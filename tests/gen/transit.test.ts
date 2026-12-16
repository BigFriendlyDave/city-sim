import { describe, it, expect, beforeAll } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { polylineLength } from '../../src/core/geom';
import type { City } from '../../src/model/types';

const cities: [string, City][] = [];
beforeAll(() => {
  cities.push(['1@6000', generateCity(1, { size: 6000 })]);
  cities.push(['4@6000', generateCity(4, { size: 6000 })]);
}, 600_000);

describe('transit network: rail routes', () => {
  it('rail routes mirror rail lines', () => {
    for (const [what, city] of cities) {
      const routes = city.transit!.routes.filter((r) => r.mode === 'rail');
      expect(routes.map((r) => r.id), what).toEqual(city.rail.lines.map((l) => l.id));
      for (const l of city.rail.lines) {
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
