import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { datan2, dcos, dsin } from '../core/dmath';
import { hashNumbers } from '../core/hash';
import { dist, polylineLength, pointAtChainage, segIntersect, simplify } from '../core/geom';
import type { Vec2, BBox } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import { heightAt } from './terrain';
import type { RoadGraph } from './roadgraph';
import type { District, RoadClass, Terrain } from '../model/types';

const PI = 3.141592653589793;
const DEG = PI / 180;
const LOCAL_W = 9;
const LANE_W = 5;
/** Endpoint snap for local streets (m). */
const SNAP = 15;
/** No street edge shorter than this survives (m). */
const MIN_EDGE = 15;
/** Dead-end stubs and loose components shorter than this are dropped (m). */
const FRAGMENT = 40;
/** Planned streets keep this far from roads that existed before their district was laid (m). */
const CLEAR = 20;
/** Barrier raster cell (m) and dilation (cells): planned streets stay >= 20 m from water and rail. */
const BCELL = 5;
const BDILATE = 4;
/** Mask sampling step along planned polylines (m). */
const SAMPLE = 5;
/** District raster cell (m), as in districts.ts. */
const DCELL = 50;
/** Rail corridor runs along a link road: the one allowed run is at most this long (m), as for main-road rail bridges. */
const RAIL_BRIDGE_MAX = 80;
/** Bridge spans extend this far beyond the corridor (m). */
const RAIL_ABUT = 4;
/** Link roads joining stray components: search radii (m), tried in turn. */
const LINK_MAX = [600, 1200];
/** Link candidates per stray: the LINK_NEAREST nearest node pairs, then LINK_PER_DIRECTION more in each of 8 directions. */
const LINK_NEAREST = 40;
const LINK_PER_DIRECTION = 5;
/**
 * Motorway corridor half-width (m) in the barrier raster: 12 m carriageway plus a margin, more
 * than the 15 m endpoint snap, so no street end can snap onto a motorway node or edge.
 */
const MOTORWAY_R = 18;
/** A link passing under a motorway crosses it within ~35 deg of square (sine of the crossing angle). */
const MOTORWAY_UNDER_SIN = 0.8;

type Mask = (x: number, y: number) => boolean;

interface Ctx {
  g: RoadGraph;
  t: Terrain;
  size: number;
  districtAt(x: number, y: number): number;
  /** Water, rail or motorway corridor, dilated by 20 m (and everything off the map). */
  blocked(x: number, y: number): boolean;
  /** Water, rail or motorway corridor, undilated. */
  barrier(x: number, y: number): boolean;
  water(x: number, y: number): boolean;
  rail(x: number, y: number): boolean;
  motorway(x: number, y: number): boolean;
  /** Points where a local link passes under a motorway (the only street/motorway crossings). */
  underpasses: Vec2[];
}

/** Lattice parameters for grid-like district types. */
interface LatticeSpec { a: number; b: number; wobble: number; lanes: number; minRay: number }

const LATTICE: Partial<Record<District['type'], LatticeSpec>> = {
  tenement: { a: 140, b: 90, wobble: 0, lanes: 0.5, minRay: 20 },
  terrace: { a: 220, b: 70, wobble: 3, lanes: 0.5, minRay: 20 },
  industrial: { a: 250, b: 250, wobble: 0, lanes: 0, minRay: 100 },
  docks: { a: 250, b: 250, wobble: 0, lanes: 0, minRay: 100 },
  business_park: { a: 250, b: 250, wobble: 0, lanes: 0, minRay: 100 },
};

const box2 = (a: Vec2, b: Vec2, pad: number): BBox => ({
  minX: Math.min(a.x, b.x) - pad, minY: Math.min(a.y, b.y) - pad,
  maxX: Math.max(a.x, b.x) + pad, maxY: Math.max(a.y, b.y) + pad,
});

function segPointDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  let k = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  k = k < 0 ? 0 : k > 1 ? 1 : k;
  const ex = p.x - (a.x + dx * k), ey = p.y - (a.y + dy * k);
  return Math.sqrt(ex * ex + ey * ey);
}

function segSegDist(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  if (segIntersect(a, b, c, d)) return 0;
  return Math.min(segPointDist(a, c, d), segPointDist(b, c, d), segPointDist(c, a, b), segPointDist(d, a, b));
}

/** Motorway corridor raster at BCELL: cells within MOTORWAY_R (+ half a cell diagonal) of a motorway edge. */
function motorwayRaster(g: RoadGraph, size: number): { mask: Uint8Array; n: number } {
  const n = Math.ceil(size / BCELL);
  const mask = new Uint8Array(n * n);
  const rr = MOTORWAY_R + BCELL * 0.71, r2 = rr * rr;
  for (const e of g.edges) {
    if (e.cls !== 'motorway' || g.isRemoved(e.id)) continue;
    for (let k = 1; k < e.pts.length; k++) {
      const a = e.pts[k - 1], b = e.pts[k];
      const i0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - rr) / BCELL)), i1 = Math.min(n - 1, Math.floor((Math.max(a.x, b.x) + rr) / BCELL));
      const j0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - rr) / BCELL)), j1 = Math.min(n - 1, Math.floor((Math.max(a.y, b.y) + rr) / BCELL));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          if (mask[j * n + i]) continue;
          const p = { x: (i + 0.5) * BCELL, y: (j + 0.5) * BCELL };
          const d = segPointDist(p, a, b);
          if (d * d <= r2) mask[j * n + i] = 1;
        }
      }
    }
  }
  return { mask, n };
}

/** Barrier rasters: raw (water, rail or motorway) and dilated by BDILATE cells (square), both at BCELL. */
function barrierRasters(size: number, isWater: Mask, corridor: Mask, motor: Uint8Array): { raw: Uint8Array; dil: Uint8Array; n: number } {
  const n = Math.ceil(size / BCELL);
  const raw = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    const y = (j + 0.5) * BCELL;
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) * BCELL;
      if (motor[j * n + i] || isWater(x, y) || corridor(x, y)) raw[j * n + i] = 1;
    }
  }
  const R = BDILATE;
  const tmp = new Uint8Array(n * n);
  for (let j = 0; j < n; j++) {
    const row = j * n;
    let cnt = 0;
    for (let i = 0; i < Math.min(n, R); i++) cnt += raw[row + i];
    for (let i = 0; i < n; i++) {
      if (i + R < n) cnt += raw[row + i + R];
      if (i - R - 1 >= 0) cnt -= raw[row + i - R - 1];
      tmp[row + i] = cnt > 0 ? 1 : 0;
    }
  }
  const dil = new Uint8Array(n * n);
  for (let i = 0; i < n; i++) {
    let cnt = 0;
    for (let j = 0; j < Math.min(n, R); j++) cnt += tmp[j * n + i];
    for (let j = 0; j < n; j++) {
      if (j + R < n) cnt += tmp[(j + R) * n + i];
      if (j - R - 1 >= 0) cnt -= tmp[(j - R - 1) * n + i];
      dil[j * n + i] = cnt > 0 ? 1 : 0;
    }
  }
  return { raw, dil, n };
}

