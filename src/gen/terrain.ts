import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dsin, dexp } from '../core/dmath';
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { layoutCourses } from './courses';
import type { Course, Courses } from './courses';
import type { Terrain, ValleyFloor } from '../model/types';

const CELL = 25;
/** Distance (m, x k) over which a valley side rises from the floor edge to the full relief. */
const FLOOR_RAMP = 1650;
/** Height (m) of the main floor where the river leaves the map; the floor falls to it by Courses.fall. */
const FLOOR_EXIT = 20;
/** Relief beyond the valleys (m): a plateau this far above FLOOR_EXIT, plus rolling fbm of this amplitude. */
const RELIEF = 90;
const ROLLING = 25;
/** Tributary floors rise upstream from the confluence height at this rate (m per km, seeded per course). */
const TRIB_RISE: [number, number] = [0.5, 1.5];
/** Drumlin centres keep this far (m) outside every valley floor; drumlins fade out over it towards the floor. */
const DRUMLIN_CLEAR = 400;
/** Bucket size (m) for the nearest-segment candidate lists. */
const BUCKET = 200;
const DEG = 3.141592653589793 / 180;

const smoothstep = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Chainage of each vertex. */
function vertexChainage(pts: Vec2[]): number[] {
  const out = [0];
  for (let i = 1; i < pts.length; i++) out.push(out[i - 1] + dist(pts[i - 1], pts[i]));
  return out;
}

/**
 * Floor levels per course vertex. 'river' falls linearly from FLOOR_EXIT + fall at its source to FLOOR_EXIT at
 * its mouth. 'river-b' (a Pittsburgh-like upstream main river) rises from the main floor height at the
 * confluence at the main river's own gradient. A tributary starts at the main floor height at its join; while it
 * runs on the main valley floor it keeps the main floor's level beside it (the floors are one surface there),
 * and beyond that it rises upstream at a seeded TRIB_RISE rate. Every floor is non-increasing downstream.
 */
function valleyFloors(c: Courses, rng: Rng): ValleyFloor[] {
  const main = c.courses[0];
  const sm = vertexChainage(main.pts);
  const Lm = sm[sm.length - 1];
  const slope = c.fall / Lm, top = FLOOR_EXIT + c.fall;
  const mainLevel = (s: number): number => top - slope * Math.min(Lm, Math.max(0, s));
  const floors: ValleyFloor[] = [{ id: main.id, s: sm, level: sm.map(mainLevel) }];
  for (const q of c.courses.slice(1)) {
    const s = vertexChainage(q.pts);
    const n = s.length;
    const level: number[] = new Array(n);
    level[n - 1] = mainLevel(q.joinS ?? 0);
    const rate = q.id === 'river-b' ? slope : rng.range(TRIB_RISE[0], TRIB_RISE[1]) / 1000;
    for (let i = n - 2; i >= 0; i--) {
      const up = level[i + 1] + rate * (s[i + 1] - s[i]);
      const pr = q.id === 'river-b' ? null : projectToPolyline(main.pts, q.pts[i]);
      level[i] = pr && pr.dist <= main.halfWidth ? Math.max(level[i + 1], mainLevel(pr.s)) : up;
    }
    floors.push({ id: q.id, s, level });
  }
  return floors;
}

/**
 * Visit every grid node within `reach` of the polyline with its distance and its nearest point (segment, parameter).
 * As in riverside.ts, the map is bucketed: with dc the distance from a bucket centre to the polyline and h the
 * centre-to-corner distance, the nearest segment to any point in the bucket is within dc + 2h of the centre,
 * so each node scans only those candidates (exact). Buckets with dc - h >= reach are skipped.
 */
