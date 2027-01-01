// The raised stations' decks and viaducts: brick walls with a band of stone under the deck, the deck, and brick parapets.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import { DECK } from '../street/hall';
import type { Scene } from '../street/types';
import { Builder } from './roads3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Kit } from './textures';

/** The parapet: its height over the rails' bed, how thick it is, and the coping on it (m). */
const HIGH = 1.15, THICK = 0.3, COPING = 0.12, OVER = 0.06;

export function deckMeshes(THREE: Three, kit: Kit, scene: Scene, sq: Square): ThreeNs.Mesh[] {
  const brick = new Builder(), stone = new Builder(), slab = new Builder();
  const within = (...pts: Vec2[]): boolean => pts.every((p) => p.x > sq.x0 && p.x < sq.x1 && p.y > sq.y0 && p.y < sq.y1);
  type V = [Vec2, number, number, number];
  const face = (b: Builder, ...q: [V, V, V, V]): void => { const [i, j, k, l] = q.map(([p, z, u, v]) => b.vert(p.x, p.y, z, u, v)); b.quad(0, i, j, k, l); };
  for (const d of scene.decks ?? []) {
    for (const w of d.walls) {
      let s = 0;
      for (let i = 1; i < w.pts.length; i++) {
        const a = w.pts[i - 1], b = w.pts[i], l = Math.hypot(b.x - a.x, b.y - a.y);
        if (within(a, b)) face(brick, [a, w.foot[i - 1], s, w.foot[i - 1]], [b, w.foot[i], s + l, w.foot[i]], [b, w.top[i], s + l, w.top[i]], [a, w.top[i - 1], s, w.top[i - 1]]);
        s += l;
      }
    }
    for (const { left, right, z } of d.slabs) for (let i = 1; i < z.length; i++) {
      const [a, b, c, e] = [left[i - 1], left[i], right[i], right[i - 1]];
      if (!within(a, b, c, e)) continue;
      for (const o of [-0.02, -DECK]) face(slab, [a, z[i - 1] + o, a.x, a.y], [b, z[i] + o, b.x, b.y], [c, z[i] + o, c.x, c.y], [e, z[i - 1] + o, e.x, e.y]);
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      for (const [p, q] of [[a, b], [e, c]]) face(stone, [p, z[i - 1] - DECK, 0, 0], [q, z[i] - DECK, l, 0], [q, z[i], l, DECK], [p, z[i - 1], 0, DECK]);
      for (const [p, q, k] of [[a, e, i - 1], [b, c, i]] as const) if (k === 0 || k === z.length - 1) face(stone, [p, z[k] - DECK, 0, 0], [q, z[k] - DECK, 9, 0], [q, z[k], 9, DECK], [p, z[k], 0, DECK]);
    }
    for (const { pts, out, z } of d.parapets) {
      let s = 0;
      const at = (i: number, off: number): Vec2 => ({ x: pts[i].x + out[i].x * off, y: pts[i].y + out[i].y * off });
      for (let i = 1; i < pts.length; i++) {
        const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y), h = i - 1;
        if (within(pts[h], pts[i])) {
          const long = (b: Builder, o0: number, z0: number, o1: number, z1: number): void => face(b, [at(h, o0), z[h] + z0, s, o0 + z0], [at(i, o0), z[i] + z0, s + l, o0 + z0], [at(i, o1), z[i] + z1, s + l, o1 + z1], [at(h, o1), z[h] + z1, s, o1 + z1]);
          for (const o of [0, -THICK]) long(brick, o, -0.05, o, HIGH);
          const [o0, o1] = [OVER, -THICK - OVER], t = HIGH + COPING;
          long(stone, o0, HIGH, o0, t); long(stone, o0, t, o1, t); long(stone, o1, t, o1, HIGH); long(stone, o0, HIGH, o1, HIGH);
          for (const k of [h, i]) if (k === 0 || k === pts.length - 1) {
            face(brick, [at(k, 0), z[k] - 0.05, 0, 0], [at(k, -THICK), z[k] - 0.05, THICK, 0], [at(k, -THICK), z[k] + HIGH, THICK, HIGH], [at(k, 0), z[k] + HIGH, 0, HIGH]);
            face(stone, [at(k, o0), z[k] + HIGH, 0, 0], [at(k, o1), z[k] + HIGH, 0.4, 0], [at(k, o1), z[k] + t, 0.4, COPING], [at(k, o0), z[k] + t, 0, COPING]);
          }
        }
        s += l;
      }
    }
  }
  return ([
    [brick, 'wall', kit.plain('#a65d45', { surface: 'brick' })], [stone, 'stone', kit.plain('#b9ae98', { surface: 'stone' })], [slab, 'slab', kit.plain('#77736c')],
  ] as const).filter(([b]) => !b.empty).map(([b, part, material]) => { const m = new THREE.Mesh(b.build(THREE), material); m.userData = { kind: 'deck', part }; return m; });
}
