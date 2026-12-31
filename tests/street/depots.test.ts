import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { depotMeshes } from '../../src/map/depot3d';
import { makeKit } from '../../src/map/textures';
import { makeTrams } from '../../src/map/trams3d';
import type { City, Depot } from '../../src/model/types';
import { carsOn } from '../../src/street/cars';
import { surfaceAt } from '../../src/street/cuttings';
import { FENCE, YARD, berthsOf, depotPoint, depotsOf, inDepot } from '../../src/street/depots';
import { uncut } from '../../src/street/ground';
import { RAIL_TRACK, buildScene } from '../../src/street/scene';
import { relay, relayTransit } from '../../src/street/termini';

// a level one, and a city with a small one on a slope
describe.each([[1211232, 1], [433, 3]])('the depots of city %i', (seed, count) => {
  let made: City, city: City, depots: Depot[];
  const edgeOf = (d: Depot) => city.rail.edges.find((e) => e.id === d.edge)!;
  beforeAll(() => {
    made = generateCity(seed, { size: 15000 });
    const laid = relay(made);
    city = { ...made, rail: laid.rail, roads: laid.roads, generated: { edges: made.rail.edges }, transit: relayTransit(made.transit!, laid.swaps) };
    depots = depotsOf(city);
  }, 120_000);

  it('are there, each with a name of its own, beside a line of its station', () => {
    expect(depots).toHaveLength(count);
    expect(new Set(depots.map((d) => d.name)).size).toBe(count);
    expect(made.rail.nodes.some((n) => n.hall)).toBe(false);
    for (const n of city.rail.nodes) expect(n.hall?.depots?.length ?? 1).toBeGreaterThan(0);
  });

  it('have tracks that leave the railway smoothly, and stand clear of each other', () => {
    for (const d of depots) {
      const e = edgeOf(d), side = { x: -d.along.y * d.side, y: d.along.x * d.side };
      for (const [k, t] of d.tracks.entries()) {
        expect(projectToPolyline(e.pts, t.pts[0]).dist).toBeCloseTo(RAIL_TRACK, 1);
        const { dir } = pointAtChainage(e.pts, projectToPolyline(e.pts, t.pts[0]).s), l = dist(t.pts[0], t.pts[1]);
        expect(Math.abs((t.pts[1].x - t.pts[0].x) * dir.x + (t.pts[1].y - t.pts[0].y) * dir.y) / l).toBeGreaterThan(0.99);
        for (let i = 1; i < t.pts.length; i++) expect(Math.abs(t.z[i] - t.z[i - 1])).toBeLessThan(0.05 * dist(t.pts[i], t.pts[i - 1]) + 0.021);
        const end = t.pts[t.pts.length - 1];
        expect((end.x - d.at.x) * side.x + (end.y - d.at.y) * side.y).toBeCloseTo(t.y, 6);
        if (k) expect(t.y - d.tracks[k - 1].y).toBeGreaterThan(4);
      }
      for (const { track, x } of berthsOf(d)) expect(x + 25.5).toBeLessThan(YARD.end);
      expect(Math.abs(d.rise)).toBeLessThanOrEqual(0.02);
      const [a, b] = d.cross;
      expect(b - a).toBeCloseTo(30, 6);
      expect(a).toBeGreaterThan(0);
      expect(b).toBeLessThan(polylineLength(e.pts));
    }
  });

  it('stand on open ground, and change nothing else', () => {
    for (const d of depots) {
      const near = (p: Vec2): boolean => dist(p, d.at) < 320;
      for (const p of made.plots) if (p.type !== 'gap_site' && p.footprint.some(near)) for (const q of p.footprint) { expect(inDepot(d, q, 3)).toBe(false); expect(uncut(city, q)).toBe(uncut(made, q)); }
      for (let x: number = YARD.from; x <= YARD.to; x += 7) for (const y of [FENCE, 15, d.wide]) {
        const p = depotPoint(d, x, y);
        for (const q of made.plots) if (q.type !== 'gap_site' && near(q.footprint[0])) expect(pointInPolygon(p, q.footprint)).toBe(false);
        for (const w of made.water) expect(pointInPolygon(p, w.polygon)).toBe(false);
      }
      for (const e of made.roads.edges) if (e.pts.some(near)) for (let s = 0; s <= polylineLength(e.pts); s += 4) {
        const { pt } = pointAtChainage(e.pts, s);
        expect(inDepot(d, pt, e.width / 2)).toBe(false);
        expect(uncut(city, pt)).toBe(uncut(made, pt));
      }
      for (const s of made.streets) if (s.line.some(near)) expect(carsOn(city, s)).toEqual(carsOn(made, s));
    }
  }, 30_000);

  it('have the ground made to fit under them', () => {
    for (const d of depots) {
      for (let x: number = YARD.from; x <= YARD.to; x += 5) for (const y of [FENCE + 0.2, 15, d.wide - 0.2]) expect(surfaceAt(city, depotPoint(d, x, y))).toBeCloseTo(d.base + d.rise * x, 1);
      for (const t of d.tracks) t.pts.forEach((p, i) => { expect(surfaceAt(city, p)).toBeLessThan(t.z[i] + 0.12); expect(surfaceAt(city, p)).toBeGreaterThan(t.z[i] - 1); });
    }
  });

  it('are in the street view, with no tree or mast in the way, and their trains stand in them', () => {
    for (const d of depots) {
      const mid = depotPoint(d, 100, 12), s = buildScene(city, { pos: mid }, 250);
      expect(s.depots).toContain(d);
      expect(s.lines.find((l) => l.route === `${d.edge}`)!.cross).toContainEqual(d.cross);
      for (const t of s.trees) expect(inDepot(d, t.at, 3.9)).toBe(false);
      for (const m of s.masts!) expect(inDepot(d, m.at, 0.5)).toBe(false);
      const kit = makeKit(THREE), parts = depotMeshes(THREE, kit, kit.hold(), s, { x0: mid.x - 250, x1: mid.x + 250, y0: mid.y - 250, y1: mid.y + 250 });
      for (const part of ['gravel', 'rails', 'wall', 'roof', 'fence', 'name', 'buffers']) expect(parts.some((m) => m.userData.part === part), part).toBe(true);
      const view = makeTrams(THREE, kit, city), count3 = (): THREE.Object3D[] => { const out: THREE.Object3D[] = []; view.all.traverseVisible((o) => { if (o.userData.kind === 'parked_train') out.push(o); }); return out; };
      view.street(s);
      view.place(0, { ...mid, z: d.base + 2 });
      expect(count3()).toHaveLength(berthsOf(d).length * 3);
      for (const o of count3()) { const p = o.getWorldPosition(new THREE.Vector3()); expect(Math.abs(p.y - 0.34 - surfaceAt(city, { x: p.x, y: p.z }))).toBeLessThan(0.15); }
      // not beyond the ground that is drawn
      view.place(0, { x: mid.x + 600, y: mid.y, z: d.base + 2 });
      expect(count3()).toHaveLength(0);
      view.dispose();
    }
  }, 30_000);
});
