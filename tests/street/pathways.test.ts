import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, polylineLength, projectToPolyline, segIntersect } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { accessesOf } from '../../src/street/access';
import { rewalk } from '../../src/street/pathways';
import { platformsOf } from '../../src/street/platforms';
import { ridersNear } from '../../src/street/riders';
import { worldOf } from '../../src/street/scene';
import { relay, relayJourney, relayTransit } from '../../src/street/termini';
import type { Relaid } from '../../src/street/termini';
import { cacheOf } from '../../src/street/walkers';
import { buildJourneyGraph, planJourney } from '../../src/transit/planner';

let made: City, laid: Relaid, city: City;
const station = (name: string): RailNode => city.rail.nodes.find((n) => n.station?.name === name)!;
const accessTo = (n: RailNode) => { const w = worldOf(city); return accessesOf(w, cacheOf(w)).accessOf(n); };
const ends = (pts: { x: number; y: number }[]) => [pts[0], pts[pts.length - 1]];

beforeAll(() => {
  layOut(15);
}, 120_000);

function layOut(seed: number): void {
  made = generateCity(seed, { size: 15000 });
  laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
}

describe('paths to stations that led along the railway', () => {
  it('are laid again between the same places, on one side of the line, clear of it and of houses', () => {
    expect(laid.moved).toHaveLength(3);
    const open = city.rail.edges.filter((e) => !e.tunnel);
    for (const m of laid.moved) {
      const e = city.roads.edges.find((o) => o.id === m.id)!, n = city.rail.nodes.find((o) => o.station && ends(m.pts).some((p) => dist(p, o) < 0.01))!;
      expect(e.pts).toEqual(m.pts);
      expect(made.roads.edges.find((o) => o.id === m.id)!.pts).toEqual(m.was);
      ends(m.was).forEach((p, k) => expect(dist(p, ends(m.pts)[k])).toBeLessThan(0.01));
      const long = polylineLength(m.pts);
      expect(long).toBeLessThan(polylineLength(m.was) * 1.3);
      const start = ends(m.pts).find((p) => dist(p, n) > 1)!;
      for (let s = 0; s <= long; s += 2) {
        const p = pointAtChainage(m.pts, s).pt;
        for (const q of city.plots) if (q.type !== 'gap_site' && dist(p, q.footprint[0]) < 150) expect(projectToPolyline([...q.footprint, q.footprint[0]], p).dist).toBeGreaterThan(1.5);
        if (dist(p, n) < 17 || dist(p, start) < 26) continue;
        for (const r of open) if (projectToPolyline(r.pts, p).dist < 8.9) throw new Error(`${n.station!.name} at ${s.toFixed(0)}`);
      }
      // it comes to the line at the station, and nowhere else
      for (const r of open) for (let i = 1; i < m.pts.length; i++) for (let k = 1; k < r.pts.length; k++) { const x = segIntersect(m.pts[i - 1], m.pts[i], r.pts[k - 1], r.pts[k]); if (x) expect(dist(x.pt, n)).toBeLessThan(0.1); }
    }
  });

  it('lead to the platforms, where people wait then', () => {
    const w = worldOf(city);
    for (const name of ['North Castmoss Station', 'East Gartside Station', 'Kilness Station']) {
      const n = station(name);
      expect(accessTo(n).map((l) => l.length > 0), name).toEqual([true, true]);
      const waiting = new Set<string>();
      for (let t = 0; t < 900; t += 60) for (const x of ridersNear(w, n, 60, { t, minute: 1050, runs: false } as Parameters<typeof ridersNear>[3])) waiting.add(x.id);
      expect(waiting.size, name).toBeGreaterThan(10);
    }
  });

  it('are followed by the journeys on the map', () => {
    const { was, pts } = laid.moved[0], out = { x: 1, y: 2 };
    expect(rewalk([out, ...was], laid.moved)).toEqual([out, ...pts]);
    expect(rewalk([...was].reverse(), laid.moved)).toEqual([...pts].reverse());
    expect(rewalk([out, was[0]], laid.moved)).toEqual([out, was[0]]);
    const graph = buildJourneyGraph(made), from = station('East Gartside Station'), to = station('North Castmoss Station');
    const walk = city.roads.edges.filter((e) => e.streetId !== undefined && dist(e.pts[0], from) < 400).map((e) => e.pts[0]);
    const found = walk.some((p) => {
      const j = planJourney(graph, p, { x: to.x, y: to.y });
      if (!j) return false;
      const now = relayJourney(j, p, to, laid);
      return now.legs.some((l, i) => l.kind === 'walk' && JSON.stringify(l) !== JSON.stringify(j.legs[i]) && laid.moved.some((m) => m.pts.every((q) => l.path.some((o) => dist(o, q) < 0.01))));
    });
    expect(found).toBe(true);
  });
});

describe('long paths to stations', () => {
  it('are walked all the way', () => {
    layOut(77);
    const n = station('East Hillfoot Station'), l = accessTo(n);
    expect(platformsOf(worldOf(city), n.id)).toHaveLength(2);
    for (const a of l) { expect(a).toHaveLength(1); expect(a[0].legs.reduce((s, q) => s + Math.abs(q.to - q.from), 0)).toBeGreaterThan(900); }
  }, 120_000);
});
