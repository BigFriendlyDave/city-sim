// Turns a plain-data street-view Scene into three.js objects. This module decides no look detail: every colour, size
// and text comes from the Scene. three is passed in (loaded by a dynamic import on the page), never imported as a value.
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { DOOR_W, frontNormal, loadingWidth } from '../street/looks';
import { PAVEMENT_LIFT, ROAD_LIFT } from '../street/scene';
import type { Scene, SceneBuilding } from '../street/types';
import { makeKit, PLAIN_V, SIGN_ASPECT, WINDOW } from './textures';
import type { Hold, Kit } from './textures';

export type Three = typeof ThreeNs;

/*
 * Coordinates. City x,y are metres with y pointing south on the map. They go to three.js as X = x, Y = height,
 * Z = y: east is +X, up is +Y, south is +Z. That is a right-handed system, so the view is not mirrored and north on
 * the map is -Z in the view.
 */

// ---- geometry accumulation (city coordinates in, three.js coordinates out) ----

class Builder {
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

const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Liang–Barsky: the part of segment a→b inside the box, as parameters, or null. */
function clipSegment(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): [number, number] | null {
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

interface Square { x0: number; y0: number; x1: number; y1: number }

/** Whether p is on the carriageway of a street other than `own` (not of a bridge, which is at another height). */
type Covered = (p: Vec2, own: number, within?: number) => boolean;
const PIECE = 1.25, CELL = 10;
/** No point of a pavement quad is further than this from its middle. */
const REACH = 4;

const cellKey = (x: number, y: number): number => x * 1e6 + y;

function carriageways(roads: Scene['roads']): Covered {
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
  return (p, own, within = 0) => (cells.get(cellKey(Math.floor(p.x / CELL), Math.floor(p.y / CELL))) ?? []).some((s) => {
    if (s.road === own) return false;
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2));
    return Math.hypot(p.x - s.a.x - dx * t, p.y - s.a.y - dy * t) < s.half + within;
  });
}

/**
 * Adds a ribbon along a polyline (clipped to the square) between the side offsets `off0` and `off1` (+ is left), each
 * side at its own per-point height, all `lift` above it, and the `off1` side `rise` higher still (a kerb's face, where
 * the two offsets are the same). `cut` says where another carriageway is: the ribbon stops at its edge. UVs are metres:
 * u along the polyline from its start, v across it (up it, on a face).
 */
