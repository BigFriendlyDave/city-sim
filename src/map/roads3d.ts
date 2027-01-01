// Roads and lines as ribbons of triangles: carriageways, pavements, kerbs and the markings on them.
import type * as ThreeNs from 'three';
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { furtherOut, offsetRoad } from '../street/offset';
import type { Ends } from '../street/offset';
import { ROAD_LIFT } from '../street/scene';
import type { Scene } from '../street/types';
import type { Three } from './street3d';

// ---- geometry accumulation (city coordinates in, three.js coordinates out) ----

export class Builder {
  pos: number[] = [];
  uv: number[] = [];
  idx: number[][] = [];
  vert(x: number, y: number, z: number, u = 0, v = 0): number {
    this.pos.push(x, z, y);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }
  tri(g: number, a: number, b: number, c: number): void {
    (this.idx[g] ??= []).push(a, b, c);
  }
  quad(g: number, a: number, b: number, c: number, d: number): void {
    this.tri(g, a, b, c);
    this.tri(g, a, c, d);
  }
  get empty(): boolean { return this.pos.length === 0; }
  build(THREE: Three): ThreeNs.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    const all: number[] = [];
    this.idx.forEach((ix, g) => {
      const list = ix ?? [];
      geo.addGroup(all.length, list.length, g);
      for (const i of list) all.push(i);
    });
    geo.setIndex(all);
    geo.computeVertexNormals();
    return geo;
  }
}

export const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
export const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Liang–Barsky: the part of segment a→b inside the box, as parameters, or null. */
export function clipSegment(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return t1 > t0 ? [t0, t1] : null;
}

export interface Square { x0: number; y0: number; x1: number; y1: number }

/**
 * Whether p is on the carriageway of a street other than `own` (nor of a bridge, which is at another height). `joined`
 * are the streets that share a corner with it: each road's side lies along the edge of the other's carriageway there, so
 * those count from a hair inside their edge.
 */
type Covered = (p: Vec2, own: number, joined: number[], within?: number) => boolean;
const SEAM = 0.02;
/** A main road's centre line: its width, its dashes and the gaps between them, and how far above the tarmac it lies. */
const LINE_W = 0.12, DASH = 3, GAP = 3, LINE_LIFT = 0.012;
const PIECE = 1.25, CELL = 10;
/** No point of a pavement quad is further than this from its middle. */
const REACH = 4;

const cellKey = (x: number, y: number): number => x * 1e6 + y;

export function carriageways(roads: Scene['roads']): Covered {
  const cells = new Map<number, { road: number; a: Vec2; b: Vec2; half: number }[]>();
  roads.forEach((r, road) => {
    if (r.bridge || r.cls === 'footpath') return;
    const half = r.width / 2;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      const reach = half + REACH;
      for (let x = Math.floor((Math.min(a.x, b.x) - reach) / CELL); x <= Math.floor((Math.max(a.x, b.x) + reach) / CELL); x++) {
        for (let y = Math.floor((Math.min(a.y, b.y) - reach) / CELL); y <= Math.floor((Math.max(a.y, b.y) + reach) / CELL); y++) {
          const key = cellKey(x, y);
          let list = cells.get(key);
          if (!list) { list = []; cells.set(key, list); }
          list.push({ road, a, b, half });
        }
      }
    }
  });
  return (p, own, joined, within = 0) => (cells.get(cellKey(Math.floor(p.x / CELL), Math.floor(p.y / CELL))) ?? []).some((s) => {
    if (s.road === own) return false;
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2));
    return Math.hypot(p.x - s.a.x - dx * t, p.y - s.a.y - dy * t) < s.half + within - (joined.includes(s.road) ? SEAM : 0);
  });
}

/** No ribbon triangle runs further along its road than this (m): a software renderer draws very long ones wrongly. */
const LONGEST = 5;

/** A stretch of a ribbon: each side from its `a` end to its `b` end, with heights and the distance along the road. */
interface Span { a0: Vec2; b0: Vec2; a1: Vec2; b1: Vec2; z0: [number, number]; z1: [number, number]; u: [number, number] }

/**
 * Adds a ribbon along a polyline (clipped to the square) between the side offsets `off0` and `off1` (+ is left), mitred
 * at the bends, each side at its own per-point height, all `lift` above it, and the `off1` side `rise` higher still (a
 * kerb's face, where the two offsets are the same). `cut` says where another carriageway is: the ribbon stops at its
 * edge. `wide` moves each side further to the left per point, `by` times `k0` or `k1`. UVs are metres: u along the polyline from its start, v across it (up it, on a face).
 */
