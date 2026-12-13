import { norm, perp, dist } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import { resample } from '../router';
import type { RiverFrame } from '../riverframe';

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Closed polygon from a centreline: left offsets forward then right offsets reversed. */
export function buffer(cl: Vec2[], width: number[]): Vec2[] {
  const n = cl.length;
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(n - 1, i + 1)];
    const nrm = perp(norm({ x: b.x - a.x, y: b.y - a.y }));
    const hw = width[i] / 2;
    left.push({ x: cl[i].x + nrm.x * hw, y: cl[i].y + nrm.y * hw });
    right.push({ x: cl[i].x - nrm.x * hw, y: cl[i].y - nrm.y * hw });
  }
  return left.concat(right.reverse());
}

/** True when no two parts of the path more than 8 gaps of arc apart come closer than gap (path sampled every 25 m). */
export function selfClear(path: Vec2[], gap: number): boolean {
  const pts = resample(path, 25);
  const skip = Math.ceil((8 * gap) / 25);
  const cells = new Map<string, number[]>();
  const key = (x: number, y: number): string => `${Math.floor(x / gap)},${Math.floor(y / gap)}`;
  for (let i = 0; i < pts.length; i++) {
    const cx = Math.floor(pts[i].x / gap), cy = Math.floor(pts[i].y / gap);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of cells.get(`${cx + dx},${cy + dy}`) ?? []) if (i - j > skip && dist(pts[i], pts[j]) < gap) return false;
    }
    const kk = key(pts[i].x, pts[i].y);
    const list = cells.get(kk);
    if (list) list.push(i); else cells.set(kk, [i]);
  }
  return true;
}

/**
 * What the canal, docks and tributaries read about the main rivers, in river terms. `course` is the frame of the
 * main course ('river'): its chainage measures "downstream" and its normal points to the city bank.
 */
export interface RiverContext {
  size: number;
  k: number;
  /** The 'river' body's centreline (upstream -> downstream), widths and frame. */
  riverPts: Vec2[];
  riverWidth: number[];
  riverFrame: RiverFrame;
  /** Frame of the main course (smooth; chainage for every placement rule). */
  course: RiverFrame;
  /** Land region (0 = the city's), distance to the nearest main-river centreline. */
  region(p: Vec2): number;
  riverDist(p: Vec2): number;
  /** Chainage on the main course of the nominal centre (Courses.anchor). */
  centreS: number;
}

/** Half the 'river' width at the centreline vertex nearest p (by the river frame's projection). */
export function riverHalfAt(ctx: RiverContext, p: Vec2): number {
  const s = ctx.riverFrame.project(p).s;
  // vertices are ~25 m apart: binary search on cumulative length is overkill; scale by the mean spacing
  const n = ctx.riverPts.length;
  const i = Math.min(n - 1, Math.max(0, Math.round((s / ctx.riverFrame.length) * (n - 1))));
  return ctx.riverWidth[i] / 2;
}
