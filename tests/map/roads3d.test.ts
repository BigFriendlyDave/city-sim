import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { sceneToObject } from '../../src/map/street3d';
import { PAVEMENT_LIFT, ROAD_LIFT } from '../../src/street/scene';
import type { Scene, SceneRoad } from '../../src/street/types';

const HALF = 4.5, PAVE = 2.5;
function built(pts: Vec2[]): THREE.Group {
  const z = pts.map(() => 0);
  const road: SceneRoad = { pts, z, width: 2 * HALF, pavement: PAVE, cls: 'local', bridge: false, name: null, edgeZ: { left: z, right: z }, kerbZ: { left: z, right: z } };
  const scene: Scene = { centre: { x: 0, y: 0 }, radius: 100, ground: { x0: -100, y0: -100, step: 100, n: 3, z: new Float32Array(9) }, buildings: [], lines: [], water: [], markers: [], trees: [], fences: [], lamps: [], cars: [], benches: [], bins: [], roads: [road] };
  const g = sceneToObject(THREE, scene);
  g.updateMatrixWorld(true);
  return g;
}
const part = (g: THREE.Group, name: string): THREE.Mesh => g.children.find((m) => m.userData.part === name) as THREE.Mesh;
const verts = (m: THREE.Mesh): Vec2[] => { const p = m.geometry.getAttribute('position'); return Array.from({ length: p.count }, (_, i) => ({ x: p.getX(i), y: p.getZ(i) })); };
/** Which of the named parts is on top at p, or null for bare ground. */
function top(g: THREE.Group, p: Vec2): string | null {
  const hit = new THREE.Raycaster(new THREE.Vector3(p.x, 5, p.y), new THREE.Vector3(0, -1, 0)).intersectObjects(g.children.filter((m) => m.userData.kind === 'road'))[0];
  return hit ? (hit.object.userData.part as string) : null;
}
const rad = (deg: number): number => (deg * Math.PI) / 180;
/** 20 m east, then turning by `deg` (+ towards +y) for 20 m more, in steps of 5 m. */
function bent(deg: number, lengths = [20, 20]): Vec2[] {
  const out: Vec2[] = [{ x: -lengths[0], y: 0 }];
  for (let s = lengths[0] - 5; s > 0; s -= 5) out.push({ x: -s, y: 0 });
  out.push({ x: 0, y: 0 });
  for (let s = 5; s <= lengths[1]; s += 5) out.push({ x: s * Math.cos(rad(deg)), y: s * Math.sin(rad(deg)) });
  return out;
}

/** The deepest any kerb or pavement vertex lies inside the road's own carriageway. */
const intrusion = (g: THREE.Group, pts: Vec2[]): number => Math.max(...['kerb', 'pavement'].flatMap((n) => verts(part(g, n)).map((v) => HALF - projectToPolyline(pts, v).dist)));

describe('bends', () => {
  for (const deg of [10, 30, 60, 90, -30, -90, 150]) {
    it(`keeps kerbs and pavements off the carriageway at a ${deg} degree bend, and closes the outside`, () => {
      const pts = bent(deg);
      const g = built(pts);
      expect(intrusion(g, pts)).toBeLessThanOrEqual(0.05);
      // on the outside of the bend, out along the bisector of the two normals
      const side = -Math.sign(deg), a = rad(deg) / 2;
      // a mitred corner reaches further along the bisector than the offset; a bevelled one (beyond 120 degrees) less
      const reach = 1 / Math.cos(a) <= 2 ? 1 / Math.cos(a) : Math.cos(a);
      const out = (r: number): Vec2 => ({ x: -side * Math.sin(a) * r * reach, y: side * Math.cos(a) * r * reach });
      expect(top(g, out(HALF - 0.1))).toBe('carriageway');
      expect(top(g, out(HALF + 1.5))).toBe('pavement');
    });
  }

  it('copes with segments shorter than the overlap', () => {
    const c = Math.cos(rad(40)), s = Math.sin(rad(40)), c2 = Math.cos(rad(80)), s2 = Math.sin(rad(80));
    const pts = [{ x: -20, y: 0 }, { x: -0.4, y: 0 }, { x: 0, y: 0 }, { x: 0.4 * c, y: 0.4 * s }, { x: 0.4 * c + 20 * c2, y: 0.4 * s + 20 * s2 }];
    for (const line of [pts, [...pts].reverse()]) expect(intrusion(built(line), line)).toBeLessThanOrEqual(0.05);
  });

  it('show both kerb faces to the road', () => {
    for (const pts of [bent(0), bent(0).reverse(), bent(60)]) {
      const g = built(pts);
      const kerb = part(g, 'kerb');
      const a = pts[0], b = pts[1];
      const len = Math.hypot(b.x - a.x, b.y - a.y);
      const dir = new THREE.Vector3(b.x - a.x, 0, b.y - a.y).divideScalar(len);
      for (const side of [-1, 1]) {
        const toward = new THREE.Vector3(-dir.z * side, 0, dir.x * side);
        const from = new THREE.Vector3((a.x + b.x) / 2, (ROAD_LIFT + PAVEMENT_LIFT) / 2, (a.y + b.y) / 2);
        const hit = new THREE.Raycaster(from, toward).intersectObject(kerb)[0];
        expect(hit, `side ${side}`).toBeDefined();
        expect(hit.distance).toBeCloseTo(HALF, 3);
      }
    }
  });

  // a triangle tens of metres long with a corner at the viewer's feet is drawn wrongly by a software renderer
  it('cuts a long bridge deck into short pieces', () => {
    const z = [0, 0];
    const deck: SceneRoad = { pts: [{ x: 0, y: 0 }, { x: 48, y: 0 }], z, width: 14, pavement: 2.5, cls: 'main', bridge: true, name: null, edgeZ: null, kerbZ: null };
    const g = sceneToObject(THREE, { centre: { x: 0, y: 0 }, radius: 100, ground: { x0: -100, y0: -100, step: 100, n: 3, z: new Float32Array(9) }, buildings: [], lines: [], water: [], markers: [], trees: [], fences: [], lamps: [], cars: [], benches: [], bins: [], roads: [deck] });
    for (const name of ['bridge', 'kerb', 'pavement']) {
      const m = part(g, name), p = m.geometry.getAttribute('position'), idx = m.geometry.getIndex()!;
      for (let t = 0; t < idx.count; t += 3) {
        const xs = [0, 1, 2].map((k) => p.getX(idx.getX(t + k)));
        expect(Math.max(...xs) - Math.min(...xs), name).toBeLessThanOrEqual(5.001);
      }
    }
  });
});
