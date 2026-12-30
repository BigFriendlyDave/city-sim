import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { dist, pointAtChainage, polylineLength, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { sceneToObject } from '../../src/map/street3d';
import { crossings } from '../../src/map/tracks3d';
import type { City } from '../../src/model/types';
import { ROAD_LIFT, buildScene } from '../../src/street/scene';
import type { Scene } from '../../src/street/types';

let city: City;
const trams: Scene[] = [], rails: Scene[] = [];
beforeAll(() => {
  city = generateCity(1211232, { size: 15000 });
  const t = city.transit!.routes.filter((r) => r.mode === 'tram');
  for (const r of t) for (let s = 300; s < polylineLength(r.track); s += 2500) trams.push(buildScene(city, { pos: pointAtChainage(r.track, s).pt }, 100));
  // and where a route turns a corner
  for (const r of t) for (let i = 1; i + 1 < r.track.length; i++) {
    const [a, v, b] = [r.track[i - 1], r.track[i], r.track[i + 1]], l = dist(a, v) * dist(v, b);
    if (trams.length < 25 && l > 100 && ((v.x - a.x) * (b.x - v.x) + (v.y - a.y) * (b.y - v.y)) / l < 0.5) trams.push(buildScene(city, { pos: v }, 60));
  }
  const bridge = city.roads.edges.find((e) => e.bridge && e.cls === 'main' && t.some((r) => projectToPolyline(r.track, e.pts[0]).dist < 0.1 && projectToPolyline(r.track, e.pts[e.pts.length - 1]).dist < 0.1))!;
  trams.push(buildScene(city, { pos: bridge.pts[0] }, 100));
  for (const n of city.rail.nodes.filter((x) => x.station && !x.station.underground).slice(0, 12)) rails.push(buildScene(city, { pos: n }, 100));
}, 300_000);

const part = (g: THREE.Object3D, name: string): THREE.Mesh | undefined => {
  let out: THREE.Mesh | undefined;
  g.traverse((o) => { if (o.userData.kind === 'line' && o.userData.part === name) out = o as THREE.Mesh; });
  return out;
};

describe('tram tracks', () => {
  it('lie on the road, over bridges too', () => {
    let onBridge = 0, n = 0;
    for (const s of trams) for (const l of s.lines) {
      if (l.kind !== 'tram') continue;
      l.pts.forEach((p, i) => {
        if (dist(p, s.centre) > 95) return;
        const on = s.roads.filter((r) => r.cls !== 'footpath' && projectToPolyline(r.pts, p).dist < r.width / 2);
        expect(on.length).toBeGreaterThan(0);
        n++;
        const decks = on.filter((r) => r.bridge && projectToPolyline(r.pts, p).dist < 0.01 && r.pts.every((q) => dist(q, p) > 1));
        if (decks.length) { onBridge++; expect(l.z[i]).toBeCloseTo(decks[0].z[0], 6); expect(l.sides!.left[i]).toBeCloseTo(l.z[i], 6); expect(l.sides!.right[i]).toBeCloseTo(l.z[i], 6); }
      });
    }
    expect(n).toBeGreaterThan(200);
    expect(onBridge).toBeGreaterThan(3);
  });

  it('take corners in a curve, inside the carriageway', () => {
    let bends = 0;
    for (const s of trams) for (const l of s.lines) if (l.kind === 'tram') for (let i = 1; i + 1 < l.pts.length; i++) {
      const [a, v, b] = [l.pts[i - 1], l.pts[i], l.pts[i + 1]], la = dist(a, v), lb = dist(v, b);
      if (la < 1e-6 || lb < 1e-6) continue;
      const cos = ((v.x - a.x) * (b.x - v.x) + (v.y - a.y) * (b.y - v.y)) / (la * lb);
      if (dist(v, s.centre) < 50) expect(cos).toBeGreaterThan(0.9);
      if (cos < 0.995) bends++;
    }
    expect(bends).toBeGreaterThan(5);
  });
});

describe('the railway', () => {
  it('stands clear of the ground, with its rails level', () => {
    for (const s of rails) {
      const g = sceneToObject(THREE, s);
      if (!s.lines.some((l) => l.kind === 'rail')) continue;
      for (const name of ['stones', 'sleepers', 'rails', 'boards']) expect(part(g, name), name).toBeDefined();
      for (const l of s.lines) if (l.kind === 'rail') {
        expect(l.sides!.left.length).toBe(l.pts.length);
        l.z.forEach((z, i) => expect(z).toBeGreaterThanOrEqual(Math.min(l.sides!.left[i], l.sides!.right[i]) - 0.6));
      }
    }
  });

  it('has its sleepers in the same places from anywhere', () => {
    const n = city.rail.nodes.find((x) => x.station && !x.station.underground)!;
    const at = (dx: number): Set<string> => {
      const p = part(sceneToObject(THREE, buildScene(city, { pos: { x: n.x + dx, y: n.y } }, 200)), 'sleepers')!.geometry.getAttribute('position');
      const out = new Set<string>();
      for (let i = 0; i < p.count; i += 12) { const q = { x: p.getX(i), y: p.getZ(i) }; if (dist(q, n) < 60) out.add(`${q.x.toFixed(1)},${q.y.toFixed(1)}`); }
      return out;
    };
    const a = at(0), b = at(37);
    expect(a.size).toBeGreaterThan(50);
    expect([...a].filter((k) => !b.has(k)).length).toBeLessThan(a.size * 0.1);
  });

  it('is boarded where a path crosses or ends on it', () => {
    const l = { kind: 'rail' as const, pts: [{ x: 0, y: 0 }, { x: 50, y: 0 }], z: [2, 3] };
    const path = (...pts: [number, number][]) => ({ pts: pts.map(([x, y]) => ({ x, y })), z: pts.map(() => 0), width: 3, pavement: 0, cls: 'footpath' as const, bridge: false, name: null, edgeZ: null, kerbZ: null });
    const c = crossings({ roads: [path([10, -20], [10, 20]), path([30, 0], [30, 20]), path([30, 0], [30, -20]), path([40, 5], [40, 20])], lines: [l] }, l);
    expect(c.map((x) => [x.at.x, x.z, x.half])).toEqual([[10, 2.2, 1.5], [30, 2.6, 1.5]]);
  });

  it('does not run across a road bridge', () => {
    let checked = 0;
    for (const e of city.roads.edges.filter((r) => r.bridge && r.cls === 'main')) {
      const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
      if (!city.rail.edges.some((r) => !r.tunnel && !r.bridge && projectToPolyline(r.pts, m).dist < 8)) continue;
      const s = buildScene(city, { pos: m }, 60), rail = part(sceneToObject(THREE, { ...s, lines: s.lines.filter((l) => l.kind === 'rail') }), 'rails');
      if (!rail) continue;
      checked++;
      const deck = s.roads.find((r) => r.pts === e.pts)!, p = rail.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) {
        if (projectToPolyline(deck.pts, { x: p.getX(i), y: p.getZ(i) }).dist < e.width / 2) expect(p.getY(i)).toBeLessThan(deck.z[0] + ROAD_LIFT);
      }
      if (checked >= 8) break;
    }
    expect(checked).toBeGreaterThan(3);
  });
});
