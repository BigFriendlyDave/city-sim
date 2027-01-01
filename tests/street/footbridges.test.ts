import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailNode } from '../../src/model/types';
import { sunkBy } from '../../src/street/cuttings';
import { bridgePoint, flightAt, footbridgeOf, underBridge } from '../../src/street/footbridges';
import type { World } from '../../src/street/greenery';
import { uncut } from '../../src/street/ground';
import { heldOf } from '../../src/street/masts';
import { onPlatform, platformsOf } from '../../src/street/platforms';
import { buildScene, worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';
import type { SceneFootbridge, ScenePlatform } from '../../src/street/types';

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
});
