import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { sceneToObject } from '../../src/map/street3d';
import { TRAIN_WIRE, railWires } from '../../src/map/wires3d';
import type { City } from '../../src/model/types';
import { dipsOf, surfaceAt } from '../../src/street/cuttings';
import { ROOF, inHall } from '../../src/street/hall';
import { heldOf } from '../../src/street/masts';
import { buildScene, worldOf } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';

let city: City;
beforeAll(() => {
  const made = generateCity(1211232, { size: 15000 }), laid = relay(made);
  city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
}, 120_000);

describe('the wires over the railway', () => {
  it('are held by masts beside every open line, clear of the trains, streets, buildings and water', () => {
    const w = worldOf(city);
    let masts = 0, pairs = 0, longest = 0, metres = 0;
    for (const e of city.rail.edges) {
      const h = heldOf(w, e);
      if (e.tunnel) { expect(h.masts).toHaveLength(0); continue; }
      metres += polylineLength(e.pts);
      for (let i = 1; i < h.at.length; i++) longest = Math.max(longest, h.at[i] - h.at[i - 1]);
      for (const m of h.masts) {
        masts++;
        if (!m.both) pairs++;
        expect(projectToPolyline(e.pts, m.at).dist).toBeGreaterThan(3.6);
        for (const o of w.rail.query({ minX: m.at.x - 5, minY: m.at.y - 5, maxX: m.at.x + 5, maxY: m.at.y + 5 })) if (!o.tunnel) expect(projectToPolyline(o.pts, m.at).dist).toBeGreaterThan(3.5);
        for (const r of w.roads.query({ minX: m.at.x - 20, minY: m.at.y - 20, maxX: m.at.x + 20, maxY: m.at.y + 20 })) expect(projectToPolyline(r.pts, m.at).dist).toBeGreaterThan(w.reach(r));
        for (const q of w.plots.query({ minX: m.at.x - 1, minY: m.at.y - 1, maxX: m.at.x + 1, maxY: m.at.y + 1 })) if (q.type !== 'gap_site') expect(pointInPolygon(m.at, q.footprint)).toBe(false);
        for (const n of city.rail.nodes) if (n.hall) expect(inHall(n, m.at, 0)).toBe(false);
      }
    }
    console.log(`${masts} masts, ${pairs} in pairs, ${Math.round(metres / 1000)} km, the longest span ${longest.toFixed(0)} m`);
    expect(pairs / masts).toBeGreaterThan(0.8);
    expect(masts).toBeGreaterThan(metres / 45);
  }, 60_000);

  it('hang over each track above the trains, and stand the same from anywhere', () => {
    const e = [...city.rail.edges].filter((x) => !x.tunnel && !x.bridge && heldOf(worldOf(city), x).masts.length > 8)[0], m = heldOf(worldOf(city), e).masts[4];
    const a = buildScene(city, { pos: m.at }, 120), b = buildScene(city, { pos: { x: m.at.x + 40, y: m.at.y - 25 } }, 120);
    const near = (s: typeof a) => s.masts!.filter((x) => dist(x.at, m.at) < 50).map((x) => x.at);
    expect(near(a).length).toBeGreaterThan(1);
    expect(near(b)).toEqual(near(a));
    for (const x of a.masts!) {
      for (const p of x.over) expect(Math.min(...a.lines.filter((l) => l.kind === 'rail').map((l) => Math.abs(projectToPolyline(l.pts, p).dist - 1.7)))).toBeLessThan(0.1);
      expect(Math.abs(x.z - x.line)).toBeLessThan(6);
    }
    const g = sceneToObject(THREE, { ...a, buildings: [] });
    expect(g.children.find((o) => o.userData.kind === 'rail_mast')!.userData.masts).toBe(a.masts!.length);
    const wire = (g.children.find((o) => o.userData.kind === 'wire') as THREE.LineSegments).geometry.getAttribute('position');
    for (let i = 0; i < wire.count; i++) expect(Number.isFinite(wire.getY(i))).toBe(true);
    for (const l of a.lines) if (l.kind === 'rail') {
      const { wire: low, cable } = railWires(a, l);
      low.forEach((z, i) => { expect(z).toBeGreaterThan(4.3); expect(z).toBeLessThanOrEqual(TRAIN_WIRE); expect(cable[i]).toBeGreaterThan(z); });
    }
  });

  it('come down to go under a road bridge', () => {
    let seen = 0;
    for (const [id, dips] of dipsOf(city)) for (const d of dips) {
      const e = city.rail.edges.find((x) => x.id === id)!, { pt } = pointAtChainage(e.pts, (d.from + d.to) / 2), s = buildScene(city, { pos: pt }, 120), l = s.lines.find((x) => x.route === `${id}`)!;
      const { wire } = railWires(s, l), i = l.pts.reduce((best, p, k) => (dist(p, pt) < dist(l.pts[best], pt) ? k : best), 0);
      const road = Math.min(...s.roads.filter((r) => r.bridge && projectToPolyline(r.pts, pt).dist < r.width / 2 + 1).map((r) => r.z[r.pts.reduce((best, p, k) => (dist(p, pt) < dist(r.pts[best], pt) ? k : best), 0)]));
      if (road === Infinity) continue;
      seen++;
      expect(l.z[i] + wire[i]).toBeLessThan(road - 0.7);
      for (let k = 1; k < wire.length; k++) expect(Math.abs(wire[k] - wire[k - 1])).toBeLessThan(0.2);
      for (const m of s.masts!) expect(m.z).toBeLessThan(surfaceAt(city, m.at) + 1.5);
      if (seen > 7) return;
    }
    expect(seen).toBeGreaterThan(2);
  }, 60_000);

  it('hang from the arch in a big station', () => {
    const n = city.rail.nodes.find((x) => x.hall)!, s = buildScene(city, { pos: { x: n.x, y: n.y } }, 120);
    for (const { edge } of n.hall!.lanes) {
      const l = s.lines.find((x) => x.route === `${edge}`)!;
      expect(l.hung).toHaveLength(4);
      for (const c of l.hung!) expect(dist(pointAtChainage(city.rail.edges.find((e) => e.id === edge)!.pts, c).pt, n)).toBeLessThan(ROOF);
    }
  });
});