/** Cosine of the turn between segments a-b and b-c (1 = straight on, -1 = straight back). */
function turnCos(a: Vec2, b: Vec2, c: Vec2): number {
  const l1 = dist(a, b), l2 = dist(b, c);
  if (l1 === 0 || l2 === 0) return 1;
  return ((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)) / (l1 * l2);
}

/**
 * A polyline addPolyline can take: no turn sharper than 120 deg and no two non-adjacent
 * segments within 1 m of each other (addPolyline does not split self-intersections).
 */
function simpleLine(pts: Vec2[]): boolean {
  for (let i = 1; i + 1 < pts.length; i++) if (turnCos(pts[i - 1], pts[i], pts[i + 1]) < -0.5) return false;
  for (let i = 1; i < pts.length; i++) {
    for (let j = i + 2; j < pts.length; j++) {
      if (i === 1 && j === pts.length - 1 && dist(pts[0], pts[pts.length - 1]) < 1e-9) continue; // closed ring
      if (segSegDist(pts[i - 1], pts[i], pts[j - 1], pts[j]) < 1) return false;
    }
  }
  return true;
}

/** Add a planned street polyline if it is simple; returns false if skipped. */
function addLine(g: RoadGraph, pts: Vec2[], cls: RoadClass = 'local'): boolean {
  if (pts.length < 2 || !simpleLine(pts)) return false;
  g.addPolyline(pts, cls, cls === 'lane' ? LANE_W : LOCAL_W, { snap: SNAP });
  return true;
}

/** True if every SAMPLE-step point of a-b (ends included) passes ok. */
function segOk(a: Vec2, b: Vec2, ok: Mask, step = SAMPLE): boolean {
  const n = Math.max(1, Math.ceil(dist(a, b) / step));
  for (let i = 0; i <= n; i++) if (!ok(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n)) return false;
  return true;
}

/** Distance from segment a-b to the nearest live graph edge, capped at r (returns r if none closer). */
function clearance(g: RoadGraph, a: Vec2, b: Vec2, r: number): number {
  let best = r;
  for (const eid of g.edgesIn(box2(a, b, r))) {
    const pts = g.edges[eid].pts;
    for (let k = 1; k < pts.length; k++) {
      const c = pts[k - 1], d = pts[k];
      if (Math.max(c.x, d.x) < Math.min(a.x, b.x) - r || Math.min(c.x, d.x) > Math.max(a.x, b.x) + r ||
          Math.max(c.y, d.y) < Math.min(a.y, b.y) - r || Math.min(c.y, d.y) > Math.max(a.y, b.y) + r) continue;
      const dd = segSegDist(a, b, c, d);
      if (dd < best) { best = dd; if (best === 0) return 0; }
    }
  }
  return best;
}

/**
 * True if segment a-b runs along an existing edge: some edge segment within 2 m of it is within
 * ~6 deg of parallel and they overlap by more than 1 m when projected onto a-b. addPolyline does
 * not merge collinear overlaps, so such segments must not be added.
 */
function runsAlong(g: RoadGraph, a: Vec2, b: Vec2): boolean {
  const L = dist(a, b);
  if (L === 0) return false;
  const ux = (b.x - a.x) / L, uy = (b.y - a.y) / L;
  for (const eid of g.edgesIn(box2(a, b, 2))) {
    const pts = g.edges[eid].pts;
    for (let k = 1; k < pts.length; k++) {
      const c = pts[k - 1], d = pts[k];
      const l = dist(c, d);
      if (l === 0 || Math.abs(ux * (d.y - c.y) - uy * (d.x - c.x)) / l > 0.1) continue;
      if (segSegDist(a, b, c, d) > 2) continue;
      const s0 = (c.x - a.x) * ux + (c.y - a.y) * uy, s1 = (d.x - a.x) * ux + (d.y - a.y) * uy;
      if (Math.min(L, Math.max(s0, s1)) - Math.max(0, Math.min(s0, s1)) > 1) return true;
    }
  }
  return false;
}

/**
 * Cast a ray from p along unit dir up to maxLen; return the first hit on a live non-bridge edge
 * at least minLen away (hits under 1 m are the ray's own start), if the path is barrier-free
 * (and clear of the dilated barrier except near the hit) and the hit is not at a shallow angle.
 */
function castRay(ctx: Ctx, p: Vec2, dir: Vec2, maxLen: number, minLen: number): Vec2 | null {
  const q = { x: p.x + dir.x * maxLen, y: p.y + dir.y * maxLen };
  let bestT = Infinity, bestSin = 0, bestBridge = false;
  for (const eid of ctx.g.edgesIn(box2(p, q, 1))) {
    const e = ctx.g.edges[eid];
    for (let k = 1; k < e.pts.length; k++) {
      const c = e.pts[k - 1], d = e.pts[k];
      const hit = segIntersect(p, q, c, d);
      if (!hit || hit.t * maxLen < 1 || hit.t >= bestT) continue;
      const l = dist(c, d);
      bestT = hit.t;
      bestSin = l === 0 ? 0 : Math.abs(dir.x * (d.y - c.y) - dir.y * (d.x - c.x)) / l;
      bestBridge = e.bridge;
    }
  }
  if (bestT === Infinity || bestBridge || bestSin < 0.42) return null;
  const L = bestT * maxLen;
  if (L < minLen) return null;
  const hit = { x: p.x + dir.x * L, y: p.y + dir.y * L };
  if (runsAlong(ctx.g, p, hit)) return null;
  const n = Math.max(1, Math.ceil(L / 2));
  for (let i = 0; i <= n; i++) {
    const s = (L * i) / n;
    const x = p.x + dir.x * s, y = p.y + dir.y * s;
    if (ctx.barrier(x, y)) return null;
    if (L - s > CLEAR + 5 && ctx.blocked(x, y)) return null;
  }
  return hit;
}

function addRay(ctx: Ctx, p: Vec2, dir: Vec2, maxLen: number, minLen: number): boolean {
  const hit = castRay(ctx, p, dir, maxLen, minLen);
  if (!hit) return false;
  return ctx.g.addPolyline([p, hit], 'local', LOCAL_W, { snap: SNAP }).length > 0;
}

/** Deepest cell of a district (farthest from its raster boundary), as a point. */
function pole(ctx: Ctx, d: District): Vec2 {
  const W = Math.ceil(ctx.size / DCELL);
  const inD = new Set<number>(d.cells);
  const depth = new Map<number, number>();
  let frontier: number[] = [];
  for (const c of d.cells) {
    const x = c % W, y = (c - x) / W;
    const edge = x === 0 || y === 0 || x === W - 1 || y === W - 1 ||
      !inD.has(c - 1) || !inD.has(c + 1) || !inD.has(c - W) || !inD.has(c + W);
    if (edge) { depth.set(c, 0); frontier.push(c); }
  }
  let k = 0;
  while (frontier.length) {
    k++;
    const next: number[] = [];
    for (const c of frontier) {
      for (const nb of [c - W, c - 1, c + 1, c + W]) {
        if (inD.has(nb) && !depth.has(nb)) { depth.set(nb, k); next.push(nb); }
      }
    }
    frontier = next;
  }
  let best = d.cells[0], bd = -1;
  for (const c of d.cells) {
    const x = ((c % W) + 0.5) * DCELL, y = (Math.floor(c / W) + 0.5) * DCELL;
    const dd = depth.get(c) ?? 0;
    if (dd > bd && !ctx.blocked(x, y)) { bd = dd; best = c; }
  }
  return { x: ((best % W) + 0.5) * DCELL, y: (Math.floor(best / W) + 0.5) * DCELL };
}

