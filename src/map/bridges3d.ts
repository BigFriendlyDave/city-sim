// The bridges: a parapet on each side, and the depth of the deck under it.
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { Scene } from '../street/types';
import { Builder, ribbon } from './roads3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Kit } from './textures';

/** How far a parapet stands above the road and how thick it is, and how far the deck goes down below it (m). */
const HIGH = 1.05, THICK = 0.25, DECK = 0.8;
/** Half the width of a railway bridge (m). */
const RAIL_HALF = 4.4;
/** A road within this height of a bridge's meets it, and its way through is left open; others pass over or under (m). */
const SAME_LEVEL = 2;

export function bridgeMeshes(THREE: Three, kit: Kit, scene: Scene, sq: Square): ThreeNs.Mesh[] {
  const walls = new Builder(), under = new Builder();
  const bridge = (pts: Vec2[], z: number[], out: number, cut?: (p: Vec2, within?: number) => boolean): void => {
    for (const s of [1, -1]) {
      // the face outside, from under the deck to the top; the top; the face inside
      ribbon(walls, 0, pts, sq, s * out, z, s * out, z, 0.1, cut, HIGH);
      ribbon(walls, 0, pts, sq, s * (out - THICK), z, s * (out - THICK), z, 0.1, cut, HIGH);
      ribbon(walls, 0, pts, sq, s * (out - THICK), z, s * out, z, 0.1 + HIGH, cut);
      ribbon(walls, 0, pts, sq, s * out, z, s * out, z, -DECK, undefined, DECK + 0.1);
    }
    ribbon(under, 0, pts, sq, -out, z, out, z, -DECK);
  };
  const near = scene.roads.map((r) => {
    const m = r.width / 2 + r.pavement + 8, xs = r.pts.map((p) => p.x), ys = r.pts.map((p) => p.y);
    return { r, x0: Math.min(...xs) - m, x1: Math.max(...xs) + m, y0: Math.min(...ys) - m, y1: Math.max(...ys) + m };
  });
  for (const mine of near) {
    const r = mine.r;
    if (!r.bridge) continue;
    const others = near.filter((o) => o !== mine && o.x0 <= mine.x1 && o.x1 >= mine.x0 && o.y0 <= mine.y1 && o.y1 >= mine.y0).map((o) => o.r)
      .filter((o) => [0, o.pts.length - 1].some((i) => [0, r.pts.length - 1].some((k) => Math.hypot(o.pts[i].x - r.pts[k].x, o.pts[i].y - r.pts[k].y) < 0.01 && Math.abs(o.z[i] - r.z[k]) < SAME_LEVEL)));
    // the way of a road that meets it at an end, up to its own edge
    const open = others.length ? (p: Vec2, within = 0): boolean => others.some((o) => projectToPolyline(o.pts, p).dist < o.width / 2 + o.pavement - 0.3 + within) : undefined;
    const { pts, z } = r.span ?? r;
    bridge(pts, z, r.width / 2 + r.pavement, open);
  }
  for (const l of scene.lines) if (l.kind === 'rail' && l.bridge) bridge(l.pts, l.z, RAIL_HALF);
  const out: ThreeNs.Mesh[] = [];
  for (const [b, part, material] of [[walls, 'parapet', kit.plain('#8f8778', { surface: 'stone' })], [under, 'under', kit.plain('#4d4c49')]] as const) {
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), material);
    m.userData = { kind: 'bridge', part };
    out.push(m);
  }
  return out;
}