function forEachNear(
  pts: Vec2[], size: number, w: number, reach: number, visit: (idx: number, d: number, seg: number, t: number) => void,
): void {
  const nSeg = pts.length - 1;
  const ax = new Float64Array(nSeg), ay = new Float64Array(nSeg), dx = new Float64Array(nSeg), dy = new Float64Array(nSeg);
  const l2 = new Float64Array(nSeg);
  for (let i = 0; i < nSeg; i++) {
    ax[i] = pts[i].x; ay[i] = pts[i].y;
    dx[i] = pts[i + 1].x - ax[i]; dy[i] = pts[i + 1].y - ay[i];
    l2[i] = dx[i] * dx[i] + dy[i] * dy[i];
  }
  // squared distance from (x, y) to segment i; the parameter of the nearest point is left in tOut
  let tOut = 0;
  const segD2 = (i: number, x: number, y: number): number => {
    let t = l2[i] === 0 ? 0 : ((x - ax[i]) * dx[i] + (y - ay[i]) * dy[i]) / l2[i];
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    tOut = t;
    const ex = x - (ax[i] + dx[i] * t), ey = y - (ay[i] + dy[i] * t);
    return ex * ex + ey * ey;
  };
  const nb = Math.max(1, Math.ceil(size / BUCKET));
  const nodesPer = BUCKET / CELL;
  const h = (BUCKET * Math.SQRT2) / 2;
  const dSeg = new Float64Array(nSeg);
  const cand: number[] = [];
  for (let by = 0; by < nb; by++) {
    for (let bx = 0; bx < nb; bx++) {
      const cx = (bx + 0.5) * BUCKET, cy = (by + 0.5) * BUCKET;
      let dc = Infinity;
      for (let i = 0; i < nSeg; i++) {
        const d = Math.sqrt(segD2(i, cx, cy));
        dSeg[i] = d;
        if (d < dc) dc = d;
      }
      if (dc - h >= reach) continue;
      cand.length = 0;
      const lim = dc + 2 * h;
      for (let i = 0; i < nSeg; i++) if (dSeg[i] <= lim) cand.push(i);
      // nodes whose bucket is (bx, by); the last row and column of nodes sit in the last bucket
      const i0 = bx * nodesPer, i1 = bx === nb - 1 ? w - 1 : Math.min(w - 1, (bx + 1) * nodesPer - 1);
      const j0 = by * nodesPer, j1 = by === nb - 1 ? w - 1 : Math.min(w - 1, (by + 1) * nodesPer - 1);
      for (let j = j0; j <= j1; j++) {
        const y = j * CELL;
        for (let i = i0; i <= i1; i++) {
          const x = i * CELL;
          let best = Infinity, bestSeg = 0, bestT = 0;
          for (let c = 0; c < cand.length; c++) {
            const k = cand[c];
            const d2 = segD2(k, x, y);
            if (d2 < best) { best = d2; bestSeg = k; bestT = tOut; }
          }
          const d = Math.sqrt(best);
          if (d < reach) visit(j * w + i, d, bestSeg, bestT);
        }
      }
    }
  }
}

