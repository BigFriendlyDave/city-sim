import { beforeAll, describe, expect, it } from 'vitest';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { emptiesOn } from '../../src/street/empties';
import { PLATFORM, platformsOf } from '../../src/street/platforms';
import { bridgePoint, footbridgeOf } from '../../src/street/footbridges';
import { islandOf } from '../../src/street/islands';
import { ridersNear } from '../../src/street/riders';
import { middle, runningOn, trainServices, tramServices } from '../../src/street/services';
import { worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import { along, lasts, progress } from '../../src/street/walkers';
import type { Walker } from '../../src/street/walkers';

let city: City, bare: City, halls: RailNode[], small: RailNode[], stops: Vec2[], people: Walker[];
const T = 5000, RUSH = 1038;
const at = (t: number, minute = RUSH) => ({ t, minute, runs: false });
const all = (spots: Vec2[], r: number): Walker[] => {
  const out = new Map<string, Walker>();
  for (const p of spots) for (let t = T; t < T + 900; t += 90) for (const x of ridersNear(worldOf(city), p, r, at(t))) out.set(x.id, x);
  return [...out.values()];
};
beforeAll(() => {
  const made = generateCity(433, { size: 15000 }), laid = relay(made);
  bare = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: null };
  city = { ...bare, transit: relayTransit(made.transit!, laid.swaps) };
  const open = city.rail.nodes.filter((n) => n.station && !n.station.underground);
  halls = open.filter((n) => n.hall);
  small = open.filter((n) => !n.hall);
  stops = city.transit!.stops.filter((s) => s.railNode === undefined && city.transit!.routes.some((r) => r.mode === 'tram' && r.stopIds.includes(s.id))).map((s) => s.at);
  people = all([...halls, ...small.slice(0, 25), ...stops.slice(0, 20)], 60);
}, 120_000);

describe('people going by train and tram', () => {
  it('get on and off only what stands there', () => {
    expect(people.length).toBeGreaterThan(1000);
    const services = [...trainServices(city), ...tramServices(city)], seen = new Map<number, { at: Vec2; dir: Vec2; half: number }[]>();
    const standing = (t: number): { at: Vec2; dir: Vec2; half: number }[] => {
      let l = seen.get(t);
      if (!l) seen.set(t, (l = [...services.flatMap((v) => runningOn(v, t)), ...emptiesOn(city, t)].map((r) => ({ ...middle(r), half: r.service.kind === 'rail' ? 26 : 11 }))));
      return l;
    };
    let wrong = 0;
    for (const x of people) {
      const on = x.way.from !== null, t = on ? x.start + lasts(x) : x.start, p = x.way.pts[on ? x.way.pts.length - 1 : 0];
      expect(on ? x.way.to : x.way.from).toBeNull();
      // it is there from a little before until a little after, and has not moved
      for (const q of [Math.floor(t), Math.ceil(t)]) if (!standing(q).some((v) => Math.abs((p.x - v.at.x) * v.dir.x + (p.y - v.at.y) * v.dir.y) < v.half && Math.abs((p.x - v.at.x) * v.dir.y - (p.y - v.at.y) * v.dir.x) < 2.2)) wrong++;
    }
    expect(wrong).toBe(0);
  });

  it('wait on a platform, and never cross the line', () => {
    const w = worldOf(city), bridges = new Set(city.roads.edges.filter((e) => e.bridge).map((e) => e.id));
    let waiting = 0, over = 0, steps = 0;
    for (const x of people.filter((_, i) => i % 3 === 0)) {
      const last = x.way.stops[x.way.stops.length - 1];
      if (x.way.from && !x.id.startsWith('T')) {
        const p = along(x.way, last.at).at;
        expect([...halls, ...small].some((n) => dist(n, p) < 110 && platformsOf(w, n.id).some((f) => { const d = projectToPolyline(f.pts, p).dist; return d > PLATFORM.near && d < PLATFORM.far; }))).toBe(true);
        waiting++;
      }
      if (x.id.startsWith('T')) continue;
      // but for the last few metres, which are on board; and a big station's tracks end short of the way round them
      const [a, b] = x.way.from ? [1, x.way.length - 4] : [4, x.way.length - 1];
      for (let s = a; s < b; s += 2) {
        const { at: p, on } = along(x.way, s);
        steps++;
        if (halls.some((n) => dist(n, p) < 75) || bridges.has(on)) continue;
        if (small.some((n) => { const b = dist(n, p) < 200 && footbridgeOf(w, n); return b && Math.abs(projectToPolyline([bridgePoint(b, 0, -9), bridgePoint(b, 0, 9)], p).dist) < b.half; })) continue;
        // an island is between the tracks (tests/street/islands.test.ts)
        if (small.some((n) => { const i = dist(n, p) < 200 && islandOf(w, n); return i && projectToPolyline([n, ...i.pts], p).dist < PLATFORM.far - PLATFORM.near; })) continue;
        for (const r of w.rail.query({ minX: p.x - 3, minY: p.y - 3, maxX: p.x + 3, maxY: p.y + 3 })) if (!r.tunnel && !r.bridge && projectToPolyline(r.pts, p).dist < 3) over++;
      }
    }
    expect(waiting).toBeGreaterThan(150);
    expect(steps).toBeGreaterThan(50_000);
    expect(over).toBe(0);
  });

  it('use every platform of the big stations, and most of the others', () => {
    const w = worldOf(city), used = (n: RailNode): number[] => platformsOf(w, n.id).map((f) => all([n], 50).filter((x) => { const q = x.way.pts, p = x.way.from ? q[q.length - 1] : q[0]; return !x.id.startsWith('T') && Math.abs(projectToPolyline(f.pts, p).dist - 1.85) < 0.1; }).length);
    expect(halls.length).toBeGreaterThan(0);
    for (const n of halls) for (const k of used(n)) expect(k).toBeGreaterThan(0);
    const rest = small.slice(0, 25).flatMap(used);
    expect(rest.filter((k) => k > 0).length / rest.length).toBeGreaterThan(0.7);
  });

  it('are the same people wherever they are looked at from, go on as time does, and are few at night', () => {
    const w = worldOf(city), [n] = halls, near = ridersNear(w, n, 60, at(T)), off = ridersNear(w, { x: n.x + 40, y: n.y - 30 }, 90, at(T));
    const inside = (l: Walker[]): string[] => l.filter((x) => dist(along(x.way, progress(x, T).s).at, n) < 40).map((x) => x.id).sort();
    expect(inside(near).length).toBeGreaterThan(10);
    expect(inside(off)).toEqual(inside(near));
    const later = new Set(ridersNear(w, n, 60, at(T + 1)).map((x) => x.id));
    for (const x of near) if (x.start + lasts(x) > T + 1) expect(later.has(x.id)).toBe(true);
    expect(ridersNear(w, n, 60, at(T, 180)).length).toBeLessThan(near.length / 6);
  });

  it('are not there before the trains are', () => {
    expect(ridersNear(worldOf(bare), halls[0], 60, at(T))).toEqual([]);
  });
});