function districtBox(ctx: Ctx, d: District): BBox {
  const W = Math.ceil(ctx.size / DCELL);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of d.cells) {
    const x = c % W, y = Math.floor(c / W);
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  return { minX: x0 * DCELL, minY: y0 * DCELL, maxX: (x1 + 1) * DCELL, maxY: (y1 + 1) * DCELL };
}

/** Grid bearing (radians, mod 90 deg) fitted to the main roads around the district. */
function gridAngle(ctx: Ctx, bb: BBox, rng: Rng): number {
  for (const [classes, pad] of [[['main', 'motorway'], 200], [['main', 'motorway', 'local'], 600]] as [RoadClass[], number][]) {
    let C = 0, S = 0, tot = 0;
    const box = { minX: bb.minX - pad, minY: bb.minY - pad, maxX: bb.maxX + pad, maxY: bb.maxY + pad };
    for (const eid of ctx.g.edgesIn(box)) {
      const e = ctx.g.edges[eid];
      if (!classes.includes(e.cls)) continue;
      for (let k = 1; k < e.pts.length; k++) {
        const a = e.pts[k - 1], b = e.pts[k];
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        if (mx < box.minX || mx > box.maxX || my < box.minY || my > box.maxY) continue;
        const l = dist(a, b);
        if (l === 0) continue;
        const th = datan2(b.y - a.y, b.x - a.x);
        C += l * dcos(4 * th);
        S += l * dsin(4 * th);
        tot += l;
      }
    }
    if (tot >= 100 && (C !== 0 || S !== 0)) return datan2(S, C) / 4;
  }
  return rng.range(0, PI / 2);
}

/** Tenement, terrace and business grids: lattice edges inside the mask, back lanes, rays to the boundary roads. */
function layLattice(ctx: Ctx, d: District, spec: LatticeSpec, rng: Rng, dseed: number, mask: Mask): void {
  const g = ctx.g;
  const bb = districtBox(ctx, d);
  const th = gridAngle(ctx, bb, rng);
  const u = { x: dcos(th), y: dsin(th) }, v = { x: -u.y, y: u.x };
  const o = pole(ctx, d);
  const A = spec.a, B = spec.b;
  const proj = (p: Vec2): [number, number] => [(p.x - o.x) * u.x + (p.y - o.y) * u.y, (p.x - o.x) * v.x + (p.y - o.y) * v.y];
  let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const p of [{ x: bb.minX, y: bb.minY }, { x: bb.maxX, y: bb.minY }, { x: bb.minX, y: bb.maxY }, { x: bb.maxX, y: bb.maxY }]) {
    const [pu, pv] = proj(p);
    u0 = Math.min(u0, pu); u1 = Math.max(u1, pu); v0 = Math.min(v0, pv); v1 = Math.max(v1, pv);
  }
  const ou = rng.range(0, A), ov = rng.range(0, B);
  const i0 = Math.floor((u0 - ou) / A) - 1, i1 = Math.ceil((u1 - ou) / A) + 1;
  const j0 = Math.floor((v0 - ov) / B) - 1, j1 = Math.ceil((v1 - ov) / B) + 1;
  const ni = i1 - i0 + 1, nj = j1 - j0 + 1;
  // wobble: node offsets across the long streets bound each long edge to +-wobble degrees
  const wob = spec.wobble ? (A / 2) * (dsin(spec.wobble * DEG) / dcos(spec.wobble * DEG)) : 0;
  const pos: (Vec2 | null)[] = new Array(ni * nj).fill(null);
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      const jit = wob ? (hashNumbers([i + i0, j + j0], dseed) / 4294967296 * 2 - 1) * wob : 0;
      const a = ou + (i + i0) * A, b = ov + (j + j0) * B + jit;
      const p = { x: o.x + u.x * a + v.x * b, y: o.y + u.y * a + v.y * b };
      if (mask(p.x, p.y) && clearance(g, p, p, CLEAR) >= CLEAR) pos[j * ni + i] = p;
    }
  }
  const edgeOk = (p: Vec2 | null, q: Vec2 | null): boolean =>
    !!p && !!q && segOk(p, q, mask) && clearance(g, p, q, CLEAR) >= CLEAR;
  const eu = new Uint8Array(ni * nj), ev = new Uint8Array(ni * nj); // edge (i,j)->(i+1,j) / (i,j)->(i,j+1)
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      const p = pos[j * ni + i];
      if (!p) continue;
      if (i + 1 < ni && edgeOk(p, pos[j * ni + i + 1])) eu[j * ni + i] = 1;
      if (j + 1 < nj && edgeOk(p, pos[(j + 1) * ni + i])) ev[j * ni + i] = 1;
    }
  }
  // Lanes are planned against the pre-district graph too.
  const lanes: [Vec2, Vec2][] = [];
  if (spec.lanes > 0) {
    for (let j = 0; j + 1 < nj; j++) {
      for (let i = 0; i + 1 < ni; i++) {
        const k = j * ni + i;
        if (!eu[k] || !eu[k + ni] || !ev[k] || !ev[k + 1]) continue;
        if (!rng.chance(spec.lanes)) continue;
        const p00 = pos[k]!, p01 = pos[k + ni]!, p10 = pos[k + 1]!, p11 = pos[k + ni + 1]!;
        const m0 = { x: (p00.x + p01.x) / 2, y: (p00.y + p01.y) / 2 };
        const m1 = { x: (p10.x + p11.x) / 2, y: (p10.y + p11.y) / 2 };
        if (segOk(m0, m1, mask) && clearance(g, m0, m1, CLEAR) >= CLEAR) lanes.push([m0, m1]);
      }
    }
  }
  // Rows then columns, as runs of consecutive accepted edges.
  for (let j = 0; j < nj; j++) {
    let run: Vec2[] = [];
    for (let i = 0; i < ni; i++) {
      const k = j * ni + i;
      if (eu[k]) { if (!run.length) run.push(pos[k]!); run.push(pos[k + 1]!); }
      else if (run.length) { addLine(g, run); run = []; }
    }
    if (run.length) addLine(g, run);
  }
  for (let i = 0; i < ni; i++) {
    let run: Vec2[] = [];
    for (let j = 0; j < nj; j++) {
      const k = j * ni + i;
      if (ev[k]) { if (!run.length) run.push(pos[k]!); run.push(pos[k + ni]!); }
      else if (run.length) { addLine(g, run); run = []; }
    }
    if (run.length) addLine(g, run);
  }
  for (const [m0, m1] of lanes) addLine(g, [m0, m1], 'lane');
  // Rays out of the lattice where a lattice edge is missing.
  const dirs: [Vec2, number][] = [[u, A], [{ x: -u.x, y: -u.y }, A], [v, B], [{ x: -v.x, y: -v.y }, B]];
  for (let j = 0; j < nj; j++) {
    for (let i = 0; i < ni; i++) {
      const k = j * ni + i;
      const p = pos[k];
      if (!p) continue;
      const has = [i + 1 < ni && eu[k], i > 0 && eu[k - 1], j + 1 < nj && ev[k], j > 0 && ev[k - ni]];
      if (!has.some(Boolean)) continue;
      dirs.forEach(([dir, len], q) => {
        if (!has[q]) addRay(ctx, p, dir, len, spec.minRay);
      });
    }
  }
}

