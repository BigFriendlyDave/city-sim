import { describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailEdge } from '../../src/model/types';
import { cutAt, dipAt, sunkBy } from '../../src/street/cuttings';
import { deckAt } from '../../src/street/deck';
import { uncut } from '../../src/street/ground';
import { heldOf } from '../../src/street/masts';
import { PLATFORM, platformsOf } from '../../src/street/platforms';
import { buildScene, worldOf } from '../../src/street/scene';
import { STAIR, awningsOf, onStair, stairPoint, wallsOf } from '../../src/street/sunken';
import { relay, relayTransit } from '../../src/street/termini';
import { stepsFrom, viewpointAt } from '../../src/street/walk';
import type { Viewpoint } from '../../src/street/types';

const made = generateCity(1, { size: 15000 }), laid = relay(made);
const city: City = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
const w = worldOf(city), stations = city.rail.nodes.filter((n) => n.station && !n.station.underground);
const down = stations.filter((n) => sunkBy(city, n.id) > 0), finfield = stations.find((n) => n.station!.name === 'Finfield Central')!;
const arms = (id: number): RailEdge[] => city.rail.edges.filter((e) => e.a === id || e.b === id);
/** `s` metres from the station along one of its lines. */
const on = (e: RailEdge, id: number, s: number): number => (e.a === id ? s : polylineLength(e.pts) - s);

