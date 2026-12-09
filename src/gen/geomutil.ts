import { dist, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
// Small geometry helpers shared by the router, the motorways and the rail stage.

const PI = 3.141592653589793;
const TWO_PI = 2 * PI;
/** Default raster cell of a Mask, metres. */
export const MASK_CELL = 10;

/** Signed smallest difference a - b between two angles (radians), in (-PI, PI]. */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > PI) d -= TWO_PI;
  else if (d <= -PI) d += TWO_PI;
  return d;
}

/** Smallest angle (radians, in [0, PI]) between two bearings: |angleDiff(a, b)|. */
export function bearingGap(a: number, b: number): number {
  return Math.abs(angleDiff(a, b));
}

/**
 * True when two non-adjacent segments of the polyline intersect (touching counts). With `ignoreJointTouch`,
 * an intersection within 1e-6 m of the far end of the earlier segment or the near end of the later one (a
 * vertex lying on the other segment) does not count.
 */
export function selfCrosses(pts: Vec2[], ignoreJointTouch = false): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x), minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    for (let j = i + 2; j < pts.length; j++) {
      const c = pts[j - 1], d = pts[j];
      if (Math.max(c.x, d.x) < minX || Math.min(c.x, d.x) > maxX || Math.max(c.y, d.y) < minY || Math.min(c.y, d.y) > maxY) continue;
      const r = segIntersect(a, b, c, d);
      if (r && (!ignoreJointTouch || (dist(r.pt, b) > 1e-6 && dist(r.pt, c) > 1e-6))) return true;
    }
  }
  return false;
}

/** A raster over the map (cells of `cell` metres): cells within some distance of stamped polylines. */
export class Mask {
  private readonly n: number;
  private readonly cells: Uint8Array;
  constructor(size: number, private readonly cell: number = MASK_CELL) {
    this.n = Math.ceil(size / cell);
    this.cells = new Uint8Array(this.n * this.n);
  }

  stamp(pts: Vec2[], r: number): void {
    const cell = this.cell, nm = this.n, rc = Math.ceil(r / cell), r2 = r * r;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const n = Math.max(1, Math.ceil(dist(a, b) / (cell / 2)));
      for (let s = 0; s <= n; s++) {
        const x = a.x + ((b.x - a.x) * s) / n, y = a.y + ((b.y - a.y) * s) / n;
        const ci = Math.floor(x / cell), cj = Math.floor(y / cell);
        for (let j = Math.max(0, cj - rc); j <= Math.min(nm - 1, cj + rc); j++) {
          for (let ii = Math.max(0, ci - rc); ii <= Math.min(nm - 1, ci + rc); ii++) {
            const dx = (ii + 0.5) * cell - x, dy = (j + 0.5) * cell - y;
            if (dx * dx + dy * dy <= r2) this.cells[j * nm + ii] = 1;
          }
        }
      }
    }
  }

  at(x: number, y: number): boolean {
    const cell = this.cell;
    const i = Math.floor(x / cell), j = Math.floor(y / cell);
    return i >= 0 && j >= 0 && i < this.n && j < this.n && this.cells[j * this.n + i] === 1;
  }
}
