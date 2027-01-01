// Boxes, walls and arched openings in a big station's own directions: x along its tracks and y across them, from its middle.
import type { Vec2 } from '../core/geom';
import { THICK } from '../street/hall';
import type { Builder } from './roads3d';

/** An arched opening: half its width, its foot over the floor and where its curve starts (m). */
export interface Opening { at: number; half: number; foot: number; head: number }
/** An arch is drawn in so many pieces. */
const CURVE = 8;

/** Boxes and walls in the hall's own directions. */
export class Pen {
  constructor(private readonly h: { at: Vec2; along: Vec2 }) {}
  v(b: Builder, x: number, y: number, z: number, u = x, w = z): number {
    const { at, along } = this.h;
    return b.vert(at.x + along.x * x - along.y * y, at.y + along.y * x + along.x * y, z, u, w);
  }
  quad(b: Builder, p: [number, number, number][], uv?: (p: [number, number, number]) => [number, number]): void {
    const [a, c, d, e] = p.map((q) => { const [u, w] = uv ? uv(q) : [q[0] + q[1], q[2]]; return this.v(b, q[0], q[1], q[2], u, w); });
    b.quad(0, a, c, d, e);
  }
  box(b: Builder, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    for (const y of [y0, y1]) this.quad(b, [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]]);
    for (const x of [x0, x1]) this.quad(b, [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]]);
    for (const z of [z0, z1]) this.quad(b, [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], (p) => [p[0], p[1]]);
  }
  /** A wall along the tracks with its middle at y, and arched openings through it; `pane` fills them. */
  wall(b: Builder, x0: number, x1: number, y: number, foot: number, floor: number, top: number, openings: Opening[], pane?: Builder): void {
    let x = x0;
    for (const o of [...openings].sort((p, q) => p.at - q.at)) {
      const l = o.at - o.half, r = o.at + o.half, sill = floor + o.foot, head = floor + o.head;
      if (l > x) this.box(b, x, l, y - THICK, y + THICK, foot, top);
      this.box(b, l, r, y - THICK, y + THICK, foot, sill);
      const arc = Array.from({ length: CURVE + 1 }, (_, k): [number, number] => { const u = -1 + (2 * k) / CURVE; return [o.at + u * o.half, head + Math.sqrt(1 - u * u) * o.half]; });
      for (let k = 1; k < arc.length; k++) {
        const [a, za] = arc[k - 1], [c, zc] = arc[k];
        for (const f of [y - THICK, y + THICK]) this.quad(b, [[a, f, za], [c, f, zc], [c, f, top], [a, f, top]]);
        this.quad(b, [[a, y - THICK, za], [c, y - THICK, zc], [c, y + THICK, zc], [a, y + THICK, za]]);
        if (pane) this.quad(pane, [[a, y, sill], [c, y, sill], [c, y, zc], [a, y, za]]);
      }
      this.quad(b, [[l, y - THICK, top], [r, y - THICK, top], [r, y + THICK, top], [l, y + THICK, top]]);
      x = r;
    }
    if (x1 > x) this.box(b, x, x1, y - THICK, y + THICK, foot, top);
  }
}
