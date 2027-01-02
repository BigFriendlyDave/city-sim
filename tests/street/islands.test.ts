import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { laid, trackMeshes } from '../../src/map/tracks3d';
import { makeKit } from '../../src/map/textures';
import { sceneToObject } from '../../src/map/street3d';
import type { City, RailEdge, RailNode } from '../../src/model/types';
import { accessesOf } from '../../src/street/access';
import { stationWays } from '../../src/street/bridgeways';
import { nextCalls, platformFor } from '../../src/street/calls';
import { crossoversOf } from '../../src/street/crossovers';
import { RAIL_TRACK } from '../../src/street/cuttings';
import { footbridgeOf } from '../../src/street/footbridges';
import type { World } from '../../src/street/greenery';
import { RAMP, SPREAD, islandOf, spreadAt, wideBy } from '../../src/street/islands';
import type { Island } from '../../src/street/islands';
import { heldOf } from '../../src/street/masts';
import { PLATFORM, onPlatform, platformsOf } from '../../src/street/platforms';
import { besideAt, middle, placeOn, runningOn } from '../../src/street/running';
import { ridersNear } from '../../src/street/riders';
import { buildScene, worldOf } from '../../src/street/scene';
import { trainServices } from '../../src/street/services';
import { relay, relayTransit } from '../../src/street/termini';
import { stepsFrom, viewpointAt } from '../../src/street/walk';
import { cacheOf } from '../../src/street/walkers';