function ribbon(b: Builder, g: number, pts: Vec2[], sq: Square, off0: number, z0: number[], off1: number, z1: number[], lift: number, cut?: (p: Vec2, within?: number) => boolean, rise = 0): void {
  const cl = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  const across = (off0 + off1) / 2, wide = off0 === off1 ? rise : Math.abs(off1 - off0);
  let s0 = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const c = pts[i + 1];
    const len = Math.hypot(c.x - a.x, c.y - a.y);
    const from = s0;
    s0 += len;
    const t = clipSegment(a, c, sq.x0, sq.y0, sq.x1, sq.y1);
    if (!t || len < 1e-6) continue;
    const nx = -(c.y - a.y) / len;
    const ny = (c.x - a.x) / len;
    // most quads are whole: no need to work out points along and across them
    const corner = (k: number, side: 0 | 1): number => {
      const p = lerp(a, c, t[k]), off = side ? off1 : off0, z = side ? z1 : z0;
      return b.vert(cl(p.x + nx * off, sq.x0, sq.x1), cl(p.y + ny * off, sq.y0, sq.y1), z[i] + (z[i + 1] - z[i]) * t[k] + lift + side * rise,
        from + len * t[k], side * wide);
    };
    const whole = (): void => b.quad(g, corner(0, 0), corner(1, 0), corner(1, 1), corner(0, 1));
    const half = (t[0] + t[1]) / 2;
    // nothing near enough to cover any of it
    if (!cut?.({ x: a.x + (c.x - a.x) * half + nx * across, y: a.y + (c.y - a.y) * half + ny * across }, REACH)) { whole(); continue; }
    /** The point `u` of the way along the drawn part and `w` of the way across. */
    const spot = (s: number, off: number): Vec2 => {
      const p = lerp(a, c, s);
      return { x: cl(p.x + nx * off, sq.x0, sq.x1), y: cl(p.y + ny * off, sq.y0, sq.y1) };
    };
    const share = (u: number): number => t[0] + (t[1] - t[0]) * u;
    const covered = (u: number, w: number): boolean => cut(spot(share(u), off0 + (off1 - off0) * w));
    const vert = (u: number, w: number): number => {
      const s = share(u);
      const p = spot(s, off0 + (off1 - off0) * w);
      const za = z0[i] + (z0[i + 1] - z0[i]) * s, zb = z1[i] + (z1[i + 1] - z1[i]) * s;
      return b.vert(p.x, p.y, za + (zb - za) * w + rise * w + lift, from + len * s, w * wide);
    };
    const along = Math.max(1, Math.ceil((len * (t[1] - t[0])) / PIECE));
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
    if (!cuts) whole();
    else for (const q of keep) {
      // drawn back to nothing, or to a sliver
      const c4 = q.map(([u, w]) => spot(share(u), off0 + (off1 - off0) * w));
      const area = c4.reduce((sum, p, n) => sum + p.x * c4[(n + 1) % 4].y - c4[(n + 1) % 4].x * p.y, 0) / 2;
      if (off0 !== off1 ? Math.abs(area) < 0.01 : Math.abs(q[1][0] - q[0][0]) * len < 0.02) continue;
      const [q0, q1, q2, q3] = q.map(([u, w]) => vert(u, w));
      b.quad(g, q0, q1, q2, q3);
    }
  }
}

/**
 * Whether a point is on the carriageway of a street that crosses `r` with no junction. Those that meet it at an end are
 * for `crossingGaps`: a side road's mouth leaves the line whole.
 */