/** Planned-point index for clearance between streets planned within one district. */
class Planned {
  readonly pts: { x: number; y: number; line: number }[] = [];
  private readonly grid: SpatialGrid<number>;
  constructor(size: number) { this.grid = new SpatialGrid<number>(size, 50); }
  add(p: Vec2, line: number): void {
    this.grid.insert(this.pts.length, { minX: p.x, minY: p.y, maxX: p.x, maxY: p.y });
    this.pts.push({ x: p.x, y: p.y, line });
  }
  /** True if a planned point not accepted by skip lies within r of p. */
  near(p: Vec2, r: number, skip: (line: number, q: Vec2) => boolean): boolean {
    for (const id of this.grid.query({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
      const q = this.pts[id];
      if (!skip(q.line, q) && dist(q, p) < r) return true;
    }
    return false;
  }
}

/** Villa: streamlines along the contours, 120 m apart, curving gently, with occasional cross streets. */
function layVilla(ctx: Ctx, d: District, rng: Rng, mask: Mask): void {
  const g = ctx.g, t = ctx.t;
  const SEP = 120, TEST = 60, STEP = 10, AMP = 25 * DEG, WAVE = 360;
  const W = Math.ceil(ctx.size / DCELL);
  const grad = (p: Vec2): Vec2 => {
    const h = t.cell;
    return {
      x: (heightAt(t, p.x + h, p.y) - heightAt(t, p.x - h, p.y)) / (2 * h),
      y: (heightAt(t, p.x, p.y + h) - heightAt(t, p.x, p.y - h)) / (2 * h),
    };
  };
  // Mean contour direction from the gradient structure tensor.
  let sxx = 0, syy = 0, sxy = 0;
  for (const c of d.cells) {
    const gr = grad({ x: ((c % W) + 0.5) * DCELL, y: (Math.floor(c / W) + 0.5) * DCELL });
    sxx += gr.x * gr.x; syy += gr.y * gr.y; sxy += gr.x * gr.y;
  }
  const gth = (sxx === syy && sxy === 0) ? rng.range(0, PI) : datan2(2 * sxy, sxx - syy) / 2;
  const c0 = { x: -dsin(gth), y: dcos(gth) }; // perpendicular to the main gradient
  const phase = rng.range(0, 2 * PI);
  const plan = new Planned(ctx.size);
  const lines: Vec2[][] = [];
  const trace = (seed: Vec2, id: number): Vec2[] => {
    const halves: Vec2[][] = [];
    for (const sgn of [1, -1]) {
      const out: Vec2[] = [];
      let p = seed;
      let prev = { x: c0.x * sgn, y: c0.y * sgn };
      for (let k = 0; k < 400; k++) {
        const gr = grad(p);
        const gl = Math.sqrt(gr.x * gr.x + gr.y * gr.y);
        let dir = gl > 1e-4 ? { x: -gr.y / gl, y: gr.x / gl } : prev;
        if (dir.x * prev.x + dir.y * prev.y < 0) dir = { x: -dir.x, y: -dir.y };
        // contour heading blended with the previous one, then a gentle in-phase wave
        let bx = dir.x + prev.x, by = dir.y + prev.y;
        const bl = Math.sqrt(bx * bx + by * by) || 1;
        bx /= bl; by /= bl;
        const w = AMP * dsin((2 * PI * ((p.x - seed.x) * c0.x + (p.y - seed.y) * c0.y + (seed.x * c0.x + seed.y * c0.y))) / WAVE + phase);
        const cw = dcos(w), sw = dsin(w);
        const hd = { x: bx * cw - by * sw, y: bx * sw + by * cw };
        const q = { x: p.x + hd.x * STEP, y: p.y + hd.y * STEP };
        if (!mask(q.x, q.y) || clearance(g, q, q, CLEAR) < CLEAR) break;
        if (plan.near(q, TEST, (line) => line === id)) break;
        // own earlier points (a contour closing on itself)
        let self = false;
        for (let m = 0; m + 6 < out.length; m++) if (dist(out[m], q) < 40) { self = true; break; }
        if (!self) for (let m = 0; m < halves.length && !self; m++) for (const r of halves[m]) if (dist(r, q) < 40) { self = true; break; }
        if (self) break;
        out.push(q);
        prev = hd;
        p = q;
      }
      halves.push(out);
    }
    return [...halves[1].reverse(), seed, ...halves[0]];
  };
  const cand = d.cells.slice().sort((a, b) => a - b).filter((c) => (c % W) % 2 === 0 && Math.floor(c / W) % 2 === 0);
  const pl = pole(ctx, d);
  const cp = (c: number): Vec2 => ({ x: ((c % W) + 0.5) * DCELL, y: (Math.floor(c / W) + 0.5) * DCELL });
  cand.sort((a, b) => dist(cp(a), pl) - dist(cp(b), pl) || a - b);
  for (const c of cand) {
    const s = cp(c);
    if (!mask(s.x, s.y) || clearance(g, s, s, CLEAR) < CLEAR || plan.near(s, SEP, () => false)) continue;
    const id = lines.length;
    const line = simplify(trace(s, id), 1);
    if (polylineLength(line) < 120 || !simpleLine(line)) continue;
    const L = polylineLength(line);
    for (let k = 0; k <= Math.ceil(L / STEP); k++) plan.add(pointAtChainage(line, Math.min(L, k * STEP)).pt, id);
    lines.push(line);
  }
  for (const line of lines) addLine(g, line);
  // Cross streets every ~300 m (alternating sides), end extensions.
  for (const line of lines) {
    const L = polylineLength(line);
    let side = rng.chance(0.5) ? 1 : -1;
    for (let s = rng.range(100, 250); s < L - 60; s += rng.range(260, 360)) {
      const { pt, dir } = pointAtChainage(line, s);
      const n = { x: -dir.y * side, y: dir.x * side };
      if (!addRay(ctx, pt, n, 220, 40)) addRay(ctx, pt, { x: -n.x, y: -n.y }, 220, 40);
      side = -side;
    }
    const a = line[0], a1 = line[1], b = line[line.length - 1], b1 = line[line.length - 2];
    const la = dist(a, a1), lb = dist(b, b1);
    if (la > 0) addRay(ctx, a, { x: (a.x - a1.x) / la, y: (a.y - a1.y) / la }, 150, 20);
    if (lb > 0) addRay(ctx, b, { x: (b.x - b1.x) / lb, y: (b.y - b1.y) / lb }, 150, 20);
  }
}

/** Scheme: ring loops round the district's deepest point (90 m in from its edge, then every 200 m), crescents off them, spokes out. */
function layScheme(ctx: Ctx, d: District, rng: Rng, mask: Mask): void {
  const g = ctx.g;
  const K = 48;
  const p0 = pole(ctx, d);
  const dirs: Vec2[] = [];
  for (let k = 0; k < K; k++) dirs.push({ x: dcos((2 * PI * k) / K), y: dsin((2 * PI * k) / K) });
  const free = (x: number, y: number): boolean => mask(x, y) && clearance(g, { x, y }, { x, y }, CLEAR) >= CLEAR;
  const r = dirs.map((dv) => {
    let s = 0;
    while (s < 3000 && free(p0.x + dv.x * (s + 10), p0.y + dv.y * (s + 10))) s += 10;
    return s;
  });
  const rs = r.map((_, k) => {
    let m = Infinity;
    for (let q = -2; q <= 2; q++) m = Math.min(m, r[(k + q + K) % K]);
    return m;
  });
  const plan = new Planned(ctx.size);
  const rings: Vec2[][] = []; // valid runs, each an open polyline (or closed when start === end)
  let lineId = 0;
  // Ring k runs RING_IN + k * RING_GAP inside the (smoothed) reach of the district from its pole.
  const RING_IN = 90, RING_GAP = 200;
  const ringPt = (k: number, c: number): Vec2 | null => {
    const rad = rs[k] - c;
    return rad >= 60 ? { x: p0.x + dirs[k].x * rad, y: p0.y + dirs[k].y * rad } : null;
  };
  const fit = (c: number): Vec2[][] => {
    const pts = dirs.map((_, k) => ringPt(k, c));
    const ok = pts.map((p, k) => {
      const q = pts[(k + 1) % K], o = pts[(k + K - 1) % K], r2 = pts[(k + 2) % K];
      return !!p && !!q && dist(p, q) > 1 && (!o || turnCos(o, p, q) > 0.5) && (!r2 || turnCos(p, q, r2) > 0.5) && segOk(p, q, mask) && clearance(g, p, q, CLEAR) >= CLEAR &&
        !plan.near(p, 60, () => false) && !plan.near(q, 60, () => false);
    });
    if (ok.every(Boolean)) return [(pts as Vec2[]).concat([pts[0]!])];
    const runs: Vec2[][] = [];
    const startK = ok.indexOf(false);
    let run: Vec2[] = [];
    for (let m = 1; m <= K; m++) {
      const k = (startK + m) % K;
      if (ok[k]) { if (!run.length) run.push(pts[k]!); run.push(pts[(k + 1) % K]!); }
      else if (run.length) { runs.push(run); run = []; }
    }
    if (run.length) runs.push(run);
    return runs.filter((rn) => polylineLength(rn) >= 300 && simpleLine(rn));
  };
  const insets: number[] = [];
  for (let c = RING_IN; c < 3000; c += RING_GAP) {
    if (!rs.some((v) => v - c >= 60)) break;
    const runs = fit(c);
    if (!runs.length) continue;
    for (const rn of runs) {
      for (const p of rn) plan.add(p, lineId);
      rings.push(rn);
      lineId++;
    }
    insets.push(c);
  }
  for (const rn of rings) {
    if (dist(rn[0], rn[rn.length - 1]) < 1e-9) {
      const h = Math.floor(rn.length / 2);
      addLine(g, rn.slice(0, h + 1));
      addLine(g, rn.slice(h));
    } else addLine(g, rn);
  }
  // Crescents hanging off the rings, alternately inward and outward.
  const crescents: Vec2[][] = [];
  rings.forEach((rn, host) => {
    const L = polylineLength(rn);
    let inward = rng.chance(0.5);
    for (let s = rng.range(40, 140); s + 170 < L; s += rng.range(250, 310)) {
      const span = rng.range(150, 190), depth = rng.range(60, 85);
      const pts: Vec2[] = [];
      let ok = true;
      for (let m = 0; m <= 8; m++) {
        const { pt, dir } = pointAtChainage(rn, s + (span * m) / 8);
        let n = { x: -dir.y, y: dir.x };
        if ((n.x * (p0.x - pt.x) + n.y * (p0.y - pt.y) > 0) !== inward) n = { x: -n.x, y: -n.y };
        const off = depth * dsin((PI * m) / 8);
        const q = { x: pt.x + n.x * off, y: pt.y + n.y * off };
        if (m > 0 && m < 8 && (!free(q.x, q.y) || plan.near(q, 40, (line) => line === host))) { ok = false; break; }
        pts.push(q);
      }
      for (let m = 1; ok && m < pts.length; m++) if (!segOk(pts[m - 1], pts[m], mask)) ok = false;
      if (ok && !simpleLine(pts)) ok = false;
      if (ok) {
        for (const p of pts) plan.add(p, lineId);
        lineId++;
        crescents.push(pts);
      }
      inward = !inward;
    }
  });
  for (const c of crescents) addLine(g, c);
  // Spokes: rays outward from ring vertices (to the next ring out or the boundary roads).
  const a0 = rng.int(0, K - 1);
  for (let m = 0; m < 6; m++) {
    const k = (a0 + Math.round((m * K) / 6)) % K;
    for (const c of insets) {
      const p = ringPt(k, c);
      if (!p || (g.nearestNode(p, 0.5) < 0 && clearance(g, p, p, 0.5) > 0.01)) continue; // not on a laid ring
      addRay(ctx, p, dirs[k], c === insets[0] ? 400 : RING_GAP + 150, 20);
    }
  }
}

/** Estate: branching trees from 1-2 main-road access points, ending in cul-de-sacs 60-150 m long. */
function layEstate(ctx: Ctx, d: District, rng: Rng, mask: Mask): void {
  const g = ctx.g;
  const p0 = pole(ctx, d);
  const bb = districtBox(ctx, d);
  const id = d.id;
  // Access candidates along main roads (then any road) next to the district.
  type Acc = { p: Vec2; dir: Vec2 };
  const findAccess = (classes: RoadClass[]): Acc[] => {
    const out: Acc[] = [];
    for (const eid of g.edgesIn({ minX: bb.minX - 60, minY: bb.minY - 60, maxX: bb.maxX + 60, maxY: bb.maxY + 60 })) {
      const e = g.edges[eid];
      if (!classes.includes(e.cls) || e.bridge) continue;
      const L = polylineLength(e.pts);
      for (let s = 20; s < L - 20; s += 20) {
        const { pt, dir } = pointAtChainage(e.pts, s);
        for (const sg of [1, -1]) {
          const n = { x: -dir.y * sg, y: dir.x * sg };
          const q = { x: pt.x + n.x * (CLEAR + 15), y: pt.y + n.y * (CLEAR + 15) };
          if (ctx.districtAt(q.x, q.y) === id && mask(q.x, q.y) && segOk(pt, q, (x, y) => !ctx.barrier(x, y), 2)) out.push({ p: pt, dir: n });
        }
      }
    }
    return out;
  };
  // Main-road access first (nearest the deepest point first), then local streets of neighbours.
  const accMain = findAccess(['main']), accLocal = findAccess(['local']);
  const acc = accMain.concat(accLocal);
  // Access points in order of preference: nearest the district's deepest point first. A spine
  // that cannot grow 90 m is replaced by the next candidate; a second spine starts from the
  // candidates farthest (> 800 m) from the first one.
  const rank = (i: number): number => (i < accMain.length ? 0 : 1e9) + dist(acc[i].p, p0);
  const byNear = acc.map((_, i) => i).sort((a, b) => rank(a) - rank(b) || a - b);
  const want2 = d.area > 2.5e6 || rng.chance(0.5);
  let tries1 = 0, tries2 = 0, firstAt: Vec2 | null = null, byFar: number[] = [];
  const plan = new Planned(ctx.size);
  const STEP = 30;
  /** depth: 0 spine, 1+ distributors, -1 cul-de-sac. */
  type Br = { start: Vec2; dir: Vec2; depth: number; len: number; parent: number; fromRoad: boolean };
  const spine = (a: Acc, fromRoad: boolean): Br => ({ start: a.p, dir: a.dir, depth: 0, len: rng.range(700, 1200), parent: -1, fromRoad });
  const queue: Br[] = [];
  const a0 = rng.range(0, 2 * PI);
  let poleTries = 0;
  const fromPole = (): Br => {
    const a = a0 + (poleTries++ * PI) / 2;
    return spine({ p: p0, dir: { x: dcos(a), y: dsin(a) } }, false);
  };
  queue.push(acc.length ? spine(acc[byNear[tries1++]], true) : fromPole());
  const branches: Vec2[][] = [];
  const rot = (v: Vec2, a: number): Vec2 => ({ x: v.x * dcos(a) - v.y * dsin(a), y: v.x * dsin(a) + v.y * dcos(a) });
  for (let qi = 0; qi < queue.length && qi < 4000; qi++) {
    const br = queue[qi];
    const me = branches.length;
    const pts: Vec2[] = [br.start];
    let dir = br.dir;
    let L = 0;
    while (L < br.len) {
      const nd = rot(dir, rng.range(-6, 6) * DEG);
      const p = pts[pts.length - 1];
      const q = { x: p.x + nd.x * STEP, y: p.y + nd.y * STEP };
      if (!mask(q.x, q.y)) break;
      // the first step leaves the access road, which may lie outside the district raster
      if (br.fromRoad && L === 0 ? !segOk(p, q, (x, y) => !ctx.barrier(x, y), 2) : !segOk(p, q, mask)) break;
      const nearStart = br.fromRoad && L < CLEAR + 15;
      if (!nearStart && clearance(g, q, q, CLEAR + 10) < CLEAR + 10) break;
      if (plan.near(q, 35, (line, r) => line === me || (line === br.parent && dist(r, br.start) < 45))) break;
      pts.push(q);
      dir = nd;
      L += STEP;
    }
    const cul = br.depth < 0;
    if (L < (cul ? 60 : 90)) {
      if (br.depth === 0 && !firstAt) {
        // the first spine failed: next access point, else grow from the deepest point (joined later)
        if (tries1 < Math.min(20, byNear.length)) queue.push(spine(acc[byNear[tries1++]], true));
        else if (poleTries < 4) queue.push(fromPole());
      } else if (br.depth === 0 && tries2 < Math.min(6, byFar.length)) queue.push(spine(acc[byFar[tries2++]], true));
      continue;
    }
    if (br.depth === 0 && !firstAt) {
      firstAt = br.start;
      const f = firstAt;
      if (want2) {
        byFar = acc.map((_, i) => i).filter((i) => dist(acc[i].p, f) > 800)
          .sort((x, y) => dist(acc[y].p, f) - dist(acc[x].p, f) || x - y);
        if (byFar.length) queue.push(spine(acc[byFar[tries2++]], true));
      }
    }
    for (const p of pts) plan.add(p, me);
    branches.push(pts);
    if (cul) continue;
    // Children on both sides, staggered: distributors (which branch again) or cul-de-sacs.
    const every = 110;
    for (const [side, off] of [[1, 0.5], [-1, 1]] as [number, number][]) {
      for (let s = every * off; s < L - 25; s += every) {
        const { pt, dir: tg } = pointAtChainage(pts, s);
        const cd = rot(tg, side * (90 + rng.range(-12, 12)) * DEG);
        const pd = br.depth === 0 ? 0.6 : br.depth < 6 ? 0.35 : 0.1;
        queue.push(rng.chance(pd)
          ? { start: pt, dir: cd, depth: br.depth + 1, len: rng.range(250, 600), parent: me, fromRoad: false }
          : { start: pt, dir: cd, depth: -1, len: rng.range(60, 150), parent: me, fromRoad: false });
      }
    }
  }
  for (const b of branches) addLine(g, simplify(b, 0.5));
}

// ---------------------------------------------------------------------------------------------
// Network repair

const isStreet = (cls: RoadClass): boolean => cls === 'local' || cls === 'lane';

/** True if b is reachable from a without edge skip, visiting at most limit nodes. */
function altPath(g: RoadGraph, a: number, b: number, skip: number, limit: number): boolean {
  const seen = new Set<number>([a]);
  const queue = [a];
  for (let qi = 0; qi < queue.length && seen.size < limit; qi++) {
    const n = queue[qi];
    for (const eid of g.edgesAt(n)) {
      if (eid === skip) continue;
      const e = g.edges[eid];
      const o = e.a === n ? e.b : e.a;
      if (o === b) return true;
      if (!seen.has(o)) { seen.add(o); queue.push(o); }
    }
  }
  return false;
}

/**
 * Tidy the street network without disconnecting anything: merge street edges through degree-2
 * nodes, drop dead-end street stubs under FRAGMENT, and drop street edges under MIN_EDGE that have
 * an alternative path. Bridges and non-street edges are never removed.
 */
function tidy(g: RoadGraph): void {
  for (let pass = 0; pass < 8; pass++) {
    let changed = false;
    for (let n = 0; n < g.nodes.length; n++) {
      if (g.isNodeRemoved(n) || g.degree(n) !== 2) continue;
      const [e1, e2] = g.edgesAt(n);
      if (isStreet(g.edges[e1].cls) && isStreet(g.edges[e2].cls) && g.dissolveNode(n)) changed = true;
    }
    for (let eid = 0; eid < g.edges.length; eid++) {
      if (g.isRemoved(eid)) continue;
      const e = g.edges[eid];
      if (!isStreet(e.cls) || e.bridge) continue;
      const L = polylineLength(e.pts);
      const dead = g.degree(e.a) === 1 || g.degree(e.b) === 1;
      if (dead && L < FRAGMENT) { g.removeEdges([eid]); changed = true; continue; }
      if (!dead && L < MIN_EDGE && (e.a === e.b || altPath(g, e.a, e.b, eid, 2000))) { g.removeEdges([eid]); changed = true; }
    }
    if (!changed) break;
  }
}

/**
 * Drop interior vertices of street edges that lie within 1.5 m of the edge's own end nodes
 * (hairpin spikes left where junction clustering bent an edge onto a node).
 */
function despike(g: RoadGraph): void {
  for (let eid = 0; eid < g.edges.length; eid++) {
    const e = g.edges[eid];
    if (g.isRemoved(eid) || !isStreet(e.cls) || e.pts.length < 3) continue;
    const a = e.pts[0], b = e.pts[e.pts.length - 1];
    const mid = e.pts.slice(1, -1).filter((p) => dist(p, a) >= 1.5 && dist(p, b) >= 1.5);
    if (mid.length !== e.pts.length - 2) e.pts = [a, ...mid, b];
  }
}

/** Join stray components to the main one with barrier-free link roads; delete street-only strays that cannot join. */
function joinComponents(ctx: Ctx): void {
  const g = ctx.g;
  const label = new Int32Array(g.nodes.length).fill(-1);
  const comps: { nodes: number[]; len: number; streetOnly: boolean }[] = [];
  for (let s = 0; s < g.nodes.length; s++) {
    if (label[s] >= 0 || g.isNodeRemoved(s) || g.degree(s) === 0) continue;
    const id = comps.length;
    const c = { nodes: [s], len: 0, streetOnly: true };
    label[s] = id;
    for (let qi = 0; qi < c.nodes.length; qi++) {
      const n = c.nodes[qi];
      for (const eid of g.edgesAt(n)) {
        const e = g.edges[eid];
        if (e.a === n || e.a === e.b) { c.len += polylineLength(e.pts); if (!isStreet(e.cls)) c.streetOnly = false; }
        const o = e.a === n ? e.b : e.a;
        if (label[o] < 0) { label[o] = id; c.nodes.push(o); }
      }
    }
    comps.push(c);
  }
  if (!comps.length) return;
  let main = 0;
  comps.forEach((c, i) => { if (c.len > comps[main].len) main = i; });
  const isMain: number[] = [];
  const inMain = (n: number): boolean => n >= label.length || isMain[n] === 1;
  for (const n of comps[main].nodes) isMain[n] = 1;
  const absorb = (start: number): void => {
    // newly reachable nodes become main
    const stack = [start];
    while (stack.length) {
      const n = stack.pop()!;
      for (const eid of g.edgesAt(n)) {
        const e = g.edges[eid];
        const o = e.a === n ? e.b : e.a;
        if (!isMain[o]) { isMain[o] = 1; stack.push(o); }
      }
    }
  };
  /** Corridor runs [s0, s1] along a-b, sampled every 2 m. */
  const railRuns = (a: Vec2, b: Vec2, inside: Mask = ctx.rail): [number, number][] => {
    const L = dist(a, b), n = Math.max(1, Math.ceil(L / 2));
    const runs: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
      const sI = (L * i) / n;
      if (!inside(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n)) continue;
      const last = runs[runs.length - 1];
      if (last && sI - last[1] <= (L / n) * 1.01) last[1] = sI; else runs.push([sI, sI]);
    }
    return runs;
  };
  /** Motorway edges whose centreline segment a-b crosses (by geometry), and the sine of the smallest crossing angle. */
  const motorwayCrossings = (a: Vec2, b: Vec2): { n: number; sin: number; pts: Vec2[] } => {
    let n = 0, sin = 1;
    const pts: Vec2[] = [];
    const l = dist(a, b);
    for (const eid of g.edgesIn(box2(a, b, 1))) {
      const e = g.edges[eid];
      if (e.cls !== 'motorway') continue;
      for (let k = 1; k < e.pts.length; k++) {
        const hit = segIntersect(a, b, e.pts[k - 1], e.pts[k]);
        if (!hit) continue;
        const c = e.pts[k - 1], d = e.pts[k], lc = dist(c, d);
        n++;
        pts.push(hit.pt);
        if (lc > 0) sin = Math.min(sin, Math.abs((b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)) / (l * lc));
      }
    }
    return { n, sin, pts };
  };
  /**
   * Link a stray to the main network. over 'rail': one rail crossing, bridged over the rail.
   * over 'motorway': one motorway crossing within ~35 deg of square, passing under it (the
   * motorway gets a bridge piece; no node). Never across water.
   */
  const tryLink = (nodes: number[], reach: number, over: 'none' | 'rail' | 'motorway' = 'none'): boolean => {
    const cands: { d: number; n: number; m: number }[] = [];
    for (const n of nodes.slice().sort((a, b) => a - b)) {
      for (const m of g.nodesNear(g.nodes[n], reach)) {
        if (!inMain(m) || g.edgesAt(m).every((id) => g.edges[id].cls === 'motorway')) continue;
        const dd = dist(g.nodes[n], g.nodes[m]);
        if (dd >= MIN_EDGE) cands.push({ d: dd, n, m });
      }
    }
    cands.sort((p, q) => p.d - q.d || p.n - q.n || p.m - q.m);
    // The nearest pairs first; then, should those all fail (the nearest main network can lie across a
    // river), the nearest few in each of eight directions.
    const order = cands.slice(0, LINK_NEAREST);
    const perDir = new Array<number>(8).fill(0);
    for (let k = LINK_NEAREST; k < cands.length; k++) {
      const a = g.nodes[cands[k].n], b = g.nodes[cands[k].m];
      const dx = b.x - a.x, dy = b.y - a.y;
      const dir = (dy >= 0 ? 0 : 4) + (dx >= 0 ? 0 : 2) + (Math.abs(dx) >= Math.abs(dy) ? 0 : 1);
      if (perDir[dir] < LINK_PER_DIRECTION) { perDir[dir]++; order.push(cands[k]); }
    }
    for (let k = 0; k < order.length; k++) {
      const { n, m } = order[k];
      const a = g.nodes[n], b = g.nodes[m];
      let under: Vec2 | null = null;
      if (over === 'none') {
        if (!segOk(a, b, (x, y) => !ctx.barrier(x, y), 2)) continue;
      } else if (over === 'rail') {
        // one rail crossing, bridged; never water or a motorway; both ends well clear of the corridor
        if (!segOk(a, b, (x, y) => !ctx.water(x, y) && !ctx.motorway(x, y), 2)) continue;
        const runs = railRuns(a, b);
        const L = dist(a, b);
        if (runs.length !== 1 || runs[0][1] - runs[0][0] > RAIL_BRIDGE_MAX || runs[0][0] < CLEAR || L - runs[0][1] < CLEAR) continue;
      } else {
        // one motorway crossing, near square; never water or rail; both ends well clear of the corridor
        if (!segOk(a, b, (x, y) => !ctx.water(x, y) && !ctx.rail(x, y), 2)) continue;
        const runs = railRuns(a, b, ctx.motorway);
        const L = dist(a, b);
        if (runs.length !== 1 || runs[0][1] - runs[0][0] > RAIL_BRIDGE_MAX || runs[0][0] < CLEAR || L - runs[0][1] < CLEAR) continue;
        const mc = motorwayCrossings(a, b);
        if (mc.n !== 1 || mc.sin < MOTORWAY_UNDER_SIN) continue;
        under = mc.pts[0];
      }
      // do not graze another node
      let grazes = false;
      for (const o of g.nodesNear({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist(a, b) / 2 + 2)) {
        if (o !== n && o !== m && segPointDist(g.nodes[o], a, b) < 3) { grazes = true; break; }
      }
      if (grazes || runsAlong(g, a, b)) continue;
      const ids = g.addPolyline([{ x: a.x, y: a.y }, { x: b.x, y: b.y }], 'local', LOCAL_W,
        over === 'motorway' ? { snap: 1.2, passUnder: (e) => e.cls === 'motorway' } : { snap: 1.2 });
      if (!ids.length) continue;
      if (under) ctx.underpasses.push({ x: under.x, y: under.y });
      if (over === 'rail') {
        const mine = new Set(ids.map((id) => g.edges[id].pts));
        g.markSpans((pts) => {
          if (!mine.has(pts)) return [];
          return railRuns(pts[0], pts[pts.length - 1]).map(([s0, s1]): [number, number] => [s0 - RAIL_ABUT, s1 + RAIL_ABUT]);
        });
      }
      isMain[n] = 1;
      absorb(n);
      return true;
    }
    return false;
  };
  // Passes until no stray joins (a stray may only reach the main network through another one).
  const pending: number[] = [];
  comps.forEach((c, i) => {
    if (i === main) return;
    if (c.streetOnly && c.len < FRAGMENT) removeComponent(g, c.nodes);
    else pending.push(i);
  });
  const joinFree = (): void => {
    for (const reach of LINK_MAX) {
      for (let pass = 0; pass < 6 && pending.length; pass++) {
        let progress = false;
        for (let k = 0; k < pending.length; k++) {
          const c = comps[pending[k]];
          if (isMain[c.nodes[0]] || tryLink(c.nodes, reach)) {
            pending.splice(k--, 1);
            progress = true;
          }
        }
        if (!progress) break;
      }
    }
  };
  joinFree();
  // Land cut off by a railway or motorway with no road over it: bridge the largest stray over the
  // rail (else pass it under the motorway), then let the others join it barrier-free. Never across water.
  for (let round = 0; round < 12 && pending.length; round++) {
    const order = pending.map((ci, k) => k).sort((x, y) => comps[pending[y]].len - comps[pending[x]].len || pending[x] - pending[y]);
    let linked = -1;
    const far = LINK_MAX[LINK_MAX.length - 1];
    for (const k of order) {
      const nodes = comps[pending[k]].nodes;
      if (isMain[nodes[0]] || tryLink(nodes, far, 'rail') || tryLink(nodes, far, 'motorway')) { linked = k; break; }
    }
    if (linked < 0) break;
    pending.splice(linked, 1);
    joinFree();
  }
  for (const ci of pending) {
    const c = comps[ci];
    if (c.streetOnly && !isMain[c.nodes[0]]) removeComponent(g, c.nodes);
  }
}

function removeComponent(g: RoadGraph, nodes: number[]): void {
  const ids = new Set<number>();
  for (const n of nodes) for (const eid of g.edgesAt(n)) ids.add(eid);
  g.removeEdges([...ids].sort((a, b) => a - b));
}

/**
 * Local streets for every district by type, joined into one network with the main roads and the
 * centre grid. Districts are laid inner first (by centroid distance from the centre district), so
 * the rays and spokes of outer districts find streets to join.
 * - tenement: grid 140 x 90 m aligned to the nearby main roads; terrace: 220 x 70 m with +-3 deg
 *   wobble; industrial/docks/business_park: 250 m grid. Back lanes (class 'lane') run down the
 *   middle of complete tenement/terrace blocks at p = 0.5. Lattice edges stay inside the district
 *   raster, 20 m clear of water, rail and earlier roads; rays along missing lattice directions
 *   join the lattice to the roads around it.
 * - villa: contour-following streamlines 120 m apart with a gentle wave, cross streets ~300 m apart.
 * - scheme: ring loops round the district's deepest point (90 m in, then every 200 m), crescents
 *   off them, spokes out.
 * - estate: branching trees from 1-2 main-road access points ending in 60-150 m cul-de-sacs.
 * - centre: no infill (the centre grid from buildCentreGrid already covers it).
 * Everything is added with addPolyline (snap 15 m); planned streets keep 20 m from water, the
 * rail corridor and the motorway corridor (18 m each side of a motorway; dilated barrier raster),
 * so no pattern street needs a bridge and none crosses, touches or snaps onto a motorway (they
 * meet the network only at interchanges on main roads). Estates take access from main roads only. Then: stubs and
 * fragments under 40 m are dropped, street edges under 15 m are removed where an alternative path
 * exists, street edges are merged through degree-2 nodes, and stray components are joined to the
 * main one by straight barrier-free link roads (600 m, then 1200 m reach). A stray that still
 * cannot join (land cut off by a railway no road crosses) gets one link bridged over the rail
 * (never over water or across a motorway; corridor run <= 80 m), else one link passing under a
 * motorway (near square, no node: the motorway gets a bridge piece); strays that still fail are deleted. Finally the
 * graph is compacted.
 *
 * Returns the points where a link passes under a motorway (positions survive compact()).
 *
 * NOTE: the final roads.compact() renumbers ALL node and edge ids (ids stay equal to indices).
 * Edge ids obtained before this call (e.g. buildMainRoads' route lists) are invalid afterwards.
 */
export function buildLocalStreets(
  seed: number, t: Terrain, districts: District[], districtAt: (x: number, y: number) => number,
  isWater: (x: number, y: number) => boolean, railCorridor: (x: number, y: number) => boolean, roads: RoadGraph,
): { underpasses: Vec2[] } {
  const size = t.size;
  const motor = motorwayRaster(roads, size);
  const ras = barrierRasters(size, isWater, railCorridor, motor.mask);
  const at = (arr: Uint8Array) => (x: number, y: number): boolean => {
    if (!(x >= 0 && y >= 0 && x < size && y < size)) return true;
    const i = Math.min(ras.n - 1, Math.floor(x / BCELL)), j = Math.min(ras.n - 1, Math.floor(y / BCELL));
    return arr[j * ras.n + i] === 1;
  };
  const ctx: Ctx = {
    g: roads, t, size, districtAt, blocked: at(ras.dil), barrier: at(ras.raw), water: isWater, rail: railCorridor, motorway: at(motor.mask),
    underpasses: [],
  };
  const base = deriveSeed(seed, 'streets');
  // Inner districts first, so the rays and spokes of outer ones find streets to join.
  const W = Math.ceil(size / DCELL);
  const centroid = (d: District): Vec2 => {
    let x = 0, y = 0;
    for (const c of d.cells) { x += ((c % W) + 0.5) * DCELL; y += (Math.floor(c / W) + 0.5) * DCELL; }
    return { x: x / d.cells.length, y: y / d.cells.length };
  };
  const cd = districts.find((d) => d.type === 'centre');
  const c0 = cd ? centroid(cd) : { x: size / 2, y: size / 2 };
  const dc = districts.map((d) => dist(centroid(d), c0));
  const order = districts.map((_, i) => i).sort((a, b) => dc[a] - dc[b] || a - b);
  for (const di of order) {
    const d = districts[di];
    if (d.type === 'centre') continue;
    const rng = makeRng(deriveSeed(base, `d${d.id}`));
    const mask: Mask = (x, y) => districtAt(x, y) === d.id && !ctx.blocked(x, y);
    const spec = LATTICE[d.type];
    if (spec) layLattice(ctx, d, spec, rng, deriveSeed(base, `j${d.id}`), mask);
    else if (d.type === 'villa') layVilla(ctx, d, rng, mask);
    else if (d.type === 'scheme') layScheme(ctx, d, rng, mask);
    else if (d.type === 'estate') layEstate(ctx, d, rng, mask);
  }
  tidy(roads);
  joinComponents(ctx);
  tidy(roads);
  despike(roads);
  roads.compact();
  return { underpasses: ctx.underpasses };
}
