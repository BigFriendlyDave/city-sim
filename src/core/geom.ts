export type Vec2 = { x: number; y: number };
export type BBox = { minX: number; minY: number; maxX: number; maxY: number };

export const add = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x + b.x, y: a.y + b.y });
export const sub = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
export const scale = (a: Vec2, k: number): Vec2 => ({ x: a.x * k, y: a.y * k });
export const dot = (a: Vec2, b: Vec2): number => a.x * b.x + a.y * b.y;
export const cross = (a: Vec2, b: Vec2): number => a.x * b.y - a.y * b.x;
export const len = (a: Vec2): number => Math.sqrt(a.x * a.x + a.y * a.y);
export function dist(a: Vec2, b: Vec2): number {
  const dx = a.x - b.x, dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}
/** Unit vector; the zero vector maps to (0,0). */
export function norm(a: Vec2): Vec2 {
  const l = len(a);
  return l === 0 ? { x: 0, y: 0 } : { x: a.x / l, y: a.y / l };
}
/** Left perpendicular in y-south coordinates: east (1,0) -> (0,-1) (north). */
export const perp = (v: Vec2): Vec2 => ({ x: v.y, y: -v.x });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({
  x: a.x + (b.x - a.x) * t,
  y: a.y + (b.y - a.y) * t,
});

export function polylineLength(p: Vec2[]): number {
  let s = 0;
  for (let i = 1; i < p.length; i++) s += dist(p[i - 1], p[i]);
  return s;
}

/** Point and unit direction at chainage s (clamped to the polyline). */
export function pointAtChainage(p: Vec2[], s: number): { pt: Vec2; dir: Vec2 } {
  if (p.length === 0) throw new Error('pointAtChainage: empty polyline');
  if (p.length === 1) return { pt: { x: p[0].x, y: p[0].y }, dir: { x: 1, y: 0 } };
  let rem = s < 0 ? 0 : s;
  let last = 0;
  for (let i = 1; i < p.length; i++) {
    const l = dist(p[i - 1], p[i]);
    if (l > 0) last = i;
    if (rem <= l && l > 0) {
      const t = rem / l;
      return {
        pt: { x: p[i - 1].x + (p[i].x - p[i - 1].x) * t, y: p[i - 1].y + (p[i].y - p[i - 1].y) * t },
        dir: { x: (p[i].x - p[i - 1].x) / l, y: (p[i].y - p[i - 1].y) / l },
      };
    }
    rem -= l;
  }
  // beyond the end: clamp to end of last non-degenerate segment
  if (last === 0) return { pt: { x: p[0].x, y: p[0].y }, dir: { x: 1, y: 0 } };
  const a = p[last - 1], b = p[last];
  return { pt: { x: b.x, y: b.y }, dir: norm({ x: b.x - a.x, y: b.y - a.y }) };
}

/** Nearest point on the polyline. side +1 = left of travel (north when heading east). */
export function projectToPolyline(p: Vec2[], q: Vec2): { s: number; dist: number; side: -1 | 1 } {
  let bestD2 = Infinity, bestS = 0, bestSide: -1 | 1 = 1;
  let acc = 0;
  for (let i = 1; i < p.length; i++) {
    const ax = p[i - 1].x, ay = p[i - 1].y;
    const dx = p[i].x - ax, dy = p[i].y - ay;
    const l2 = dx * dx + dy * dy;
    const l = Math.sqrt(l2);
    let t = l2 === 0 ? 0 : ((q.x - ax) * dx + (q.y - ay) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = q.x - (ax + dx * t), ey = q.y - (ay + dy * t);
    const d2 = ex * ex + ey * ey;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestS = acc + l * t;
      // left of travel: dot with perp(d) = (dy,-dx); equivalent to cross(d, rel) < 0 in y-south
      bestSide = (q.x - ax) * dy - (q.y - ay) * dx >= 0 ? 1 : -1;
    }
    acc += l;
  }
  return { s: bestS, dist: Math.sqrt(bestD2), side: bestSide };
}

/** Segment intersection; t along a1->a2, u along b1->b2, both in [0,1]. Parallel/collinear -> null. */
export function segIntersect(
  a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2,
): { t: number; u: number; pt: Vec2 } | null {
  const rx = a2.x - a1.x, ry = a2.y - a1.y;
  const sx = b2.x - b1.x, sy = b2.y - b1.y;
  const den = rx * sy - ry * sx;
  if (den === 0) return null;
  const qx = b1.x - a1.x, qy = b1.y - a1.y;
  const t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { t, u, pt: { x: a1.x + rx * t, y: a1.y + ry * t } };
}

/** Signed shoelace area (positive = clockwise on screen with y-south). */
export function polygonArea(poly: Vec2[]): number {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const p = poly[i], q = poly[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

export function pointInPolygon(q: Vec2, poly: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > q.y) !== (b.y > q.y) && q.x < ((b.x - a.x) * (q.y - a.y)) / (b.y - a.y) + a.x) {
      inside = !inside;
    }
  }
  return inside;
}

function separates(p: Vec2[], q: Vec2[]): boolean {
  for (let i = 0, n = p.length; i < n; i++) {
    const a = p[i], b = p[(i + 1) % n];
    const nx = b.y - a.y, ny = a.x - b.x;
    if (nx === 0 && ny === 0) continue; // degenerate edge (duplicate vertex)
    let min1 = Infinity, max1 = -Infinity, min2 = Infinity, max2 = -Infinity;
    for (let k = 0; k < p.length; k++) {
      const d = p[k].x * nx + p[k].y * ny;
      if (d < min1) min1 = d;
      if (d > max1) max1 = d;
    }
    for (let k = 0; k < q.length; k++) {
      const d = q[k].x * nx + q[k].y * ny;
      if (d < min2) min2 = d;
      if (d > max2) max2 = d;
    }
    if (max1 <= min2 || max2 <= min1) return true;
  }
  return false;
}

/** SAT overlap test for convex polygons (any winding). Touching edges do not overlap. */
export function convexOverlap(a: Vec2[], b: Vec2[]): boolean {
  if (a.length < 3 || b.length < 3) return false;
  return !separates(a, b) && !separates(b, a);
}

export function bbox(points: Vec2[]): BBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

function segDist2(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const ex = p.x - (a.x + dx * t), ey = p.y - (a.y + dy * t);
  return ex * ex + ey * ey;
}

/** Ramer-Douglas-Peucker; endpoints always kept. Iterative (no recursion depth limit). */
export function simplify(p: Vec2[], tol: number): Vec2[] {
  const n = p.length;
  if (n < 3) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const tol2 = tol * tol;
  const stack: number[] = [0, n - 1];
  while (stack.length) {
    const hi = stack.pop()!, lo = stack.pop()!;
    let worst = -1, wi = -1;
    for (let i = lo + 1; i < hi; i++) {
      const d = segDist2(p[i], p[lo], p[hi]);
      if (d > worst) { worst = d; wi = i; }
    }
    if (wi >= 0 && worst > tol2) {
      keep[wi] = 1;
      stack.push(lo, wi, wi, hi);
    }
  }
  const out: Vec2[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i]);
  return out;
}
