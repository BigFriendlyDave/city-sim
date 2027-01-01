import { describe, expect, it } from 'vitest';
import { dist, pointAtChainage, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City, RailEdge } from '../../src/model/types';
import { cutAt, dipAt, sunkBy } from '../../src/street/cuttings';
import { deckAt } from '../../src/street/deck';
import { uncut } from '../../src/street/ground';
import { platformsOf } from '../../src/street/platforms';
import { buildScene, worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';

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
});