export function ribbon(b: Builder, g: number, pts: Vec2[], sq: Square, off0: number, z0: number[], off1: number, z1: number[], lift: number, cut?: (p: Vec2, within?: number) => boolean, rise = 0, ends?: Ends, wide?: { by: number[]; k0: number; k1: number }): void {
  const cl = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  const face = off0 === off1, across = face ? rise : Math.abs(off1 - off0);
  let side0 = offsetRoad(pts, off0, ends), side1 = offsetRoad(pts, off1, ends);
  if (wide) { side0 = furtherOut(pts, side0, wide.by, wide.k0); side1 = furtherOut(pts, side1, wide.by, wide.k1); }
  const clamped = (p: Vec2): Vec2 => ({ x: cl(p.x, sq.x0, sq.x1), y: cl(p.y, sq.y0, sq.y1) });
  /** Draws the part of a span between the shares `from` and `to` of its length. */
  const draw = (sp: Span, from: number, to: number): void => {
    const share = (u: number): number => from + (to - from) * u;
    /** The point `u` of the way along the drawn part and `w` of the way across. */
    const spot = (u: number, w: number): Vec2 => clamped(lerp(lerp(sp.a0, sp.b0, share(u)), lerp(sp.a1, sp.b1, share(u)), w));
    const vert = (u: number, w: number): number => {
      const s = share(u), p = spot(u, w);
      const za = sp.z0[0] + (sp.z0[1] - sp.z0[0]) * s, zb = sp.z1[0] + (sp.z1[1] - sp.z1[0]) * s;
      return b.vert(p.x, p.y, za + (zb - za) * w + rise * w + lift, sp.u[0] + (sp.u[1] - sp.u[0]) * s, w * across);
    };
    const quad = (q: [number, number][]): void => {
      const [q0, q1, q2, q3] = q.map(([u, w]) => vert(u, w));
      b.quad(g, q0, q1, q2, q3);
    };
    const WHOLE: [number, number][] = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const length = (w: number): number => dist(spot(0, w), spot(1, w));
    // both sides come to a point: there is nothing to draw
    if (length(0) < 1e-3 && length(1) < 1e-3) return;
    // most quads are whole: no need to work out points along and across them
    if (!cut?.(spot(0.5, 0.5), REACH)) { quad(WHOLE); return; }
    const covered = (u: number, w: number): boolean => cut(spot(u, w));
    const along = Math.max(1, Math.ceil(Math.max(length(0), length(1)) / PIECE));
    const keep: [number, number][][] = [];
    let cuts = false;
    for (let k = 0; k < along; k++) for (let h = 0; h < 2; h++) {
      const u0 = k / along, u1 = (k + 1) / along, w0 = h / 2, w1 = (h + 1) / 2;
      const corners: [number, number][] = [[u0, w0], [u1, w0], [u1, w1], [u0, w1]];
      const hit = corners.map(([u, w]) => covered(u, w));
      if (hit.every((x) => !x)) { keep.push(corners); continue; }
      cuts = true;
      if (hit.every((x) => x)) continue;
      // a covered corner is drawn back to the edge of what covers it: along the road, else across, else cornerwise
      keep.push(corners.map((c, n) => {
        if (!hit[n]) return c;
        const near = [[1, 3, 2], [0, 2, 3], [3, 1, 0], [2, 0, 1]][n];
        const clear = corners[near.find((m) => !hit[m]) ?? near[2]];
        let lo = 0, hi = 1;
        for (let step = 0; step < 8; step++) {
          const m = (lo + hi) / 2;
          if (covered(c[0] + (clear[0] - c[0]) * m, c[1] + (clear[1] - c[1]) * m)) lo = m; else hi = m;
        }
        return [c[0] + (clear[0] - c[0]) * hi, c[1] + (clear[1] - c[1]) * hi];
      }));
    }
    // only a quad that something covers is cut into pieces
    if (!cuts) quad(WHOLE);
    else for (const q of keep) {
      // drawn back to nothing, or to a sliver
      const c4 = q.map(([u, w]) => spot(u, w));
      const area = c4.reduce((sum, p, n) => sum + p.x * c4[(n + 1) % 4].y - c4[(n + 1) % 4].x * p.y, 0) / 2;
      if (face ? dist(c4[0], c4[1]) < 0.02 : Math.abs(area) < 0.01) continue;
      quad(q);
    }
  };
  let s0 = 0;
  for (let i = 0; i < pts.length; i++) {
    // across a bevel, the wedge between the segment before and the one after (at a corner, this road's half of it)
    if ((side0.into[i] !== side0.out[i] || side1.into[i] !== side1.out[i])
      && pts[i].x >= sq.x0 && pts[i].x <= sq.x1 && pts[i].y >= sq.y0 && pts[i].y <= sq.y1) {
      draw({ a0: side0.into[i], b0: side0.out[i], a1: side1.into[i], b1: side1.out[i], z0: [z0[i], z0[i]], z1: [z1[i], z1[i]], u: [s0, s0] }, 0, 1);
    }
    if (i + 1 === pts.length) break;
    const a = pts[i], c = pts[i + 1];
    const len = Math.hypot(c.x - a.x, c.y - a.y);
    const from = s0;
    s0 += len;
    const t = clipSegment(a, c, sq.x0, sq.y0, sq.x1, sq.y1);
    if (!t || len < 1e-6) continue;
    const span: Span = { a0: side0.out[i], b0: side0.into[i + 1], a1: side1.out[i], b1: side1.into[i + 1], z0: [z0[i], z0[i + 1]], z1: [z1[i], z1[i + 1]], u: [from, s0] };
    const n = Math.max(1, Math.ceil((len * (t[1] - t[0])) / LONGEST - 1e-6));
    for (let k = 0; k < n; k++) draw(span, t[0] + ((t[1] - t[0]) * k) / n, t[0] + ((t[1] - t[0]) * (k + 1)) / n);
  }
}