function unjoined(roads: Scene['roads'], r: Scene['roads'][number]): (p: Vec2, within?: number) => boolean {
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
function crossingGaps(roads: Scene['roads'], r: Scene['roads'][number]): [number, number] {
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
function centreLine(b: Builder, r: Scene['roads'][number], sq: Square, ends: [number, number], hidden?: (p: Vec2, within?: number) => boolean): void {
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

/** Triangulates a (possibly concave) polygon with three's ShapeUtils and adds it flat at height `z`. */
function flatPolygon(THREE: Three, b: Builder, g: number, poly: Vec2[], z: number, origin: Vec2): void {
  const tris = THREE.ShapeUtils.triangulateShape(poly.map((p) => new THREE.Vector2(p.x, p.y)), []);
  const ids = poly.map((p) => b.vert(p.x, p.y, z, p.x - origin.x, p.y - origin.y));
  for (const t of tris) b.tri(g, ids[t[0]], ids[t[1]], ids[t[2]]);
}

const BLANK_UNDER = 2; // a wall shorter than this has no windows
const FOOTING = 0.5; // walls go this far below their lowest corner: the drawn ground can dip under it along a wall
const ROOF_PITCH = 0.3; // ridge height as a share of the span across the ridge, 1-4 m
const ROOF_MAX = 4; // a big shed gets a shallow roof, not one taller than its walls
const DOOR_H = 2.1, LOADING_H = 4;
const KERB_TOP = 0.15, KERB_RISE = PAVEMENT_LIFT - ROAD_LIFT;
/** A main road's centre line: its width, its dashes and the gaps between them, and how far above the tarmac it lies. */
const LINE_W = 0.12, DASH = 3, GAP = 3, LINE_LIFT = 0.012;
/** The tile of the ground's UVs: they are counted from a multiple of it, to keep them small. */
const UV_ORIGIN = 64;
/** Material groups of a building's mesh. */
const WALL = 0, ROOF = 1, DOORWAY = 2, SURROUND = 3, PLAIN = 4, STEP = 5, LOADING = 6, DOOR = 7;
/** A station's way in: the widest it is on its own building and on a host's front. */
const ENTRANCE_W = 4.4, HOST_ENTRANCE_W = 3.2;

function buildingMesh(THREE: Three, kit: Kit, hold: Hold, bd: SceneBuilding): ThreeNs.Mesh[] {
  const F = bd.footprint;
  const n = F.length;
  const top0 = bd.base + bd.plinth;
  const eaves = top0 + bd.height;
  const b = new Builder();
  const cx = F.reduce((s, p) => s + p.x, 0) / n;
  const cy = F.reduce((s, p) => s + p.y, 0) / n;
  const foot = bd.base - FOOTING;
  const storeyH = bd.height / bd.storeys;
  let cell = 0; // the width of a front window cell
  let windowless = false; // whether some wall is

  // doors stand just proud of the front wall (footprint edge 0→1)
  const front = frontNormal(F);
  const fdx = F[1].x - F[0].x;
  const fdy = F[1].y - F[0].y;
  const flen = Math.hypot(fdx, fdy) || 1;
  const doorW = bd.loading ? loadingWidth(flen) : DOOR_W, doorH = bd.loading ? LOADING_H : DOOR_H;
  const along = (p: Vec2): number => ((p.x - F[0].x) * fdx + (p.y - F[0].y) * fdy) / flen;
  // a station's way in: how far along the front, and half its width, kept on the front and clear of other doors
  let way: { at: Vec2; t: number; half: number } | null = null;
  if (bd.entrance) {
    const t = along(bd.entrance.at);
    let half = Math.min((bd.storeys === 1 ? ENTRANCE_W : HOST_ENTRANCE_W) / 2, t - 0.1, flen - t - 0.1);
    for (const d of bd.doors) {
      const gap = Math.abs(along(d.at) - t);
      if (gap > doorW) half = Math.min(half, gap - doorW / 2 - 0.1);
    }
    way = { at: bd.entrance.at, t, half: Math.max(half, 0.8) };
  }
  // the ground at the door: the doorway stands on it, however high the plinth
  const sill = bd.entrance?.z ?? top0;
  // a house door where the station now is has gone into it
  const doors = bd.doors.filter((d) => !way || Math.abs(along(d.at) - way.t) > doorW);
  /** What stands in front of the ground floor: how far along the front, and how high. */
  const hiding = doors.map((d) => ({ from: along(d.at) - doorW / 2, to: along(d.at) + doorW / 2, top: top0 + doorH }));
  if (way) hiding.push({ from: way.t - way.half, to: way.t + way.half, top: sill + DOOR_H + 0.2 });

  for (let i = 0; i < n; i++) {
    const p = F[i];
    const q = F[(i + 1) % n];
    // each wall has its own count of windows; the texture repeats that many times along it
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const count = bd.windows.spacing > 0 && len >= BLANK_UNDER ? Math.max(1, Math.round(len / bd.windows.spacing)) : 0;
    /** A piece of this wall between two shares of its length and two heights. */
    const piece = (g: number, t0: number, t1: number, y0: number, y1: number, u0: number, u1: number, v0: number, v1: number): void => {
      const a = lerp(p, q, t0), c = lerp(p, q, t1);
      b.quad(g, b.vert(a.x, a.y, y0, u0, v0), b.vert(c.x, c.y, y0, u1, v0), b.vert(c.x, c.y, y1, u1, v1), b.vert(a.x, a.y, y1, u0, v1));
    };
    if (count === 0) {
      windowless = true;
      piece(PLAIN, 0, 1, foot, eaves, 0, len, 0, eaves - foot);
      continue;
    }
    if (i === 0) cell = len / count;
    /** Plain wall from the plain bottom of the window cell, in bands, so that it is never stretched. */
    const blank = (t0: number, t1: number, y0: number, y1: number): void => {
      const bands = Math.ceil((y1 - y0) / (PLAIN_V * storeyH) - 1e-9);
      for (let k = 0; k < bands; k++) {
        const from = y0 + k * PLAIN_V * storeyH, to = Math.min(y1, from + PLAIN_V * storeyH);
        piece(WALL, t0, t1, from, to, t0 * count, t1 * count, 0, (to - from) / storeyH);
      }
    };
    blank(0, 1, foot, top0);
    // the ground floor in runs: windows, or plain wall where one would peep out from behind a door
    const hidden = (k: number): boolean => i === 0 && hiding.some((h) =>
      h.from < ((k + WINDOW.u1) * len) / count && h.to > ((k + WINDOW.u0) * len) / count && h.top > top0 + WINDOW.v0 * storeyH);
    let k0 = 0;
    for (let k = 1; k <= count; k++) {
      if (k < count && hidden(k) === hidden(k0)) continue;
      const t0 = k0 / count, t1 = k / count;
      if (hidden(k0)) blank(t0, t1, top0, top0 + storeyH);
      else piece(WALL, t0, t1, top0, top0 + storeyH, k0, k, 0, 1);
      k0 = k;
    }
    if (bd.storeys > 1) piece(WALL, 0, 1, top0 + storeyH, eaves, 0, count, 1, bd.storeys);
  }

  /** A face of the roof from its eave edge p→q up: u runs along the eaves and v up the slope, both in metres. */
  const face = (pts: { x: number; y: number; z: number }[]): void => {
    const [p, q] = pts;
    const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const ux = (q.x - p.x) / l, uy = (q.y - p.y) / l;
    const ids = pts.map((r) => {
      const u = (r.x - p.x) * ux + (r.y - p.y) * uy, off = (r.x - p.x) * -uy + (r.y - p.y) * ux;
      return b.vert(r.x, r.y, r.z, u, Math.hypot(off, r.z - p.z));
    });
    if (ids.length === 4) b.quad(ROOF, ids[0], ids[1], ids[2], ids[3]);
    else b.tri(ROOF, ids[0], ids[1], ids[2]);
  };
  const at = (p: Vec2, z: number): { x: number; y: number; z: number } => ({ x: p.x, y: p.y, z });
  if (bd.roof === 'flat' || n < 3) {
    flatPolygon(THREE, b, ROOF, F, eaves, { x: cx, y: cy });
  } else if (n === 4) {
    // the ridge runs parallel to the front edge (0→1), so the roof spans edge 1→2
    const span = Math.hypot(F[2].x - F[1].x, F[2].y - F[1].y);
    const ridge = eaves + Math.min(ROOF_MAX, Math.max(1, span * ROOF_PITCH));
    const ma = mid(F[1], F[2]);
    const mb = mid(F[3], F[0]);
    const A = at(bd.roof === 'hipped' ? lerp(ma, mb, 0.25) : ma, ridge);
    const B = at(bd.roof === 'hipped' ? lerp(mb, ma, 0.25) : mb, ridge);
    const e = F.map((p) => at(p, eaves));
    face([e[0], e[1], A, B]);
    face([e[2], e[3], B, A]);
    face([e[1], e[2], A]);
    face([e[3], e[0], B]);
  } else {
    const apex = at({ x: cx, y: cy }, eaves + 2);
    for (let i = 0; i < n; i++) face([at(F[i], eaves), at(F[(i + 1) % n], eaves), apex]);
  }

  /** An upright panel on the front, `half` wide each side of `at`, from y0 to y1, `proud` of the wall, in group g. */
  const panel = (to: Builder, g: number, at: Vec2, half: number, y0: number, y1: number, proud: number): void => {
    // left to right as seen from outside: along the viewer's right, (front.y, -front.x) in map coordinates
    const ux = front.y * half, uy = -front.x * half;
    const ox = front.x * proud, oy = front.y * proud;
    to.quad(g, to.vert(at.x - ux + ox, at.y - uy + oy, y0, 0, 0), to.vert(at.x + ux + ox, at.y + uy + oy, y0, 1, 0),
      to.vert(at.x + ux + ox, at.y + uy + oy, y1, 1, 1), to.vert(at.x - ux + ox, at.y - uy + oy, y1, 0, 1));
  };
  if (way) {
    // the surround covers the window or shop front behind, with the open doorway in it; both run down to the lowest
    // ground, so nothing floats (what is below the ground is hidden by it)
    panel(b, SURROUND, way.at, way.half, bd.base, sill + DOOR_H + 0.2, 0.04);
    panel(b, DOORWAY, way.at, way.half * 0.7, bd.base, sill + DOOR_H, 0.05);
  }
  for (const d of doors) {
    panel(b, bd.loading ? LOADING : DOOR, d.at, doorW / 2, top0, top0 + doorH, 0.03);
  }

  // steps: each tread a block from its top down into the ground, so none floats
  for (const s of bd.steps) {
    const ux = front.y * (s.width / 2), uy = -front.x * (s.width / 2);
    const bottom = Math.min(bd.base, s.z) - 0.5;
    const corner = (side: number, out: number, y: number): number => b.vert(s.at.x + ux * side + front.x * out, s.at.y + uy * side + front.y * out, y);
    for (let k = 0; k < s.count; k++) {
      const y = top0 - k * s.rise, near = k * s.tread, far = near + s.tread;
      b.quad(STEP, corner(-1, near, y), corner(1, near, y), corner(1, far, y), corner(-1, far, y));
      b.quad(STEP, corner(-1, far, bottom), corner(1, far, bottom), corner(1, far, y), corner(-1, far, y));
      for (const side of [-1, 1]) b.quad(STEP, corner(side, near, bottom), corner(side, far, bottom), corner(side, far, y), corner(side, near, y));
    }
  }

  const windows = cell > 0 ? hold.windows(bd.surface, bd.wall, cell, storeyH) : null;
  // a group that nothing is drawn with takes the other's material, so that no material is made for nothing
  const plain = windowless || !windows ? hold.wall(bd.surface, bd.wall) : windows;
  const materials = [
    windows ?? plain, hold.roof(bd.roofSurface, bd.roofColour), kit.plain('#3a2a22'),
    kit.plain('#d9d6cc'), plain, kit.plain('#b4afa4'), kit.shutter('#565a60'), kit.door(bd.doorColour),
  ];
  const mesh: ThreeNs.Mesh = new THREE.Mesh(b.build(THREE), materials);
  mesh.userData = { kind: 'building', plotId: bd.plotId, storeys: bd.storeys, windows: bd.windows, doors: bd.doors, roof: bd.roof, };
  const meshes = [mesh];

  if (bd.sign && bd.entrance && way) {
    const s = new Builder();
    const y0 = sill + DOOR_H + 0.2;
    panel(s, 0, way.at, way.half, y0, y0 + (2 * way.half) / SIGN_ASPECT, 0.07);
    const sm: ThreeNs.Mesh = new THREE.Mesh(s.build(THREE), hold.entrance(bd.entrance.label, bd.sign));
    sm.userData = { kind: 'marker', plotId: bd.plotId, text: bd.sign, label: bd.entrance.label };
    meshes.push(sm);
  } else if (bd.sign) {
    const m = mid(F[0], F[1]);
    const w = Math.min(flen * 0.8, 6);
    // text runs left to right as seen from outside, facing the wall: along the viewer's right, (front.y, -front.x) in map
    // coordinates (the front edge may run either way round the footprint)
    const ux = front.y * (w / 2);
    const uy = -front.x * (w / 2);
    const ox = front.x * 0.06;
    const oy = front.y * 0.06;
    const y0 = top0 + doorH + 0.2;
    const s = new Builder();
    s.quad(0, s.vert(m.x - ux + ox, m.y - uy + oy, y0, 0, 0), s.vert(m.x + ux + ox, m.y + uy + oy, y0, 1, 0), s.vert(m.x + ux + ox, m.y + uy + oy, y0 + w / 4, 1, 1), s.vert(m.x - ux + ox, m.y - uy + oy, y0 + w / 4, 0, 1));
    const sm: ThreeNs.Mesh = new THREE.Mesh(s.build(THREE), hold.sign(bd.sign));
    sm.userData = { kind: 'marker', plotId: bd.plotId, text: bd.sign };
    meshes.push(sm);
  }
  return meshes;
}

const MARKER: Record<string, { size: [number, number, number]; colour: string }> = {
  station: { size: [8, 0.4, 6], colour: '#8c8f96' },
  tram_stop: { size: [0.12, 3, 0.12], colour: '#b8452f' },
  bus_stop: { size: [0.12, 3, 0.12], colour: '#2f6fb8' },
  street_sign: { size: [0.08, 2.4, 0.08], colour: '#5a5f66' },
};
/** A surface station's marker is a canopy this high (m) on posts: its node is on the track, and is walked through. */
const CANOPY_AT = 3.2, CANOPY_POST = 0.2;
/** Half the drawn width (m) of a railway or tram line. */
const HALF_LINE = { rail: 1.2, tram: 0.7 } as const;

/**
 * A station canopy's heading (along its track, from +x towards +y) and its posts, in its own axes. Each corner's post
 * moves along the canopy's edge to the nearest spot clear of every line and road drawn; a corner with none has no post.
 */
export function canopy(scene: Pick<Scene, 'roads' | 'lines'>, at: Vec2, w: number, d: number): { heading: number; posts: Vec2[] } {
  let heading = 0, best = Infinity;
  for (const l of scene.lines) {
    if (l.kind !== 'rail') continue;
    for (let i = 1; i < l.pts.length; i++) {
      const gap = projectToPolyline([l.pts[i - 1], l.pts[i]], at).dist;
      if (gap < best - 1e-9) { best = gap; heading = Math.atan2(l.pts[i].y - l.pts[i - 1].y, l.pts[i].x - l.pts[i - 1].x); }
    }
  }
  const c = Math.cos(heading), s = Math.sin(heading);
  const room = CANOPY_POST; // the post's own half diagonal, and a little more
  const near = [
    ...scene.lines.map((l) => ({ pts: l.pts, r: HALF_LINE[l.kind] + room })),
    ...scene.roads.map((e) => ({ pts: e.pts, r: e.width / 2 + e.pavement + room })),
  ].filter((o) => projectToPolyline(o.pts, at).dist < o.r + w);
  const clear = (q: Vec2): boolean => {
    const p = { x: at.x + q.x * c - q.y * s, y: at.y + q.x * s + q.y * c };
    return near.every((o) => projectToPolyline(o.pts, p).dist >= o.r);
  };
  const hw = (w - CANOPY_POST) / 2, hd = (d - CANOPY_POST) / 2;
  const posts: Vec2[] = [];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    for (let off = 0; off <= hw; off += 0.25) {
      const spots = [{ x: sx * (hw - off), y: sy * hd }];
      if (off > 0 && off <= hd) spots.push({ x: sx * hw, y: sy * (hd - off) });
      const spot = spots.find(clear);
      if (!spot) continue;
      if (!posts.some((q) => Math.hypot(q.x - spot.x, q.y - spot.y) < 1)) posts.push(spot);
      break;
    }
  }
  return { heading, posts };
}

/**
 * `kit` holds the materials and textures; without one the scene makes its own, which goes when the scene is disposed.
 */
export function sceneToObject(THREE: Three, scene: Scene, kit?: Kit): ThreeNs.Group {
  const own = kit ? null : makeKit(THREE);
  const mats = kit ?? own!;
  const hold = mats.hold();
  const root = new THREE.Group();
  root.userData = { centre: scene.centre, radius: scene.radius, release: own ? own.dispose : hold.release };
  const origin = { x: Math.floor(scene.centre.x / UV_ORIGIN) * UV_ORIGIN, y: Math.floor(scene.centre.y / UV_ORIGIN) * UV_ORIGIN };
  const sq: Square = { x0: scene.centre.x - scene.radius, y0: scene.centre.y - scene.radius, x1: scene.centre.x + scene.radius, y1: scene.centre.y + scene.radius };

  // ground
  {
    const { x0, y0, step, n, z } = scene.ground;
    const b = new Builder();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) b.vert(x0 + i * step, y0 + j * step, z[j * n + i], x0 + i * step - origin.x, y0 + j * step - origin.y);
    for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i;
      b.quad(0, a, a + 1, a + n + 1, a + n);
    }
    const m = new THREE.Mesh(b.build(THREE), mats.plain('#6f8f4e', { surface: 'grass' }));
    m.userData = { kind: 'ground' };
    root.add(m);
  }

  // water, flat at its level
  for (const w of scene.water) {
    const b = new Builder();
    flatPolygon(THREE, b, 0, w.polygon, w.level, origin);
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), mats.plain('#3d6f9e'));
    m.userData = { kind: 'water', id: w.id, level: w.level };
    root.add(m);
  }

  // roads: carriageways, pavements, kerbs, centre lines and bridge decks, merged into one mesh each
  {
    const road = new Builder();
    const pave = new Builder();
    const path = new Builder();
    const deck = new Builder();
    const kerbs = new Builder();
    const lines = new Builder();
    const covered = carriageways(scene.roads);
    const trams = scene.lines.filter((l) => l.kind === 'tram');
    for (const [index, r] of scene.roads.entries()) {
      const hidden = (p: Vec2, within?: number): boolean => covered(p, index, within);
      // a pavement stops where it would lie over another street's carriageway
      const cut = r.bridge ? undefined : hidden;
      const half = r.width / 2, out = half + r.pavement;
      const edge = r.edgeZ ?? { left: r.z, right: r.z }, kerb = r.kerbZ ?? { left: r.z, right: r.z };
      // across the carriageway: right edge, centre, left edge, so that it follows the ground
      const to = r.bridge ? deck : r.cls === 'footpath' ? path : road;
      ribbon(to, 0, r.pts, sq, -half, edge.right, 0, r.z, ROAD_LIFT);
      ribbon(to, 0, r.pts, sq, 0, r.z, half, edge.left, ROAD_LIFT);
      if (r.pavement > 0) {
        ribbon(pave, 0, r.pts, sq, half, edge.left, out, kerb.left, PAVEMENT_LIFT, cut);
        ribbon(pave, 0, r.pts, sq, -out, kerb.right, -half, edge.right, PAVEMENT_LIFT, cut);
        // the kerb: a face up from the carriageway's edge and a strip on top, going where the pavement beside it goes
        const lip = Math.min(KERB_TOP, r.pavement), t = lip / r.pavement;
        for (const [side, e, k] of [[1, edge.left, kerb.left], [-1, edge.right, kerb.right]] as const) {
          const inner = e.map((z, i) => z + (k[i] - z) * t);
          ribbon(kerbs, 0, r.pts, sq, side * half, e, side * half, e, ROAD_LIFT, cut, KERB_RISE);
          ribbon(kerbs, 0, r.pts, sq, side * half, e, side * (half + lip), inner, PAVEMENT_LIFT + 0.004, cut);
        }
      }
      if (r.cls === 'main') {
        const crossed = r.bridge ? undefined : unjoined(scene.roads, r);
        // no line under a tram track down the middle of the road
        const tracked = (p: Vec2, within = 0): boolean => trams.some((l) => projectToPolyline(l.pts, p).dist < HALF_LINE.tram + within);
        centreLine(lines, r, sq, crossingGaps(scene.roads, r), (p, within) => tracked(p, within) || (crossed?.(p, within) ?? false));
      }
    }
    for (const [bld, colour, part, surface, offset] of [
      [road, '#4b4d52', 'carriageway', 'tarmac', 2], [path, '#b9ad94', 'footpath', 'gravel', 2], [pave, '#a7a49b', 'pavement', 'paving', 2],
      [deck, '#5d5f64', 'bridge', 'tarmac', 2], [kerbs, '#bfbcb2', 'kerb', undefined, 3], [lines, '#d9d8d0', 'centreline', undefined, 4],
    ] as const) {
      if (bld.empty) continue;
      const m = new THREE.Mesh(bld.build(THREE), mats.plain(colour, { offset, surface }));
      m.userData = { kind: 'road', part };
      root.add(m);
    }
  }

  // rail and tram lines
  for (const kind of ['rail', 'tram'] as const) {
    const b = new Builder();
    for (const l of scene.lines) if (l.kind === kind) ribbon(b, 0, l.pts, sq, -HALF_LINE[kind], l.z, HALF_LINE[kind], l.z, 0.14);
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), mats.plain(kind === 'rail' ? '#6b5a4a' : '#7a7d82', { offset: 2 }));
    m.userData = { kind: 'line', line: kind };
    root.add(m);
  }

  // buildings
  for (const bd of scene.buildings) for (const m of buildingMesh(THREE, mats, hold, bd)) root.add(m);

  // markers: a post (or a canopy for a station) at the stated x, y, with the text kept in userData and drawn as a sprite in the browser
  const geos = new Map<string, ThreeNs.BufferGeometry>();
  for (const mk of scene.markers) {
    // an underground station's entrance is its building, with its sign: a marker box would stand in the doorway
    if (mk.entrance) {
      const o = new THREE.Object3D();
      o.position.set(mk.at.x, mk.z, mk.at.y);
      o.userData = { kind: 'marker', marker: mk.kind, text: mk.text };
      root.add(o);
      continue;
    }
    const spec = MARKER[mk.kind];
    let geo = geos.get(mk.kind);
    if (!geo) { geo = new THREE.BoxGeometry(...spec.size); geos.set(mk.kind, geo); }
    const m = new THREE.Mesh(geo, mats.plain(spec.colour));
    m.position.set(mk.at.x, mk.z + (mk.kind === 'station' ? CANOPY_AT : 0) + spec.size[1] / 2, mk.at.y);
    m.userData = { kind: 'marker', marker: mk.kind, text: mk.text };
    if (mk.kind === 'station') {
      let post = geos.get('canopy_post');
      if (!post) { post = new THREE.BoxGeometry(CANOPY_POST, CANOPY_AT, CANOPY_POST); geos.set('canopy_post', post); }
      const [w, h, d] = spec.size;
      const { heading, posts } = canopy(scene, mk.at, w, d);
      m.rotation.y = -heading;
      for (const q of posts) {
        const leg = new THREE.Mesh(post, mats.plain(spec.colour));
        leg.position.set(q.x, -(h + CANOPY_AT) / 2, q.y);
        leg.userData = { kind: 'marker' };
        m.add(leg);
      }
    }
    const label = hold.sprite(mk.text);
    if (label) {
      const sp = new THREE.Sprite(label);
      sp.scale.set(4, 1, 1);
      sp.position.set(0, spec.size[1] / 2 + 0.8, 0);
      sp.userData = { kind: 'marker', text: mk.text };
      m.add(sp);
    }
    root.add(m);
  }
  return root;
}

/**
 * Frees what `sceneToObject` made for this scene: every geometry, and the materials and textures that nothing else
 * holds. A kit's shared ones stay until the kit goes; a scene that made its own kit takes it along.
 * Call it on the old scene before showing a new one, or the GPU fills up a little on every step.
 */
export function disposeObject(root: ThreeNs.Object3D): void {
  const geos = new Set<{ dispose(): void }>(), mats = new Set<ThreeNs.Material>(), texs = new Set<ThreeNs.Texture>();
  root.traverse((o) => {
    const m = o as ThreeNs.Mesh;
    if (m.geometry) geos.add(m.geometry);
    const list = m.material === undefined ? [] : Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of list) {
      if (mat.userData.kit) continue;
      mats.add(mat);
      for (const v of Object.values(mat)) if (v && typeof v === 'object' && (v as { isTexture?: boolean }).isTexture && !(v as ThreeNs.Texture).userData.kit) texs.add(v as ThreeNs.Texture);
    }
  });
  for (const g of geos) g.dispose();
  for (const t of texs) t.dispose();
  for (const mt of mats) mt.dispose();
  (root.userData.release as (() => void) | undefined)?.();
}
