// The tram wires: poles on the pavement, a wire or an arm across the street from them, and a wire over each track. The railway's:
// masts beside it, or hangers from a big station's arch, and a cable over each track that the wire hangs from.
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { furtherOut, offsetRoad } from '../street/offset';
import { WALL } from '../street/hall';
import { RAIL_TRACK, TRAM_TRACK } from '../street/scene';
import type { Scene, SceneLine } from '../street/types';
import { RIB, RISE, SPRING } from './hall3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Kit } from './textures';
import { decked, joins, laid, undrawn } from './tracks3d';

/** The wire over a track, what holds it, and a pole's top, above the road (m). */
export const WIRE = 5.6;
const HOLDER = 5.95, POLE = 7, FIXED = 6.6;

/** The railway's wire over the line's own height; the cable over it where it is held, and at its lowest between; a mast's top (m). */
export const TRAIN_WIRE = 4.8;
const CABLE = 6.1, SAG = 5.15, MAST = 6.7;
/** From one dropper, which holds the wire to the cable, to the next (m). */
const DROPPER = 7.5;
/** Under a road bridge the wire is this far below the road, and comes down to that by no more than this for each metre (m). */
const BELOW = 0.9, FALL = 1 / 40, STEEP = 1 / 12;
/** It never comes lower than this: a train's roof is just under it (m). */
const LEAST = 4.35;

