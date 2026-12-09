import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dsin, dexp } from '../core/dmath';
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { layoutCourses } from './courses';
import type { Course, Courses, Terrain, ValleyFloor } from '../model/types';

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

/** Main floor reaches: count (seeded, fewer on short rivers so each stays long), relative lengths. */
const REACHES: [number, number] = [3, 6];
const REACH_MIN_LEN = 1500;
const REACH_LEN_WEIGHT: [number, number] = [0.7, 1.3];
/** Reach gradients relative to the mean: one flat reach, one steep (it balances the total), the rest between. */
const REACH_FLAT: [number, number] = [0.15, 0.35];
const REACH_MID: [number, number] = [0.6, 1.4];
const REACH_STEEP: [number, number] = [1.8, 3.5];
const REACH_TRIES = 40;
/** Pittsburgh-like: the flat reach extends this far (m, x k, seeded) up and down the river from the confluence. */
const CONFLUENCE_FLAT: [number, number] = [1800, 2600];
/** The steep reach keeps this far (m, x k) from any tributary mouth. */
const JOIN_CLEAR = 1000;

/**
 * Main floor profile: reaches of seeded length, each with a constant gradient relative to the mean (fall / L).
 * One reach is flat (REACH_FLAT x the mean), the others but one are moderate (REACH_MID); the steep reach takes
 * what is left of the fall, and the draw is kept only if that lands in REACH_STEEP; it is never within
 * JOIN_CLEAR x k of a tributary mouth (`joins`, chainages on the main river). With `flatAt` (a
 * Pittsburgh-like confluence) the flat reach spans CONFLUENCE_FLAT x k either side of it, so the three floors
 * meeting there are one level surface. Fallback: equal reaches with the flat one first (or at `flatAt`), then
 * 1.8 x the mean on the steep one and the rest shared out. Returns reach end chainages and cumulative fractions
 * of the fall.
 */
function mainProfile(L: number, k: number, rng: Rng, joins: number[], flatAt?: number): { ends: number[]; frac: number[] } {
  const n = Math.max(REACHES[0], Math.min(rng.int(REACHES[0], REACHES[1]), Math.floor(L / REACH_MIN_LEN)));
  // reach boundaries: either n seeded pieces, or a flat piece round flatAt with the rest split either side
  const cuts = (from: number, to: number, m: number): number[] => {
    const wts = Array.from({ length: m }, () => rng.range(REACH_LEN_WEIGHT[0], REACH_LEN_WEIGHT[1]));
    const sw = wts.reduce((acc, v) => acc + v, 0);
    let acc = 0;
    return wts.map((v) => { acc += v; return from + ((to - from) * acc) / sw; });
  };
  const layout = (): { ends: number[]; flat: number } => {
    if (flatAt === undefined) return { ends: cuts(0, L, n), flat: rng.int(0, n - 1) };
    const a = Math.max(0, flatAt - rng.range(CONFLUENCE_FLAT[0], CONFLUENCE_FLAT[1]) * k);
    const b = Math.min(L, flatAt + rng.range(CONFLUENCE_FLAT[0], CONFLUENCE_FLAT[1]) * k);
    const nUp = a > 0 ? Math.max(1, Math.round(((n - 1) * a) / (L - (b - a)))) : 0;
    const nDown = b < L ? Math.max(1, n - 1 - nUp) : 0;
    const ends = [...(nUp ? cuts(0, a, nUp) : []), b, ...(nDown ? cuts(b, L, nDown) : [])];
    return { ends, flat: nUp };
  };
  let ends: number[] = [], rel: number[] = [];
  let ok = false;
  for (let tr = 0; tr < REACH_TRIES && !ok; tr++) {
    const lay = layout();
    ends = lay.ends;
    ends[ends.length - 1] = L;
    const m = ends.length;
    if (m < 2) break;
    const lens = ends.map((e, i) => e - (i === 0 ? 0 : ends[i - 1]));
    // the steep reach keeps JOIN_CLEAR x k away from every tributary mouth (they join on gentler ground)
    const cand: number[] = [];
    for (let i = 0; i < m; i++) {
      const s0 = (i === 0 ? 0 : ends[i - 1]) - JOIN_CLEAR * k, s1 = ends[i] + JOIN_CLEAR * k;
      if (i !== lay.flat && joins.every((j) => j < s0 || j > s1)) cand.push(i);
    }
    if (!cand.length) continue;
    const steep = cand[rng.int(0, cand.length - 1)];
    rel = lens.map((_, i) => (i === lay.flat ? rng.range(REACH_FLAT[0], REACH_FLAT[1]) : i === steep ? 0 : rng.range(REACH_MID[0], REACH_MID[1])));
    const rest = rel.reduce((acc, r, i) => acc + r * lens[i], 0);
    rel[steep] = (L - rest) / lens[steep];
    ok = rel[steep] >= REACH_STEEP[0] && rel[steep] <= REACH_STEEP[1];
  }
  if (!ok) {
    // equal thirds, the flat third at flatAt when given; 0.3 flat, 1.8 steep, the remaining third balances
    const third = Math.min(2, Math.max(0, flatAt === undefined ? 0 : Math.floor((3 * flatAt) / L)));
    ends = [L / 3, (2 * L) / 3, L];
    rel = [0, 0, 0];
    rel[third] = 0.3;
    rel[(third + 1) % 3] = 1.8;
    rel[(third + 2) % 3] = 0.9;
  }
  const frac: number[] = [];
  let d = 0;
  for (let i = 0; i < ends.length; i++) { d += rel[i] * (ends[i] - (i === 0 ? 0 : ends[i - 1])); frac.push(d); }
  return { ends, frac: frac.map((v) => v / d) };
}

