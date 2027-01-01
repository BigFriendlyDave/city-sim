import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { accessesOf } from '../../src/street/access';
import { stationWays } from '../../src/street/bridgeways';
import { sunkBy } from '../../src/street/cuttings';
import { bridgePoint, flightAt, footbridgeOf, underBridge } from '../../src/street/footbridges';
import type { World } from '../../src/street/greenery';
import { uncut } from '../../src/street/ground';
import { heldOf } from '../../src/street/masts';
import { onPlatform, platformsOf } from '../../src/street/platforms';
import { ridersNear } from '../../src/street/riders';
import { buildScene, worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import type { SceneFootbridge, ScenePlatform } from '../../src/street/types';
import { placeLabel, stepsFrom, viewpointAt } from '../../src/street/walk';
import { cacheOf } from '../../src/street/walkers';

describe('footbridges', () => {
  let city: City, w: World, all: { n: RailNode; b: SceneFootbridge }[];
  beforeAll(() => {
    const made = generateCity(433, { size: 15000 }), laid = relay(made);
    city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
    w = worldOf(city);
    all = city.rail.nodes.flatMap((n) => { const b = footbridgeOf(w, n); return b ? [{ n, b }] : []; });
  }, 60_000);

  it('join the two platforms of most ordinary stations, and of no other', () => {
    const two = city.rail.nodes.filter((n) => n.station && !n.station.underground && !n.hall && !(sunkBy(city, n.id) > 0) && platformsOf(w, n.id).length === 2);
    expect(all.length).toBeGreaterThan(two.length * 0.8);
    for (const { n } of all) expect(two).toContain(n);
  });

  it('go over the wires, and have a stair down on each side to where its platform is', () => {
    for (const { n, b } of all) {
      const line = city.rail.edges.filter((e) => e.a === n.id || e.b === n.id).map((e) => projectToPolyline(e.pts, b.at)).sort((p, q) => p.dist - q.dist)[0];
      expect(line.dist).toBeLessThan(0.01);
      expect(b.deck - uncut(city, b.at)).toBeGreaterThan(6.7);
      expect(b.flights.map((t) => t.side).sort()).toEqual([-1, 1]);
      for (const t of b.flights) {
        expect(t.foot + flightAt(t, 0)).toBeCloseTo(b.deck, 6);
        expect(flightAt(t, t.run)).toBeCloseTo(0, 6);
        expect(t.rise).toBeGreaterThan(0.14); expect(t.rise).toBeLessThan(0.173);
        for (let x = 0.1; x <= t.run; x += 0.1) expect(flightAt(t, x - 0.1) - flightAt(t, x)).toBeLessThan(0.07);
        const mine = (f: ScenePlatform): boolean => { const a = f.pts[0], z = f.pts[f.pts.length - 1]; return Math.sign((z.x - a.x) * b.along.x + (z.y - a.y) * b.along.y) * f.side === t.side; }, to = platformsOf(w, n.id).find(mine)!;
        expect(to).toBeDefined();
        if (t.ground) {
          // down on the ground, not far from the slope of its platform
          const end = bridgePoint(b, t.dir * (b.half + t.till), t.side * 5);
          expect(Math.abs(t.foot - uncut(city, end))).toBeLessThan(0.8);
          expect(Math.min(dist(end, to.pts[0]), dist(end, to.pts[to.pts.length - 1]))).toBeLessThan(33);
          continue;
        }
        // on to the platform on that side, and level with it
        const x = t.dir * (b.half + t.till - t.turn / 2), by = bridgePoint(b, x, t.side * (t.y0 - 0.8));
        expect(onPlatform(to, by, 0)).toBe(true);
        expect(Math.min(...to.z.map((z) => Math.abs(z + 1.05 - t.foot)))).toBeLessThan(0.15);
      }
    }
  });

  it('stand on nothing that is there: no building, street, path, mast, tree or canopy', () => {
    let seen = 0;
    for (const { n, b } of all) {
      const at = b.flights.flatMap((t) => { const out = []; for (let x = -b.half; x <= b.half + t.till; x += 0.7) for (const y of [t.y0, (t.y0 + t.y1) / 2, t.y1]) out.push(bridgePoint(b, t.dir * x, t.side * y)); return out; });
      for (const p of at) {
        const box = { minX: p.x - 12, minY: p.y - 12, maxX: p.x + 12, maxY: p.y + 12 };
        for (const q of w.plots.query(box)) if (q.type !== 'gap_site') expect(pointInPolygon(p, q.footprint)).toBe(false);
        for (const r of w.roads.query(box)) expect(projectToPolyline(r.pts, p).dist).toBeGreaterThan(r.width / 2);
      }
      for (const e of city.rail.edges) if (e.a === n.id || e.b === n.id) for (const m of heldOf(w, e).masts) expect(underBridge(b, m.at, 0.2)).toBe(false);
      expect(dist(b.at, n)).toBeGreaterThan(5.5);
      if (seen++ < 6) { const s = buildScene(city, { pos: b.at }, 50); for (const o of [...s.trees, ...s.lamps, ...s.benches, ...s.bins]) expect(underBridge(b, o.at, 0.2)).toBe(false); }
    }
  });

  it('bring people from the street to both platforms of nearly every station, with a bridge where only one can be come to', () => {
    const { accessOf } = accessesOf(w, cacheOf(w)), to = all.map(({ n }) => accessOf(n));
    expect(to.filter((l) => l.every((x) => x.length)).length).toBeGreaterThanOrEqual(all.length - 3);
    expect(to.filter((l) => l.some((x) => x.some((a) => a.over !== undefined))).length).toBeGreaterThan(8);
  });

  it('have people going over them, on their floor and steps, on the left', () => {
    let over = 0, up = 0;
    for (const { n, b } of all) {
      if (!accessesOf(w, cacheOf(w)).accessOf(n).some((x) => x.some((a) => a.over !== undefined))) continue;
      const people = new Map([5000, 5300, 5600].flatMap((t) => ridersNear(w, n, 100, { t, minute: 1038, runs: false })).map((q) => [q.id, q]));
      for (const { way } of people.values()) {
        const local = way.pts.map((q) => { const x = q.x - b.at.x, y = q.y - b.at.y; return { x: x * b.along.x + y * b.along.y, y: y * b.along.x - x * b.along.y }; });
        const level = way.level ?? [], on = level.flatMap((z, i) => (z !== null && Math.abs(z - b.deck) < 1e-6 ? [i] : []));
        if (!on.length) continue;
        over++;
        expect(on.length).toBe(4);
        const [, i, j] = on;
        // straight across, to the left of the middle
        expect(local[i].x).toBeCloseTo(local[j].x, 6);
        expect(local[i].x * Math.sign(local[j].y - local[i].y)).toBeGreaterThan(0.3);
        expect(Math.abs(local[i].x)).toBeLessThan(b.half - 0.3);
        local.forEach((q, k) => {
          const t = b.flights.find((f) => f.side === Math.sign(q.y))!, x = q.x * t.dir - b.half, y = q.y * t.side;
          if (level[k] === null || y < t.y0 || y > t.y1 || x < 0 || x > t.run) return;
          up++;
          expect(level[k]!).toBeCloseTo(t.foot + flightAt(t, x), 1);
          expect(y).toBeGreaterThan(t.y0 + 0.3); expect(y).toBeLessThan(t.y1 - 0.3);
        });
      }
    }
    expect(over).toBeGreaterThan(20); expect(up).toBeGreaterThan(100);
  }, 60_000);

  it('can be walked over by the viewer, from the street and back', () => {
    for (const { n, b } of all.filter(({ n: q }) => stationWays(city, q).length).slice(0, 6)) {
      const from = viewpointAt(city, n)!, seen = new Map([[`${from.edgeId}:${from.s.toFixed(1)}`, from]]), todo = [from];
      for (let v = todo.shift(); v && seen.size < 900; v = todo.shift()) for (const { to } of stepsFrom(city, v)) {
        const key = `${to.edgeId}:${to.s.toFixed(1)}`;
        if (seen.has(key) || dist(to.pos, n) > 180) continue;
        seen.set(key, to); todo.push(to);
      }
      const at = [...seen.values()];
      for (const e of stationWays(city, n)) expect(at.some((v) => v.edgeId === e.id)).toBe(true);
      expect(Math.max(...at.filter((v) => underBridge(b, v.pos, 0)).map((v) => v.z))).toBeGreaterThan(b.deck + 0.5);
      const top = at.find((v) => v.z > b.deck)!;
      expect(top ? placeLabel(city, top).street : n.station!.name).toBe(n.station!.name);
    }
  });

  it('are the same ways whatever the viewer has seen before', () => {
    const fresh = { ...city }, { n } = all[all.length - 1];
    expect(stepsFrom(fresh, viewpointAt(fresh, n)!)).toEqual(stepsFrom(city, viewpointAt(city, n)!));
    expect(viewpointAt(fresh, all[0].b.at)).toEqual(viewpointAt(city, all[0].b.at));
  });
});
