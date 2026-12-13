import { perp } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { Course, Terrain } from '../model/types';
// A local frame along a river polyline: chainage, downstream tangent and the normal towards the city bank.
// Rules once written as compass directions (west, north) read this frame instead.

/** project() scans every segment below this many; above, it skips runs of GROUP segments by a bound (same result). */
const INDEX_FROM = 32;
const GROUP = 8;

export interface RiverFrame {
  length: number;
  pointAt(s: number): Vec2;
  /** Unit, downstream. */
  tangentAt(s: number): Vec2;
  /** Unit, towards the city bank (uses cityNormalSign). */
  normalAt(s: number): Vec2;
  /** Chainage of the nearest point; d signed, + on the city side. */
  project(p: Vec2): { s: number; d: number };
}

/**
 * Frame of the polyline `pts` (upstream -> downstream). `cityNormalSign` +1 puts the city bank on the left of
 * travel (perp() of the tangent, projectToPolyline's side +1), -1 on the right. Chainage is clamped to [0, length].
 */
export function makeRiverFrame(pts: Vec2[], cityNormalSign: 1 | -1): RiverFrame {
  if (pts.length < 2) throw new Error('makeRiverFrame: need at least two points');
  const nSeg = pts.length - 1;
  const cum = new Float64Array(pts.length);
  const dirs: Vec2[] = new Array(nSeg);
  for (let i = 0; i < nSeg; i++) {
    const dx = pts[i + 1].x - pts[i].x, dy = pts[i + 1].y - pts[i].y;
    const l = Math.sqrt(dx * dx + dy * dy);
    cum[i + 1] = cum[i] + l;
    dirs[i] = l > 0 ? { x: dx / l, y: dy / l } : { x: 0, y: 0 };
  }
  // zero-length segments take the direction of the nearest real one (forward, then backward)
  for (let i = nSeg - 2; i >= 0; i--) if (dirs[i].x === 0 && dirs[i].y === 0) dirs[i] = dirs[i + 1];
  for (let i = 1; i < nSeg; i++) if (dirs[i].x === 0 && dirs[i].y === 0) dirs[i] = dirs[i - 1];
  if (dirs[0].x === 0 && dirs[0].y === 0) throw new Error('makeRiverFrame: degenerate polyline');
  const length = cum[nSeg];
  const clampS = (s: number): number => (s < 0 ? 0 : s > length ? length : s);

  /** Index of the segment holding chainage s (the last i with cum[i] <= s, at most nSeg - 1). */
  const segOf = (s: number): number => {
    let lo = 0, hi = nSeg - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= s) lo = mid; else hi = mid - 1;
    }
    return lo;
  };

  /** Segments in runs of GROUP, each with a bounding circle, built on the first project() of a long polyline. */
  const lbs = new Float64Array(Math.ceil(nSeg / GROUP));
  let groups: { gx: Float64Array; gy: Float64Array; gr: Float64Array } | undefined;
  const buildGroups = (): { gx: Float64Array; gy: Float64Array; gr: Float64Array } => {
    const nG = Math.ceil(nSeg / GROUP);
    const gx = new Float64Array(nG), gy = new Float64Array(nG), gr = new Float64Array(nG);
    for (let g = 0; g < nG; g++) {
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (let k = g * GROUP; k <= Math.min(nSeg, (g + 1) * GROUP); k++) {
        const p = pts[k];
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
      }
      gx[g] = (x0 + x1) / 2; gy[g] = (y0 + y1) / 2;
      gr[g] = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)) / 2;
    }
    return { gx, gy, gr };
  };

  const tangentAt = (s: number): Vec2 => {
    const d = dirs[segOf(clampS(s))];
    return { x: d.x, y: d.y };
  };

  return {
    length,
    pointAt(s) {
      const c = clampS(s), i = segOf(c);
      const l = cum[i + 1] - cum[i];
      const t = l > 0 ? (c - cum[i]) / l : 0;
      return { x: pts[i].x + (pts[i + 1].x - pts[i].x) * t, y: pts[i].y + (pts[i + 1].y - pts[i].y) * t };
    },
    tangentAt,
    normalAt(s) {
      const n = perp(tangentAt(s));
      return { x: n.x * cityNormalSign, y: n.y * cityNormalSign };
    },
    project(q) {
      let bestD2 = Infinity, bestI = -1, bestT = 0;
      const tryOne = (i: number): void => {
        const ax = pts[i].x, ay = pts[i].y;
        const dx = pts[i + 1].x - ax, dy = pts[i + 1].y - ay;
        const l2 = dx * dx + dy * dy;
        let t = l2 === 0 ? 0 : ((q.x - ax) * dx + (q.y - ay) * dy) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const ex = q.x - (ax + dx * t), ey = q.y - (ay + dy * t);
        const d2 = ex * ex + ey * ey;
        // the nearest segment, ties to the lowest index (as a scan in order would keep the first)
        if (d2 < bestD2 || (d2 === bestD2 && i < bestI)) { bestD2 = d2; bestI = i; bestT = t; }
      };
      if (nSeg < INDEX_FROM) {
        for (let i = 0; i < nSeg; i++) tryOne(i);
      } else {
        // a lower bound per run of segments: the run nearest by its bound first, then every run whose bound is
        // not beyond the best distance so far (a run further than that cannot hold the nearest segment, or a tie)
        const G = groups ??= buildGroups();
        const nG = G.gx.length;
        let g0 = 0, lb0 = Infinity;
        for (let g = 0; g < nG; g++) {
          const ex = q.x - G.gx[g], ey = q.y - G.gy[g];
          const lb = Math.sqrt(ex * ex + ey * ey) - G.gr[g];
          lbs[g] = lb;
          if (lb < lb0) { lb0 = lb; g0 = g; }
        }
        for (let i = g0 * GROUP; i < Math.min(nSeg, (g0 + 1) * GROUP); i++) tryOne(i);
        for (let g = 0; g < nG; g++) {
          if (g === g0 || lbs[g] > Math.sqrt(bestD2)) continue;
          for (let i = g * GROUP; i < Math.min(nSeg, (g + 1) * GROUP); i++) tryOne(i);
        }
      }
      const i = bestI;
      const ax = pts[i].x, ay = pts[i].y, dx = pts[i + 1].x - ax, dy = pts[i + 1].y - ay;
      const bestS = cum[i] + (cum[i + 1] - cum[i]) * bestT;
      // left of travel, as projectToPolyline
      const bestSide = (q.x - ax) * dy - (q.y - ay) * dx >= 0 ? 1 : -1;
      return { s: bestS, d: Math.sqrt(bestD2) * bestSide * cityNormalSign };
    },
  };
}

/** Carved valley floor height (m) on course `courseId` at chainage s (clamped to the course). */
export function floorLevelAt(t: Terrain, courseId: Course['id'], s: number): number {
  const f = t.floors[courseId];
  if (!f) throw new Error(`floorLevelAt: no course ${courseId}`);
  const n = f.s.length;
  if (s <= 0) return f.level[0];
  if (s >= f.s[n - 1]) return f.level[n - 1];
  let lo = 0, hi = n - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (f.s[mid] <= s) lo = mid; else hi = mid - 1;
  }
  const l = f.s[lo + 1] - f.s[lo];
  return l > 0 ? f.level[lo] + ((f.level[lo + 1] - f.level[lo]) * (s - f.s[lo])) / l : f.level[lo];
}