/**
 * Floor levels per course vertex.
 * - 'river' falls from FLOOR_EXIT + fall at its source to FLOOR_EXIT at its mouth along the seeded reach profile
 *   (mainProfile): flatter and steeper reaches, monotone.
 * - 'river-b' (a Pittsburgh-like upstream main river) rises from the main floor height at the confluence at the
 *   main river's gradient just upstream of the confluence (river A's last reach), so A and B floors match there.
 * - A tributary starts at the main floor height at its join. While it runs on the main floor it keeps the main
 *   floor's level beside it (the floors are one surface there); while its own floor still overlaps the main
 *   floor (within main + tributary halfWidth) it rises at least to the main floor level beside it, so it never
 *   carves below the main floor; beyond that it rises upstream at a seeded TRIB_RISE rate.
 * Every floor is non-increasing downstream. Draw order: the profile first, then the tributary rates.
 */
function valleyFloors(c: Courses, rng: Rng): Partial<Record<Course['id'], ValleyFloor>> {
  const main = c.courses[0];
  const sm = vertexChainage(main.pts);
  const Lm = sm[sm.length - 1];
  const top = FLOOR_EXIT + c.fall;
  const bJoin = c.courses.find((q) => q.id === 'river-b')?.joinS;
  const joins = c.courses.filter((q) => q.id.startsWith('tributary')).map((q) => q.joinS ?? 0);
  const prof = mainProfile(Lm, Math.min(1, c.size / 15000), rng, joins, bJoin);
  const reachOf = (s: number): number => {
    let i = 0;
    while (i < prof.ends.length - 1 && prof.ends[i] < s) i++;
    return i;
  };
  const mainLevel = (s: number): number => {
    const x = Math.min(Lm, Math.max(0, s)), i = reachOf(x);
    const s0 = i === 0 ? 0 : prof.ends[i - 1], f0 = i === 0 ? 0 : prof.frac[i - 1];
    return top - c.fall * (f0 + ((prof.frac[i] - f0) * (x - s0)) / (prof.ends[i] - s0));
  };
  /** Main floor gradient (m per m) of the reach holding chainage s (the upstream reach at a boundary). */
  const mainGradient = (s: number): number => {
    const i = reachOf(Math.min(Lm, Math.max(0, s)));
    const s0 = i === 0 ? 0 : prof.ends[i - 1], f0 = i === 0 ? 0 : prof.frac[i - 1];
    return (c.fall * (prof.frac[i] - f0)) / (prof.ends[i] - s0);
  };
  const floors: Partial<Record<Course['id'], ValleyFloor>> = { [main.id]: { id: main.id, s: sm, level: sm.map(mainLevel) } };
  for (const q of c.courses.slice(1)) {
    const s = vertexChainage(q.pts);
    const n = s.length;
    const level: number[] = new Array(n);
    const joinS = q.joinS ?? 0;
    level[n - 1] = mainLevel(joinS);
    const isB = q.id === 'river-b';
    const rate = isB ? mainGradient(joinS) : rng.range(TRIB_RISE[0], TRIB_RISE[1]) / 1000;
    for (let i = n - 2; i >= 0; i--) {
      const up = level[i + 1] + rate * (s[i + 1] - s[i]);
      if (isB) { level[i] = up; continue; }
      const pr = projectToPolyline(main.pts, q.pts[i]);
      if (pr.dist <= main.halfWidth) level[i] = Math.max(level[i + 1], mainLevel(pr.s));
      else if (pr.dist <= main.halfWidth + q.halfWidth) level[i] = Math.max(up, mainLevel(pr.s));
      else level[i] = up;
    }
    floors[q.id] = { id: q.id, s, level };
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
  // segments in runs of GROUP with a bounding circle: a cheap lower bound on the distance to each run
  const GROUP = 8;
  const nGrp = Math.ceil(nSeg / GROUP);
  const gx = new Float64Array(nGrp), gy = new Float64Array(nGrp), gr = new Float64Array(nGrp), lb = new Float64Array(nGrp);
  for (let g = 0; g < nGrp; g++) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = g * GROUP; i <= Math.min(nSeg, (g + 1) * GROUP); i++) {
      const p = pts[i];
      if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
    }
    gx[g] = (x0 + x1) / 2; gy[g] = (y0 + y1) / 2;
    gr[g] = Math.sqrt((x1 - x0) * (x1 - x0) + (y1 - y0) * (y1 - y0)) / 2;
  }
  const cand: number[] = [];
  for (let by = 0; by < nb; by++) {
    for (let bx = 0; bx < nb; bx++) {
      const cx = (bx + 0.5) * BUCKET, cy = (by + 0.5) * BUCKET;
      let lbMin = Infinity;
      for (let g = 0; g < nGrp; g++) {
        const ex = cx - gx[g], ey = cy - gy[g];
        lb[g] = Math.max(0, Math.sqrt(ex * ex + ey * ey) - gr[g]);
        if (lb[g] < lbMin) lbMin = lb[g];
      }
      if (lbMin - h >= reach) continue;
      // exact distance from the centre, visiting only runs that could hold a nearer segment
      let dc = Infinity;
      for (let g = 0; g < nGrp; g++) {
        if (lb[g] >= dc) continue;
        for (let i = g * GROUP; i < Math.min(nSeg, (g + 1) * GROUP); i++) {
          const d = Math.sqrt(segD2(i, cx, cy));
          if (d < dc) dc = d;
        }
      }
      if (dc - h >= reach) continue;
      cand.length = 0;
      const lim = dc + 2 * h;
      for (let g = 0; g < nGrp; g++) {
        if (lb[g] > lim) continue;
        for (let i = g * GROUP; i < Math.min(nSeg, (g + 1) * GROUP); i++) {
          if (Math.sqrt(segD2(i, cx, cy)) <= lim) cand.push(i);
        }
      }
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
  // FLOOR_RAMP x k up to the relief. Where valleys overlap the lower carving wins, except on the main river's own
  // floor, which keeps the main floor level (other floors meet it there at that level; see valleyFloors).
  const ramp = FLOOR_RAMP * k;
  const onMainFloor = new Uint8Array(w * h);
  courses.courses.forEach((c: Course, ci: number) => {
    const lv = floors[c.id]!.level;
    const hw = c.halfWidth;
    forEachNear(c.pts, size, w, hw + Math.max(ramp, DRUMLIN_CLEAR), (idx, d, seg, t) => {
      const o = smoothstep(hw, hw + DRUMLIN_CLEAR, d);
      if (o < open[idx]) open[idx] = o;
      if (onMainFloor[idx]) return;
      const level = lv[seg] + (lv[seg + 1] - lv[seg]) * t;
      if (ci === 0 && d <= hw) { height[idx] = level; onMainFloor[idx] = 1; return; }
      const v = level + (relief[idx] - level) * smoothstep(hw, hw + ramp, d);
      if (v < height[idx]) height[idx] = v;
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