describe('island platforms', () => {
  let city: City, w: World, all: { n: RailNode; i: Island; e: RailEdge; pts: Vec2[] }[];
  beforeAll(() => {
    const made = generateCity(1, { size: 15000 }), l = relay(made);
    city = { ...made, rail: l.rail, roads: l.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, l.swaps) };
    w = worldOf(city);
    all = city.rail.nodes.flatMap((n) => { const i = islandOf(w, n); if (!i) return []; const e = city.rail.edges.find((x) => x.id === i.edge)!; return [{ n, i, e, pts: i.back ? [...e.pts].reverse() : e.pts }]; });
  }, 60_000);

  it('are where lines end and nowhere else, each in two halves back to back with no footbridge', () => {
    expect(all.length).toBeGreaterThanOrEqual(3);
    for (const { n } of all) {
      expect(city.rail.edges.filter((e) => e.a === n.id || e.b === n.id)).toHaveLength(1);
      const f = platformsOf(w, n.id);
      expect(f.map((x) => [x.island, x.number])).toEqual([[true, 1], [true, 2]]);
      expect(footbridgeOf(w, n)).toBeNull();
    }
  });

  it('have their tracks spread round them, gently, and as far from the platform as any other', () => {
    for (const { n, i, e, pts } of all) {
      const total = polylineLength(e.pts), wide = (d: number): number => wideBy(w, e, i.back ? total - d : d);
      for (const f of platformsOf(w, n.id)) for (const p of f.pts) {
        const { s, dist: off } = projectToPolyline(pts, p);
        expect(off).toBeCloseTo(PLATFORM.far, 1);
        // from the platform's edge to the middle of its track
        expect(RAIL_TRACK + wide(s) - (off - PLATFORM.near)).toBeCloseTo(PLATFORM.near - RAIL_TRACK, 1);
      }
      expect(wide(i.full + RAMP + 1)).toBe(0);
      for (let d = 0; d < i.full + RAMP + 5; d++) { expect(Math.abs(wide(d + 1) - wide(d))).toBeLessThan(0.11); expect(wide(d)).toBeCloseTo(spreadAt(i, d), 9); }
    }
  });

  it('keep clear of buildings, streets, trees, fences, masts and water', () => {
    for (const { n, i, e, pts } of all) {
      const s = buildScene(city, { pos: pointAtChainage(pts, i.full / 2).pt }, 130), masts = heldOf(w, e).masts.filter((m) => projectToPolyline(pts, m.at).s < i.full + RAMP);
      for (let d = i.start; d < i.full + RAMP; d += 3) {
        const { pt, dir } = pointAtChainage(pts, d), out = RAIL_TRACK + spreadAt(i, d) + 1.5;
        for (const o of [-out, -out / 2, 0, out / 2, out]) {
          const p = { x: pt.x - dir.y * o, y: pt.y + dir.x * o };
          for (const b of s.buildings) expect(pointInPolygon(p, b.footprint), n.station!.name).toBe(false);
          // but for the way to the foot of its slope
          for (const r of s.roads) if (r.cls !== 'footpath' || (d < i.full && r.edge !== undefined)) expect(projectToPolyline(r.pts, p).dist, n.station!.name).toBeGreaterThan(r.width / 2 + r.pavement);
          for (const t of [...s.trees, ...s.lamps, ...s.benches, ...s.bins]) expect(dist(t.at, p), n.station!.name).toBeGreaterThan(0.5);
          for (const t of s.fences) expect(projectToPolyline(t.pts, p).dist).toBeGreaterThan(0.2);
          for (const t of masts) expect(dist(t.at, p)).toBeGreaterThan(0.5);
          for (const t of s.water) expect(pointInPolygon(p, t.polygon)).toBe(false);
        }
      }
      for (const t of masts) { expect(t.on).toBe('ground'); expect(platformsOf(w, n.id).some((f) => onPlatform(f, t.at, 0))).toBe(false); }
      // room to change tracks before they spread
      const x = crossoversOf(w).find((o) => o.node === n.id)!;
      expect(x.from).toBeGreaterThan(i.full + RAMP); expect(x.to).toBeLessThan(polylineLength(e.pts));
    }
  });

  it('have rails that run where the trains do, as far as the buffers', () => {
    const { n, i, e, pts } = all[0], s = buildScene(city, { pos: pointAtChainage(pts, i.full / 2).pt }, 120), line = s.lines.find((l) => l.route === `${e.id}`)!;
    expect(projectToPolyline(pts, laid(line).pts[i.back ? laid(line).pts.length - 1 : 0]).s).toBeCloseTo(i.start, 1);
    expect(s.buffers).toHaveLength(1);
    expect(s.buffers![0].half).toBeCloseTo(RAIL_TRACK + SPREAD, 9);
    const sq = { x0: s.centre.x - 120, y0: s.centre.y - 120, x1: s.centre.x + 120, y1: s.centre.y + 120 };
    const g = trackMeshes(THREE, makeKit(THREE), { ...s, lines: [line] }, sq).find((m) => m.userData.part === 'rails')!.geometry.getAttribute('position');
    const rails = Array.from({ length: g.count }, (_, k) => ({ x: g.getX(k), y: g.getZ(k) }));
    const v = trainServices(city).find((x) => x.begins && x.route.stopIds.includes(`r${n.id}`) && platformFor(platformsOf(w, n.id), x, x.stops[0].s))!;
    for (let d = i.start + 2; d < i.full + RAMP; d += 4) {
      const { at, dir } = placeOn(v, d), o = besideAt(v, d), mid = { x: at.x + dir.y * o, y: at.y - dir.x * o };
      // the rails' points just before and just after a wheel, across the track: the rail goes straight from one to the other
      for (const side of [0.75, -0.75]) {
        const near = (k: 1 | -1): number => {
          const list = rails.map((r) => ({ f: ((r.x - mid.x) * dir.x + (r.y - mid.y) * dir.y) * k, c: (r.x - mid.x) * dir.y - (r.y - mid.y) * dir.x - side })).filter((r) => r.f >= -0.01 && r.f < 5.1 && Math.abs(r.c) < 0.6), f = Math.min(...list.map((r) => r.f));
          const c = list.filter((r) => r.f < f + 0.05).map((r) => r.c);
          return (Math.min(...c) + Math.max(...c)) / 2;
        };
        const a = near(1), b = near(-1);
        expect(Math.min(a, b)).toBeLessThan(0.06); expect(Math.max(a, b)).toBeGreaterThan(-0.06);
      }
    }
  });

  it('have trains that come in, stand at the platform and go out again, and none that appear or vanish', () => {
    const trains = trainServices(city);
    for (const { n } of all) {
      const goes = trains.filter((v) => (v.way > 0 ? v.route.stopIds[0] : v.route.stopIds[v.route.stopIds.length - 1]) === `r${n.id}`);
      expect(goes.length).toBeGreaterThan(0);
      for (const v of goes) {
        expect(v.begins).toBeDefined();
        expect(platformFor(platformsOf(w, n.id), v, v.stops[0].s)).not.toBeNull();
        expect(Math.abs(besideAt(v, v.stops[0].s))).toBeCloseTo(RAIL_TRACK + SPREAD, 9);
      }
      for (let t = 0; t < 900; t += 7) for (const v of trains) for (const r of runningOn(v, t)) if (dist(middle(r).at, n) < 150) expect(r.there).toBe(1);
      expect(nextCalls(city, n.id, 'from', 0, 3).every((c) => c.platform > 0)).toBe(true);
    }
  });

  it('have a roof on posts down the middle, with the name, and boards for both sides', () => {
    for (const { n, i } of all) {
      const s = buildScene(city, { pos: i.pts[8] }, 60), g = sceneToObject(THREE, { ...s, buildings: [] }), m = g.children.find((o) => o.userData.marker === 'station' && o.userData.text === n.station!.name)!;
      g.updateMatrixWorld(true);
      const posts = m.children.filter((o) => (o as THREE.Mesh).isMesh).map((o) => o.getWorldPosition(new THREE.Vector3()));
      expect(posts).toHaveLength(3);
      for (const p of posts) expect(projectToPolyline(i.pts, { x: p.x, y: p.z }).dist).toBeLessThan(0.3);
      expect(g.children.filter((o) => o.userData.kind === 'platform' && o.userData.text === n.station!.name)).toHaveLength(4);
    }
  });

  it('have trains at both platforms in turn, where one line ends', () => {
    for (const { n } of all) for (const k of [1, 2]) {
      const calls = nextCalls(city, n.id, 'from', 0, 3, k);
      expect(calls).toHaveLength(3);
      expect(calls[1].due - calls[0].due).toBeCloseTo(900, 3);
    }
    // one that comes in goes out again from the same platform: none is there one moment and gone the next
    const trains = trainServices(city), at = (t: number): { id: string; p: Vec2 }[] => trains.flatMap((v) => runningOn(v, t)).map((r) => ({ id: r.id, p: middle(r).at })).filter(({ p }) => all.some(({ n }) => dist(n, p) < 130));
    let was = at(0), turned = 0;
    for (let t = 1; t <= 1800; t++) {
      const now = at(t);
      for (const { id, p } of was) if (!now.some((o) => o.id === id) && all.some(({ n }) => dist(n, p) < 100)) { turned++; expect(now.some((o) => dist(o.p, p) < 0.01)).toBe(true); }
      was = now;
    }
    expect(turned).toBeGreaterThanOrEqual(all.length * 4);
  });

  it('are walked to past the buffers, over no track, by passengers who wait on both sides of the posts', () => {
    const ways = accessesOf(w, cacheOf(w));
    for (const { n, i, pts } of all) {
      ways.accessOf(n).forEach((l) => { expect(l.length, n.station!.name).toBeGreaterThan(0); for (const a of l) expect(a.end).toBe(0); });
      let waiting = 0;
      const sides = new Set<number>();
      for (let t = 0; t < 900; t += 90) for (const x of ridersNear(w, pointAtChainage(pts, i.full / 2).pt, 200, { t, minute: 1050, runs: false } as Parameters<typeof ridersNear>[3])) {
        x.way.pts.forEach((p, k) => {
          const { s, dist: d, side } = projectToPolyline(pts, p);
          // the last two places are in the train
          const inside = k < 2 || k > x.way.pts.length - 3;
          if (s > i.start && s < i.full && d < 6 && !inside) expect(d, n.station!.name).toBeLessThan(2.1);
          if (s > i.start && s < i.full && d < 2) { waiting++; sides.add(side); }
        });
      }
      expect(waiting).toBeGreaterThan(20);
      expect(sides.size).toBe(2);
    }
  });

  it('can be gone round by the viewer, from the path', () => {
    for (const { n, i, pts } of all) {
      const ways = stationWays(city, n);
      // one from each path, and one along either side
      expect(ways.filter((e) => !e.meets)).toHaveLength(2);
      expect(ways.length).toBeGreaterThan(2);
      for (const e of ways) for (let k = 1; k < e.pts.length; k++) expect(Math.abs(e.within!.level[k] - e.within!.level[k - 1])).toBeLessThan(0.45 * dist(e.pts[k], e.pts[k - 1]) + 0.05);
      // never nearer to a track than a platform's edge
      for (const e of ways) for (const p of e.pts) { const q = projectToPolyline(pts, p); if (q.s > i.start) expect(q.dist).toBeLessThan(3); }
      const seen = new Set<number>(), done = new Set<string>(), todo = [viewpointAt(city, n, 150)!];
      while (todo.length && done.size < 400) { const v = todo.shift()!; seen.add(v.edgeId); for (const { to } of stepsFrom(city, v)) { const key = `${to.edgeId}:${Math.round(to.s)}`; if (dist(to.pos, n) < 160 && !done.has(key)) { done.add(key); todo.push(to); } } }
      for (const e of ways) expect(seen.has(e.id), n.station!.name).toBe(true);
    }
  });
});