describe('stations below the street', () => {
  it('go down where a street crosses them, with all their lines and platforms', () => {
    expect(down.map((n) => n.station!.name)).toContain('Finfield Central');
    expect(down.length).toBeLessThan(stations.length / 4);
    for (const n of down) {
      const deep = sunkBy(city, n.id);
      for (const e of arms(n.id)) for (const s of [0, 20, 40, 70]) expect(dipAt(city, e, on(e, n.id, s))).toBeCloseTo(deep, 5);
      const all = platformsOf(w, n.id);
      expect(all.length).toBeGreaterThanOrEqual(2);
      for (const f of all) f.pts.forEach((p, k) => expect(uncut(city, p) - f.z[k]).toBeGreaterThan(deep - 1));
    }
    expect(platformsOf(w, finfield.id)).toHaveLength(4);
  });

  it('have room for a train under every bridge, and come up again gently', () => {
    let under = 0;
    for (const n of down) for (const e of arms(n.id)) {
      let was: number | null = null;
      for (let s = 0; s < Math.min(200, polylineLength(e.pts)); s += 1) {
        const at = on(e, n.id, s), { pt, dir } = pointAtChainage(e.pts, at), z = Math.max(...[0, 3.3, -3.3].map((o) => uncut(city, { x: pt.x - dir.y * o, y: pt.y + dir.x * o }))) - dipAt(city, e, at);
        if (was !== null) expect(Math.abs(z - was)).toBeLessThan(0.2);
        was = z;
        if (s < 74) for (const r of city.roads.edges) {
          if (!r.bridge || dist(r.pts[0], pt) > 400) continue;
          const q = projectToPolyline(r.pts, pt);
          if (q.dist < r.width / 2) { under++; expect(deckAt(city, r.pts, q.s) - z).toBeGreaterThan(4.8); }
        }
      }
    }
    expect(under).toBeGreaterThan(10);
  });

  it('are dug clear of buildings and of streets on the ground', () => {
    for (const n of down) {
      for (const p of city.plots) if (p.type !== 'gap_site' && p.type !== 'car_park' && dist(p.footprint[0], n) < 300) for (const q of p.footprint) expect(cutAt(city, q)).toBeLessThan(0.01);
      for (const r of city.roads.edges) if (!r.bridge && r.cls !== 'footpath' && dist(r.pts[0], n) < 300) for (let s = 0; s < polylineLength(r.pts); s += 4) expect(cutAt(city, pointAtChainage(r.pts, s).pt)).toBeLessThan(0.01);
    }
  });

  it('are drawn with no ground left standing in them', () => {
    const { ground: g } = buildScene(city, { pos: { x: finfield.x, y: finfield.y } });
    expect(g.fine!.length).toBeGreaterThan(20);
    for (const f of g.fine!) expect(g.z[f.j * g.n + f.i]).toBeLessThan(f.z[0] + 0.01);
  });

  it('have walls that keep off the tracks, and stop under a bridge', () => {
    let under = 0;
    for (const n of down) for (const p of wallsOf(w, n)) {
      p.pts.forEach((q, k) => {
        for (const e of arms(n.id)) expect(projectToPolyline(e.pts, q).dist).toBeGreaterThan(4.5);
        expect(p.top[k]).toBeGreaterThan(p.foot[k]);
        expect(p.top[k]).toBeLessThan(uncut(city, q) + 0.01);
      });
      if (p.under) under++;
    }
    expect(under).toBeGreaterThan(0);
  });

  it('have stairs, clear of bridges, buildings, masts and boards', () => {
    for (const n of down) {
      const { stairs } = n.down!, all = platformsOf(w, n.id), held = arms(n.id).flatMap((e) => heldOf(w, e).masts);
      expect(stairs.length).toBeGreaterThan(0);
      for (const s of stairs) {
        const f = all[s.platform];
        expect(s.foot).toBeCloseTo(f.z[s.end ? f.z.length - 1 : 0] + PLATFORM.top, 5);
        expect(Math.abs(s.top - uncut(city, stairPoint(s, 0.75, STAIR.over)))).toBeLessThan(0.1);
        expect(held.some((m) => onStair(s, m.at, 0.3))).toBe(false);
        for (let x = 0; x < STAIR.landing + s.run; x += 1) for (const off of [STAIR.near, STAIR.far]) {
          const p = stairPoint(s, x, off);
          expect(city.roads.edges.some((r) => r.bridge && projectToPolyline(r.pts, p).dist < r.width / 2)).toBe(false);
          expect(city.plots.some((q) => q.type !== 'gap_site' && pointInPolygon(p, q.footprint))).toBe(false);
        }
      }
      for (const a of awningsOf(w, n, held.map((m) => m.at))) for (const p of a.pts) for (const s of stairs) expect(onStair(s, p, 0)).toBe(false);
    }
  });

  it('are walked down into from the street', () => {
    for (const n of down) {
      const mine = city.roads.edges.filter((e) => e.to === n.id), paths = mine.filter((e) => !e.within);
      expect(paths.length).toBeGreaterThan(0);
      const seen = new Set<string>(), on = new Set<number>(), lows: number[] = [], todo: Viewpoint[] = paths.flatMap((p) => {
        // from the street, or from the far end of a path that came to the station before
        const street = p.meets && city.roads.edges.find((e) => e.id === p.meets!.edge)!, far = made.roads.edges.find((e) => e.id === p.id);
        return street ? [viewpointAt(city, pointAtChainage(street.pts, p.meets!.s).pt)!] : far ? [viewpointAt(city, dist(p.pts[0], n) > dist(p.pts[p.pts.length - 1], n) ? p.pts[0] : p.pts[p.pts.length - 1])!] : [];
      });
      expect(todo.length).toBeGreaterThan(0);
      while (todo.length && seen.size < 20000) for (const { to } of stepsFrom(city, todo.shift()!)) {
        const key = `${to.edgeId}|${Math.round(to.s)}|${to.heading.toFixed(1)}`;
        if (seen.has(key) || dist(to.pos, n) > 300) continue;
        seen.add(key); todo.push(to); on.add(to.edgeId);
        const e = mine.find((x) => x.id === to.edgeId);
        if (e?.within) lows.push(uncut(city, to.pos) + 1.7 - to.z);
      }
      // every stair and every platform with one is come to, and the eye goes down with the steps
      for (const e of mine) if (e.within) expect(on.has(e.id), n.station!.name).toBe(true);
      expect(Math.max(...lows)).toBeGreaterThan(sunkBy(city, n.id) - PLATFORM.top - 1);
    }
  });
});
