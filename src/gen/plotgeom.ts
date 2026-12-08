import { dist, pointInPolygon } from '../core/geom';
import type { Vec2 } from '../core/geom';

// Geometry helpers for plot placement (convex quads, polylines, chainage intervals).

// ---------------------------------------------------------------- geometry helpers

export function segDist2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax, dy = by - ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = px - (ax + dx * t), ey = py - (ay + dy * t);
  return ex * ex + ey * ey;
}

export function cross3(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

/** Squared distance from a point to a convex quad (0 inside). */
export function pointQuadDist2(p: Vec2, q: Vec2[]): number {
  if (pointInPolygon(p, q)) return 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const a = q[i], b = q[(i + 1) & 3];
    const d = segDist2(p.x, p.y, a.x, a.y, b.x, b.y);
    if (d < best) best = d;
  }
  return best;
}

/** Squared distance between a convex quad and the segment (ax,ay)-(bx,by) (0 when they touch or cross). */
export function quadSegDist2(q: Vec2[], ax: number, ay: number, bx: number, by: number): number {
  for (let i = 0; i < 4; i++) {
    const p = q[i], r = q[(i + 1) & 3];
    const d1 = cross3(ax, ay, bx, by, p.x, p.y), d2 = cross3(ax, ay, bx, by, r.x, r.y);
    if (d1 * d2 < 0) {
      const d3 = cross3(p.x, p.y, r.x, r.y, ax, ay), d4 = cross3(p.x, p.y, r.x, r.y, bx, by);
      if (d3 * d4 < 0) return 0;
    }
  }
  if (pointInPolygon({ x: ax, y: ay }, q) || pointInPolygon({ x: bx, y: by }, q)) return 0;
  let best = Infinity;
  for (let i = 0; i < 4; i++) {
    const p = q[i], r = q[(i + 1) & 3];
    best = Math.min(best, segDist2(p.x, p.y, ax, ay, bx, by), segDist2(ax, ay, p.x, p.y, r.x, r.y), segDist2(bx, by, p.x, p.y, r.x, r.y));
  }
  return best;
}

export interface Box { minX: number; minY: number; maxX: number; maxY: number }
/** Bounding box of a quad; written into `out` when given (no allocation). */
export function quadBox(q: Vec2[], out?: Box): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < 4; i++) {
    if (q[i].x < minX) minX = q[i].x;
    if (q[i].x > maxX) maxX = q[i].x;
    if (q[i].y < minY) minY = q[i].y;
    if (q[i].y > maxY) maxY = q[i].y;
  }
  if (out) { out.minX = minX; out.minY = minY; out.maxX = maxX; out.maxY = maxY; return out; }
  return { minX, minY, maxX, maxY };
}

export function polyBox(p: Vec2[]): Box {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of p) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }
  return { minX, minY, maxX, maxY };
}

/** Exact overlap of a (possibly concave) polygon with a convex quad; touching does not count. */
export function polyQuadOverlap(poly: Vec2[], q: Vec2[]): boolean {
  const pb = polyBox(poly), qb = quadBox(q);
  if (pb.maxX <= qb.minX || pb.minX >= qb.maxX || pb.maxY <= qb.minY || pb.minY >= qb.maxY) return false;
  for (let i = 0; i < 4; i++) if (pointInPolygon(q[i], poly)) return true;
  for (const v of poly) if (pointInPolygon(v, q)) return true;
  for (let i = 0, n = poly.length; i < n; i++) {
    const a = poly[i], b = poly[(i + 1) % n];
    for (let k = 0; k < 4; k++) {
      const c = q[k], d = q[(k + 1) & 3];
      if (cross3(a.x, a.y, b.x, b.y, c.x, c.y) * cross3(a.x, a.y, b.x, b.y, d.x, d.y) < 0
        && cross3(c.x, c.y, d.x, d.y, a.x, a.y) * cross3(c.x, c.y, d.x, d.y, b.x, b.y) < 0) return true;
    }
  }
  return false;
}

/** Polyline with cumulative chainage, for point/tangent lookups by binary search. */
export class Line {
  readonly cum: number[] = [0];
  constructor(readonly pts: Vec2[]) {
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + dist(pts[i - 1], pts[i]));
  }
  get length(): number { return this.cum[this.cum.length - 1]; }
  at(s: number): Vec2 {
    const { pts, cum } = this;
    const n = pts.length;
    if (s <= 0) return pts[0];
    if (s >= cum[n - 1]) return pts[n - 1];
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const l = cum[hi] - cum[lo];
    const t = l === 0 ? 0 : (s - cum[lo]) / l;
    return { x: pts[lo].x + (pts[hi].x - pts[lo].x) * t, y: pts[lo].y + (pts[hi].y - pts[lo].y) * t };
  }
  private px = 0;
  private py = 0;
  /** Point at chainage s into this.px/py (clamped to the line), without allocating. */
  private locate(s: number): void {
    const { pts, cum } = this;
    const n = pts.length;
    if (s <= 0) { this.px = pts[0].x; this.py = pts[0].y; return; }
    if (s >= cum[n - 1]) { this.px = pts[n - 1].x; this.py = pts[n - 1].y; return; }
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
    const l = cum[hi] - cum[lo];
    const t = l === 0 ? 0 : (s - cum[lo]) / l;
    this.px = pts[lo].x + (pts[hi].x - pts[lo].x) * t;
    this.py = pts[lo].y + (pts[hi].y - pts[lo].y) * t;
  }
  /** Point at chainage s written into `out` (no allocation). */
  atInto(s: number, out: Vec2): void {
    this.locate(s);
    out.x = this.px; out.y = this.py;
  }
  /** Point at s and the unit tangent over a +-3 m chord, written to the out array [x, y, tx, ty]. */
  frame(s: number, out: number[]): void {
    this.locate(s);
    out[0] = this.px; out[1] = this.py;
    this.locate(s - 3);
    const ax = this.px, ay = this.py;
    this.locate(s + 3);
    const dx = this.px - ax, dy = this.py - ay;
    const l = Math.sqrt(dx * dx + dy * dy);
    out[2] = l === 0 ? 1 : dx / l; out[3] = l === 0 ? 0 : dy / l;
  }
  /** Unit tangent over a +-3 m chord. */
  tangent(s: number): Vec2 {
    const a = this.at(s - 3), b = this.at(s + 3);
    const dx = b.x - a.x, dy = b.y - a.y;
    const l = Math.sqrt(dx * dx + dy * dy);
    return l === 0 ? { x: 1, y: 0 } : { x: dx / l, y: dy / l };
  }
}

export function mergeIntervals(iv: [number, number][]): [number, number][] {
  iv.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const out: [number, number][] = [];
  for (const it of iv) {
    const last = out[out.length - 1];
    if (last && it[0] <= last[1]) last[1] = Math.max(last[1], it[1]);
    else out.push([it[0], it[1]]);
  }
  return out;
}

/** Centre of a quad (midpoint of its first diagonal). */
export function quadCentre(q: Vec2[]): Vec2 {
  return { x: (q[0].x + q[2].x) / 2, y: (q[0].y + q[2].y) / 2 };
}

/** Fresh copy of a quad (for keeping one built in a scratch array). */
export function cloneQuad(q: Vec2[]): Vec2[] {
  return [{ x: q[0].x, y: q[0].y }, { x: q[1].x, y: q[1].y }, { x: q[2].x, y: q[2].y }, { x: q[3].x, y: q[3].y }];
}