/** The heights of a railway line's wire and the cable over it, over the line's own, per point. */
export function railWires(scene: Pick<Scene, 'roads'>, l: SceneLine): { wire: number[]; cable: number[] } {
  const at: number[] = [];
  l.pts.forEach((p, i) => at.push(i ? at[i - 1] + Math.hypot(p.x - l.pts[i - 1].x, p.y - l.pts[i - 1].y) : l.from ?? 0));
  const held = l.held ?? [], first = held[0], last = held[held.length - 1];
  const cable = at.map((s) => {
    if (!held.length) return SAG;
    // beyond the last mast it is at its lowest half a span on, where the next edge's begins
    let t: number;
    if (s <= first || s >= last) t = Math.max(0, 1 - Math.abs(s - (s <= first ? first : last)) / 22.5);
    else { const k = held.findIndex((h) => h > s); t = Math.abs((2 * (s - held[k - 1])) / (held[k] - held[k - 1]) - 1); }
    return SAG + (CABLE - SAG) * t * t;
  });
  const wire = at.map(() => TRAIN_WIRE);
  let low = false;
  for (const r of scene.roads) if (r.bridge) l.pts.forEach((p, i) => {
    if (projectToPolyline(r.pts, p).dist > r.width / 2 + r.pavement + 3) return;
    const deck = r.z[r.pts.reduce((best, q, k) => (Math.hypot(q.x - p.x, q.y - p.y) < Math.hypot(r.pts[best].x - p.x, r.pts[best].y - p.y) ? k : best), 0)] - l.z[i];
    if (deck < 3 || deck > CABLE + 1.2) return;
    wire[i] = Math.min(wire[i], Math.max(LEAST, deck - BELOW));
    cable[i] = Math.min(cable[i], wire[i] + 0.06);
    low = true;
  });
  if (low) for (const [z, slope] of [[wire, FALL], [cable, STEEP]] as const) {
    for (let i = 1; i < z.length; i++) z[i] = Math.min(z[i], z[i - 1] + (at[i] - at[i - 1]) * slope);
    for (let i = z.length - 2; i >= 0; i--) z[i] = Math.min(z[i], z[i + 1] + (at[i + 1] - at[i]) * slope);
  }
  return { wire, cable: cable.map((z, i) => Math.max(z, wire[i] + 0.04)) };
}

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
  /** Bars from one point to another, and how thick. */
  const bars: [Vec2, number, Vec2, number, number][] = [], masts = scene.masts ?? [];
  for (const whole of scene.lines) {
    if (whole.kind !== 'rail') continue;
    const l = laid(whole);
    if (l.pts.length < 2) continue;
    const cut = decked(scene, l), { wire, cable } = railWires(scene, l);
    // over the way from one track to the other too, as high as the line's own
    for (const j of joins(l)) {
      let k = 0, s0 = l.from ?? 0;
      const up = (h: number[], s: number): number => {
        for (; k + 2 < l.pts.length; k++) { const len = Math.hypot(l.pts[k + 1].x - l.pts[k].x, l.pts[k + 1].y - l.pts[k].y); if (s <= s0 + len) break; s0 += len; }
        const len = Math.hypot(l.pts[k + 1].x - l.pts[k].x, l.pts[k + 1].y - l.pts[k].y) || 1;
        return h[k] + (h[k + 1] - h[k]) * Math.max(0, Math.min(1, (s - s0) / len));
      };
      const at = j.s.map((s) => [up(wire, s), up(cable, s)]);
      for (let i = 1; i < j.pts.length; i++) if (!cut?.(j.pts[i - 1]) && !cut?.(j.pts[i])) for (const h of [0, 1]) line(j.pts[i - 1], j.z[i - 1] + at[i - 1][h], j.pts[i], j.z[i] + at[i][h]);
    }
    for (const side of [RAIL_TRACK, -RAIL_TRACK]) {
      const beside = offsetRoad(l.pts, side), { into, out: from } = l.wide ? furtherOut(l.pts, beside, l.wide, Math.sign(side)) : beside;
      let s0 = l.from ?? 0;
      for (let i = 1; i < l.pts.length; i++) {
        const a = from[i - 1], b = into[i], len = Math.hypot(l.pts[i].x - l.pts[i - 1].x, l.pts[i].y - l.pts[i - 1].y), start = s0;
        s0 += len;
        if (cut?.(l.pts[i - 1]) || cut?.(l.pts[i])) continue;
        const z = (h: number[], t: number): number => l.z[i - 1] + h[i - 1] + (l.z[i] + h[i] - l.z[i - 1] - h[i - 1]) * t;
        line(a, z(wire, 0), b, z(wire, 1));
        line(a, z(cable, 0), b, z(cable, 1));
        const on = (t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
        for (let k = Math.ceil(start / DROPPER); k * DROPPER < s0; k++) { const t = (k * DROPPER - start) / len; line(on(t), z(wire, t), on(t), z(cable, t)); }
        for (const s of l.hung ?? []) if (s >= start && s < s0) {
          const t = (s - start) / len, p = on(t), h = scene.halls?.find((q) => Math.hypot(q.at.x - p.x, q.at.y - p.y) < 80);
          if (!h || !inside(p)) continue;
          // up to the arch
          const y = ((p.y - h.at.y) * h.along.x - (p.x - h.at.x) * h.along.y) / (h.half + WALL);
          bars.push([p, z(cable, t) - 0.1, p, h.top + SPRING + 0.3 + Math.sqrt(Math.max(0, 1 - y * y)) * RISE - RIB, 0.06]);
        }
      }
    }
  }
  for (const m of masts) {
    if (!inside(m.at)) continue;
    bars.push([m.at, m.z - 0.5, m.at, m.line + MAST, 0.2]);
    const far = m.over[m.over.length - 1];
    bars.push([m.at, m.line + CABLE + 0.35, far, m.line + CABLE, 0.07]);
    bars.push([m.at, m.line + SAG, m.over[0], m.line + CABLE, 0.07]);
    // the arm that keeps the wire over the track
    bars.push([m.at, m.line + SAG, far, m.line + TRAIN_WIRE + 0.12, 0.05]);
  }
  if (bars.length) {
    const shape = new THREE.BoxGeometry(1, 1, 1), m = new THREE.InstancedMesh(shape, kit.plain('#737b7e'), bars.length);
    const to = new THREE.Matrix4(), way = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), turn = new THREE.Quaternion();
    bars.forEach(([a, za, b, zb, thick], i) => {
      way.set(b.x - a.x, zb - za, b.y - a.y);
      const long = way.length();
      turn.setFromUnitVectors(up, way.normalize());
      m.setMatrixAt(i, to.compose(new THREE.Vector3((a.x + b.x) / 2, (za + zb) / 2, (a.y + b.y) / 2), turn, new THREE.Vector3(thick, long, thick)));
    });
    m.userData = { kind: 'rail_mast', masts: masts.length };
    out.push(m);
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