/**
 * Whether a point is on the carriageway of a street that crosses `r` with no junction. Those that meet it at an end are
 * for `crossingGaps`: a side road's mouth leaves the line whole.
 */
export function unjoined(roads: Scene['roads'], r: Scene['roads'][number]): (p: Vec2, within?: number) => boolean {
  const ends = (o: Scene['roads'][number]): Vec2[] => [o.pts[0], o.pts[o.pts.length - 1]];
  const box = (o: Scene['roads'][number]): { x0: number; y0: number; x1: number; y1: number } => {
    const xs = o.pts.map((p) => p.x), ys = o.pts.map((p) => p.y), m = o.width / 2 + REACH;
    return { x0: Math.min(...xs) - m, y0: Math.min(...ys) - m, x1: Math.max(...xs) + m, y1: Math.max(...ys) + m };
  };
  const mine = box(r);
  const others = roads.filter((o) => {
    if (o === r || o.bridge || o.cls === 'footpath') return false;
    const q = box(o);
    return q.x0 <= mine.x1 && q.x1 >= mine.x0 && q.y0 <= mine.y1 && q.y1 >= mine.y0
      && !ends(o).some((p) => ends(r).some((e) => Math.hypot(p.x - e.x, p.y - e.y) < 0.01));
  });
  return (p, within = 0) => others.some((o) => projectToPolyline(o.pts, p).dist < o.width / 2 + within);
}

/** Where a centre line stops at each end of a main road: a road across it meets it there from both sides. */
export function crossingGaps(roads: Scene['roads'], r: Scene['roads'][number]): [number, number] {
  const gap = (end: Vec2, next: Vec2): number => {
    const l = Math.hypot(next.x - end.x, next.y - end.y) || 1;
    const dx = (next.x - end.x) / l, dy = (next.y - end.y) / l;
    let left = 0, right = 0;
    for (const o of roads) {
      if (o === r || o.cls === 'footpath') continue;
      for (const [p, q] of [[o.pts[0], o.pts[1]], [o.pts[o.pts.length - 1], o.pts[o.pts.length - 2]]]) {
        if (Math.hypot(p.x - end.x, p.y - end.y) > 0.01) continue;
        const m = Math.hypot(q.x - p.x, q.y - p.y) || 1;
        const sin = (dx * (q.y - p.y) - dy * (q.x - p.x)) / m;
        // within 30 degrees of straight it is this road going on, not one across it
        if (Math.abs(sin) < 0.5) continue;
        const reach = o.width / 2 / Math.abs(sin);
        if (sin > 0) left = Math.max(left, reach); else right = Math.max(right, reach);
      }
    }
    return left > 0 && right > 0 ? Math.max(left, right) : 0;
  };
  const n = r.pts.length;
  return [gap(r.pts[0], r.pts[1]), gap(r.pts[n - 1], r.pts[n - 2])];
}

/**
 * The broken white line down a main road, `height` above its points. The dashes are counted from the road's start, so
 * they stay put from wherever they are seen. `hidden` says where another carriageway lies over the line.
 */
export function centreLine(b: Builder, r: Scene['roads'][number], sq: Square, ends: [number, number], hidden?: (p: Vec2, within?: number) => boolean): void {
  const lengths = r.pts.map((p, i) => (i === 0 ? 0 : Math.hypot(p.x - r.pts[i - 1].x, p.y - r.pts[i - 1].y)));
  const total = lengths.reduce((s, l) => s + l, 0);
  let s0 = 0;
  for (let i = 1; i < r.pts.length; i++) {
    const a = r.pts[i - 1], c = r.pts[i], len = lengths[i], from = s0;
    s0 += len;
    if (len < 1e-6 || !clipSegment(a, c, sq.x0, sq.y0, sq.x1, sq.y1)) continue;
    for (let d = Math.floor(from / (DASH + GAP)) * (DASH + GAP); d < from + len; d += DASH + GAP) {
      const s = Math.max(d, from, ends[0]), e = Math.min(d + DASH, from + len, total - ends[1]);
      if (e - s < 1e-6) continue;
      const pt = (x: number): Vec2 => lerp(a, c, (x - from) / len);
      const z = (x: number): number => r.z[i - 1] + ((r.z[i] - r.z[i - 1]) * (x - from)) / len;
      ribbon(b, 0, [pt(s), pt(e)], sq, -LINE_W / 2, [z(s), z(e)], LINE_W / 2, [z(s), z(e)], ROAD_LIFT + LINE_LIFT, hidden);
    }
  }
}
