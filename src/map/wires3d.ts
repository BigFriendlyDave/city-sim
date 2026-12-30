// The tram wires: poles on the pavement, a wire or an arm across the street from them, and a wire over each track.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import { offsetRoad } from '../street/offset';
import { TRAM_TRACK } from '../street/scene';
import type { Scene } from '../street/types';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Kit } from './textures';
import { undrawn } from './tracks3d';

/** The wire over a track, what holds it, and a pole's top, above the road (m). */
export const WIRE = 5.6;
const HOLDER = 5.95, POLE = 7, FIXED = 6.6;

export function wireMeshes(THREE: Three, kit: Kit, scene: Scene, sq: Square): ThreeNs.Object3D[] {
  const at: number[] = [], out: ThreeNs.Object3D[] = [];
  const inside = (p: Vec2): boolean => p.x >= sq.x0 && p.x <= sq.x1 && p.y >= sq.y0 && p.y <= sq.y1;
  const line = (a: Vec2, za: number, b: Vec2, zb: number): void => { if (inside(a) && inside(b)) at.push(a.x, za, a.y, b.x, zb, b.y); };
  const drawn = new Set<string>();
  for (const l of scene.lines) if (l.kind === 'tram') for (const run of undrawn(l, l.sides ?? { left: l.z, right: l.z }, drawn)) for (const s of [1, -1]) {
    const { into, out: from } = offsetRoad(run.pts, s * TRAM_TRACK);
    for (let i = 1; i < run.pts.length; i++) line(from[i - 1], run.z[i - 1] + WIRE, into[i], run.z[i] + WIRE);
  }
  const spans = scene.spans ?? [], poles = spans.flatMap((s) => s.poles);
  for (const s of spans) {
    const track = (k: number): Vec2 => ({ x: s.mid.x + s.left.x * k * TRAM_TRACK, y: s.mid.y + s.left.y * k * TRAM_TRACK });
    const side = (p: { at: Vec2 }): number => ((p.at.x - s.mid.x) * s.left.x + (p.at.y - s.mid.y) * s.left.y > 0 ? 1 : -1);
    for (const p of s.poles) line(p.at, p.z + FIXED, track(side(p)), s.z + HOLDER);
    // from track to track, and with a pole on one side only its arm goes on to the further one
    line(track(1), s.z + HOLDER, track(-1), s.z + HOLDER);
    for (const k of [1, -1]) line(track(k), s.z + HOLDER, track(k), s.z + WIRE);
  }
  if (at.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(at, 3));
    const m = new THREE.LineSegments(g, kit.wire());
    m.userData = { kind: 'wire' };
    out.push(m);
  }
  if (poles.length) {
    const shape = new THREE.CylinderGeometry(0.07, 0.11, POLE + 0.3, 8, 1);
    shape.translate(0, (POLE - 0.3) / 2, 0);
    const m = new THREE.InstancedMesh(shape, kit.plain('#4a5157'), poles.length), to = new THREE.Matrix4();
    poles.forEach((p, i) => m.setMatrixAt(i, to.makeTranslation(p.at.x, p.z, p.at.y)));
    m.userData = { kind: 'tram_pole' };
    out.push(m);
  }
  return out;
}