export function generateTerrain(seed: number, size: number): Terrain {
  const k = Math.min(1, size / 15000);
  const s = deriveSeed(seed, 'terrain');
  const { fbm } = makeNoise(s);
  const rng = makeRng(deriveSeed(seed, 'terrain.drumlins'));
  const courses = layoutCourses(seed, size);
  const floors = valleyFloors(courses, makeRng(deriveSeed(seed, 'terrain.floors')));
  const w = Math.floor(size / CELL) + 1;
  const h = w;
  const height = new Float32Array(w * h);
  /** 0 on any valley floor, rising to 1 DRUMLIN_CLEAR beyond it: how much of a drumlin shows. */
  const open = new Float32Array(w * h).fill(1);

  // Relief away from the valleys: a plateau with rolling fbm.
  for (let j = 0; j < h; j++) {
    const y = j * CELL;
    for (let i = 0; i < w; i++) {
      const x = i * CELL;
      height[j * w + i] = FLOOR_EXIT + RELIEF + ROLLING * fbm(x / 1500 + 0.37, y / 1500 + 0.71, 4);
    }
  }
  const relief = height.slice();

  // Valleys: along each course a flat floor at the course level out to halfWidth, then a smoothstep side over
  // FLOOR_RAMP x k up to the relief. Where valleys overlap the lower carving wins.
  const ramp = FLOOR_RAMP * k;
  courses.courses.forEach((c: Course, ci: number) => {
    const lv = floors[ci].level;
    const hw = c.halfWidth;
    forEachNear(c.pts, size, w, hw + Math.max(ramp, DRUMLIN_CLEAR), (idx, d, seg, t) => {
      const level = lv[seg] + (lv[seg + 1] - lv[seg]) * t;
      const v = level + (relief[idx] - level) * smoothstep(hw, hw + ramp, d);
      if (v < height[idx]) height[idx] = v;
      const o = smoothstep(hw, hw + DRUMLIN_CLEAR, d);
      if (o < open[idx]) open[idx] = o;
    });
  });

  // Drumlins: Gaussian ellipses, WNW-ESE, centred clear of every valley floor, faded out towards the floors.
  const count = rng.int(40, 70);
  const drumlins: { x: number; y: number; len: number; wid: number; angle: number; hgt: number }[] = [];
  for (let tries = 0; drumlins.length < count && tries < count * 50; tries++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const p = { x, y };
    if (courses.courses.some((c) => projectToPolyline(c.pts, p).dist <= c.halfWidth + DRUMLIN_CLEAR)) continue;
    drumlins.push({
      x, y,
      len: rng.range(600, 1200),
      wid: rng.range(250, 450),
      angle: (20 + rng.range(-8, 8)) * DEG, // WNW-ESE: runs east-and-south in the y-south frame
      hgt: rng.range(12, 30),
    });
  }

  for (const d of drumlins) {
    const ca = dcos(d.angle), sa = dsin(d.angle);
    const sl = d.len / 4, sw = d.wid / 4;
    // bounding radius of 3 sigma along the long axis covers the footprint
    const r = 3 * sl;
    const i0 = Math.max(0, Math.floor((d.x - r) / CELL)), i1 = Math.min(w - 1, Math.ceil((d.x + r) / CELL));
    const j0 = Math.max(0, Math.floor((d.y - r) / CELL)), j1 = Math.min(h - 1, Math.ceil((d.y + r) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i * CELL - d.x, dy = j * CELL - d.y;
        const u = dx * ca + dy * sa;
        const v = -dx * sa + dy * ca;
        const e = (u * u) / (2 * sl * sl) + (v * v) / (2 * sw * sw);
        if (e < 9) height[j * w + i] += d.hgt * dexp(-e) * open[j * w + i];
      }
    }
  }

  for (let c = 0; c < height.length; c++) {
    height[c] = Math.min(160, Math.max(0, height[c]));
  }

  return {
    size, cell: CELL, w, h, height, courses, floors,
    debug: { drumlins: drumlins.map(({ x, y, len, wid, angle }) => ({ x, y, len, wid, angle })) },
  };
}

function sample(t: Terrain, i: number, j: number): number {
  const ci = Math.min(t.w - 1, Math.max(0, i));
  const cj = Math.min(t.h - 1, Math.max(0, j));
  return t.height[cj * t.w + ci];
}

/** Bilinear height in metres; coordinates outside the map are clamped. */
export function heightAt(t: Terrain, x: number, y: number): number {
  const fx = Math.min(t.w - 1, Math.max(0, x / t.cell));
  const fy = Math.min(t.h - 1, Math.max(0, y / t.cell));
  const i = Math.min(t.w - 2, Math.floor(fx)), j = Math.min(t.h - 2, Math.floor(fy));
  const tx = fx - i, ty = fy - j;
  const a = sample(t, i, j) * (1 - tx) + sample(t, i + 1, j) * tx;
  const b = sample(t, i, j + 1) * (1 - tx) + sample(t, i + 1, j + 1) * tx;
  return a * (1 - ty) + b * ty;
}

/** Rise over run (gradient magnitude) from central differences. */
export function slopeAt(t: Terrain, x: number, y: number): number {
  const d = t.cell;
  const gx = (heightAt(t, x + d, y) - heightAt(t, x - d, y)) / (2 * d);
  const gy = (heightAt(t, x, y + d) - heightAt(t, x, y - d)) / (2 * d);
  return Math.sqrt(gx * gx + gy * gy);
}
