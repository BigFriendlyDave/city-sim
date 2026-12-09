import { makeRng, deriveSeed } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { datan2 } from '../core/dmath';
import { dist, norm, pointAtChainage, polylineLength, projectToPolyline, segIntersect, simplify } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { dryBoundaryPoint, rayExitSquare, waterBarrier } from './mainroads';
import { cumulative } from './roadgraph';
import { routeCurved } from './router';
import { heightAt } from './terrain';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import type { Terrain } from '../model/types';

const PI = 3.141592653589793;
const DEG = PI / 180;
export const MOTORWAY_WIDTH = 24;
const MAIN_WIDTH = 14;
/** Inner motorway offset from the grid outline at full size (m); scaled with the city, never under half. */
const OFFSET = 600;
/** Interchange spacing along a motorway (m): hard minimum, preferred band, hard-ish maximum. */
const IC_MIN = 1200;
const IC_LO = 1500;
const IC_HI = 3000;
const IC_MAX = 3500;
/** Connector interchanges keep this much (m) inside the spacing limits (chainage on the graph differs slightly). */
const IC_EPS = 5;
/** An interchange needs the crossing within 30 deg of square, dry ground around, and no other crossing this close (m). */
const IC_MIN_SIN = 0.5;
const IC_DRY = 80;
const IC_CLEAR = 120;
/** Branch points keep this far (m, along the motorway) from any crossing. */
const BRANCH_CLEAR = 150;
/** Boundary ends keep this far from existing road nodes (m). */
const END_CLEAR = 80;
/** Endpoint snap: the inner motorway's ends lie on the boundary clear of other nodes; radials start on it. */
const CLUSTER_SNAP = 1.2;
const BRANCH_SNAP = 3;
/** Connector roads (class main) from a motorway to the nearest main road where no crossing serves (m). */
const CONN_MAX = 600;
export const CONN_FAR = 2000;
const CONN_STEP = 50;
/** Spurs (and inner motorway ends that follow a radial) run this far (m) beside their main radial. */
const BESIDE = 350;
/** Sampling step of the offset of the main radial (m, halved). */
const BESIDE_STEP = 400;

/** Spurs at full size (fewer where they do not fit, at least 1); bearings (deg) apart and from the inner's ends. */
export const SPURS: [number, number] = [3, 4];
export const SPUR_SEP = 60;
/** Spurs keep this far (deg) from the bearings of the inner motorway's own ends. */
export const INNER_END_SEP = 30;
/** Planning margin (deg) on SPUR_SEP: a spur ends BESIDE m off its radial, which shifts its bearing a little. */
const SPUR_SEP_MARGIN = 2;
/** Planning margin (deg) on INNER_END_SEP when choosing the inner motorway's ends (they shift a little once routed). */
const END_PLAN_MARGIN = 6;
/** Chance that the inner motorway runs beside one grid side rather than two adjacent ones. */
export const SINGLE_SIDE_P = 0.4;
/** Minimum curve radius of every motorway (m). */
export const MIN_RADIUS = 300;
/** Motorway pieces within this distance (m) of water are bridged. */
const WATER_BUFFER = 3;
/** Routing cost per metre: 1 + GRADE_W x gradient, + WET_W per metre over water, + ROAD_W within ROAD_NEAR of a main road */
const GRADE_W = 10;
const WET_W = 20;
const ROAD_W = 1;
const ROAD_NEAR = 30;
/** Extra cost of a routing move part wet, part dry (each bank once), and of a move that crosses to the other bank of the river. */
const BANK_W = 300;
const CROSS_W = 2000;
/** Weighted A*: the straight-line heuristic is scaled by this (faster, slightly sub-optimal). */
const HEURISTIC_W = 2;
/** Routing samples a move every SAMPLE m; masks are rasters of MASK_CELL m. */
const SAMPLE = 20;
const MASK_CELL = 10;
/** Routes keep GRID_KEEP x offset off the grid; spurs SPUR_GRID_KEEP x offset (except within START_FREE of their start). */
const GRID_KEEP = 0.5;
const SPUR_GRID_KEEP = 0.8;
/** Spurs keep MOTOR_CLEAR (m) off other motorways, except within START_FREE (m) of their branch point. */
const MOTOR_CLEAR = 50;
const START_FREE = 250;
/** Routes follow a guide line: free within CORRIDOR (m, x k, never under half) of it, then CORRIDOR_W per metre per CORRIDOR further off. */
const CORRIDOR = 150;
const CORRIDOR_W = 1;
/** Guides are simplified to this tolerance (m, x k, never under half) before routing. */
const GUIDE_TOL = 60;
/** Search cap: expanded router states per metre of guide. */
const EXPAND_PER_M = 8;
/** Points on the inner motorway's guide arc round a grid corner. */
const ARC_POINTS = 6;
/** Boundary ends slide up to END_SLIDE (m) along the boundary to stand dry for END_DRY (m) inland. */
const END_SLIDE = 3000;
const END_DRY = 60;
/** Spur branch points keep END_KEEP x k (m) from the inner's ends; the spur joins its radial's offset JOIN_CLEAR (m) outside the inner motorway. */
const END_KEEP = 1500;
const JOIN_CLEAR = 200;
/** The first leg of a spur is at least JOIN_MIN (m, x k, never under half) long and leaves at least 30 deg off the inner motorway. */
const JOIN_MIN = 400;
/** ...and at most JOIN_MAX (m, x k, never under half). */
const JOIN_MAX = 3000;
const BRANCH_MIN_SIN = 0.5;
/** An inner motorway end runs beside the radial within END_RADIAL_DEG (deg) of its bearing, from END_RADIAL_CLEAR (m, x k) beyond its corner. */
const END_RADIAL_DEG = 35;
const END_RADIAL_CLEAR = 300;
/** ...and never crosses the middle SIDE_BAND (fraction of the half length) of a grid side the inner motorway is not on, however far out. */
const SIDE_BAND = 0.6;
/** End option pairs tried for the inner motorway. */
const INNER_TRIES = 10;
/** Route attempts per spur; minimum spur length (m, x k). */
const SPUR_TRIES = 6;
const SPUR_MIN = 1000;
/** A spur's length is at most this times the straight line from its branch to its boundary end. */
const SPUR_SINUOSITY = 1.3;
/** Simplification tolerance of routed polylines (m). */
const SIMPLIFY_TOL = 1;

interface Crossing { s: number; pt: Vec2; eid: number; main: boolean; ok: boolean }

/** Every crossing of polyline pts with a live edge of g, by chainage along pts. */
function crossings(g: RoadGraph, pts: Vec2[], isWater: (x: number, y: number) => boolean): Crossing[] {
  const cum = cumulative(pts);
  const out: Crossing[] = [];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const li = cum[i] - cum[i - 1];
    if (li === 0) continue;
    const box = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
    for (const eid of g.edgesIn(box)) {
      const e = g.edges[eid];
      for (let j = 1; j < e.pts.length; j++) {
        const c = e.pts[j - 1], d = e.pts[j];
        const r = segIntersect(a, b, c, d);
        if (!r) continue;
        const lc = dist(c, d);
        const sin = lc === 0 ? 0 : Math.abs((b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)) / (li * lc);
        let dry = true;
        for (let k = 0; k < 8 && dry; k++) {
          const ang = k * 45 * DEG;
          if (isWater(r.pt.x + IC_DRY * dcos(ang), r.pt.y + IC_DRY * dsin(ang))) dry = false;
        }
        const main = e.cls === 'main';
        out.push({ s: cum[i - 1] + r.t * li, pt: r.pt, eid, main, ok: main && !e.bridge && sin >= IC_MIN_SIN && dry && !isWater(r.pt.x, r.pt.y) });
      }
    }
  }
  out.sort((p, q) => p.s - q.s || p.pt.x - q.pt.x || p.pt.y - q.pt.y || p.eid - q.eid);
  // crossings at one point (through a road junction) count once; any other crossing nearby rules both out
  for (let i = 0; i < out.length; i++) {
    for (let j = i + 1; j < out.length && out[j].s - out[i].s < IC_CLEAR; j++) {
      if (dist(out[i].pt, out[j].pt) < 3) continue;
      out[i].ok = false;
      out[j].ok = false;
    }
  }
  return out;
}

/**
 * Pick interchanges among candidate chainages (fixed ones always kept) so that consecutive ones are
 * at least IC_MIN apart: as many as possible, preferring gaps of IC_LO..IC_HI and heavily
 * penalising gaps over IC_MAX. Returns the chosen indices, ascending.
 */
export function chooseInterchanges(cands: { s: number; fixed: boolean }[]): number[] {
  // cands must be sorted by s (callers break ties by position)
  const n = cands.length;
  if (!n) return [];
  const gain = (gap: number): number => {
    let pen = 0;
    if (gap < IC_LO) pen += (IC_LO - gap) / 1000;
    if (gap > IC_HI) pen += (gap - IC_HI) / 500;
    if (gap > IC_MAX) pen += 10;
    return 1 - pen;
  };
  const fixedBefore = (i: number): boolean => cands.slice(0, i).some((c) => c.fixed);
  const best = new Array<number>(n).fill(-Infinity);
  const prev = new Int32Array(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (!fixedBefore(i)) best[i] = 1;
    for (let j = i - 1; j >= 0; j--) {
      if (best[j] > -Infinity && cands[i].s - cands[j].s >= IC_MIN + IC_EPS) {
        const v = best[j] + gain(cands[i].s - cands[j].s);
        if (v > best[i]) { best[i] = v; prev[i] = j; }
      }
      if (cands[j].fixed) break; // cannot skip a fixed one
    }
  }
  let end = -1;
  for (let i = n - 1; i >= 0; i--) {
    if (best[i] > -Infinity && (end < 0 || best[i] > best[end])) end = i;
    if (cands[i].fixed) break;
  }
  if (end < 0) return cands.map((c, i) => (c.fixed ? i : -1)).filter((i) => i >= 0);
  const out: number[] = [];
  for (let i = end; i >= 0; i = prev[i]) out.push(i);
  return out.reverse();
}

/** Boundary target slid along the boundary (dry, clear of existing road nodes). */
function boundaryEnd(from: Vec2, dir: Vec2, size: number, water: Water, g: RoadGraph): Vec2 {
  const p = dryBoundaryPoint(rayExitSquare(from, dir, size), size, water.isWater);
  const onV = p.x <= 0 || p.x >= size;
  for (let o = 0; o <= 1500; o += 50) {
    for (const sg of o === 0 ? [1] : [1, -1]) {
      const q = onV ? { x: p.x, y: p.y + sg * o } : { x: p.x + sg * o, y: p.y };
      if (q.x < 0 || q.y < 0 || q.x > size || q.y > size) continue;
      if (water.isWater(Math.min(size - 1, Math.max(1, q.x)), Math.min(size - 1, Math.max(1, q.y)))) continue;
      if (g.nearestNode(q, END_CLEAR) < 0) return q;
    }
  }
  return p;
}

/** Segment a-b crosses no live edge except near its ends (within 3 m). */
function crossesNothing(g: RoadGraph, a: Vec2, b: Vec2): boolean {
  const box = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
  for (const eid of g.edgesIn(box)) {
    const e = g.edges[eid];
    for (let j = 1; j < e.pts.length; j++) {
      const r = segIntersect(a, b, e.pts[j - 1], e.pts[j]);
      if (r && dist(r.pt, a) > 3 && dist(r.pt, b) > 3) return false;
    }
  }
  return true;
}

/**
 * Connector (class main) from motorway point p to the nearest point of a non-bridge main edge within
 * `reach` (default CONN_MAX): dry, crossing no other road, leaving the motorway within 30 deg of square. Returns the far end.
 */
function connectorTo(g: RoadGraph, p: Vec2, dir: Vec2, isWater: (x: number, y: number) => boolean, reach = CONN_MAX): Vec2 | null {
  let best: { q: Vec2; d: number } | null = null;
  const box = { minX: p.x - reach, minY: p.y - reach, maxX: p.x + reach, maxY: p.y + reach };
  for (const eid of g.edgesIn(box)) {
    const e = g.edges[eid];
    if (e.cls !== 'main' || e.bridge) continue;
    const pr = projectToPolyline(e.pts, p);
    if (pr.dist > reach || pr.dist < 100 || (best && pr.dist >= best.d)) continue;
    const q = pointAtChainage(e.pts, pr.s).pt;
    const l = dist(p, q);
    if (Math.abs((q.x - p.x) * dir.y - (q.y - p.y) * dir.x) / l < IC_MIN_SIN) continue;
    let ok = true;
    for (let k = 0, n = Math.ceil(l / 5); k <= n && ok; k++) if (isWater(p.x + ((q.x - p.x) * k) / n, p.y + ((q.y - p.y) * k) / n)) ok = false;
    if (!ok || !crossesNothing(g, p, q)) continue;
    best = { q, d: pr.dist };
  }
  return best ? best.q : null;
}

/**
 * Close every gap over IC_MAX along a motorway (already in the graph, traced as pts) with connector
 * interchanges; returns the new interchange chainages, whether every gap is now closed and each connector's edge ids. With `dry`, only
 * finds where they would go (the motorway need not be in the graph yet). ics: interchange chainages (ascending); the ends are interchanges if startIc/endIc,
 * else city-boundary ends (no minimum spacing there). New interchanges keep IC_MIN from the others
 * and BRANCH_CLEAR from any crossing.
 */
function addConnectors(
  g: RoadGraph, pts: Vec2[], ics: number[], cr: Crossing[], isWater: (x: number, y: number) => boolean, dry = false,
): { added: number[]; closed: boolean; ids: number[][] } {
  const added: number[] = [], ids: number[][] = [];
  let closed = true;
  const L = polylineLength(pts);
  const marks = [{ s: 0, ic: ics.length > 0 && ics[0] < 1 }];
  for (const s of ics) if (s >= 1) marks.push({ s, ic: true });
  marks.push({ s: L, ic: false });
  for (let i = 1; i < marks.length; i++) {
    let a = marks[i - 1];
    const b = marks[i];
    while (b.s - a.s > IC_MAX) {
      const lo = a.s + (a.ic ? IC_MIN + IC_EPS : 0), hi = Math.min(a.s + IC_MAX - IC_EPS, b.s - (b.ic ? IC_MIN + IC_EPS : 0));
      const n = Math.ceil((b.s - a.s) / IC_HI);
      const want = Math.min(hi, Math.max(lo, a.s + (b.s - a.s) / n));
      let placed = -1;
      // a connector within CONN_MAX if any; else, rather than leave the gap, one within CONN_FAR
      for (let pass = 0; pass < 2 && placed < 0; pass++) for (let o = 0; o <= hi - lo && placed < 0; o += CONN_STEP) {
        for (const sg of o === 0 ? [1] : [1, -1]) {
          const sc = want + sg * o;
          if (sc < lo || sc > hi || cr.some((c) => Math.abs(c.s - sc) < BRANCH_CLEAR)) continue;
          const { pt, dir } = pointAtChainage(pts, sc);
          const q = connectorTo(g, pt, dir, isWater, pass ? CONN_FAR : CONN_MAX);
          if (!q) continue;
          if (!dry) {
            const e = g.addPolyline([pt, q], 'main', MAIN_WIDTH, { snap: BRANCH_SNAP });
            if (!e.length) continue;
            ids.push(e);
          }
          placed = sc;
          added.push(sc);
          break;
        }
      }
      if (placed < 0) { closed = false; break; }
      a = { s: placed, ic: true };
    }
  }
  return { added, closed, ids };
}

/**
 * A motorway with no interchange onto the main network (small cities, where no main road crosses
 * it cleanly and it is shorter than IC_MAX) gets one connector interchange: the chainage nearest
 * the middle, BRANCH_CLEAR from any crossing, preferring IC_MIN from the fixed branch points.
 * Returns the connector's edge ids, or null when none was added.
 */
function forceConnector(
  g: RoadGraph, pts: Vec2[], fixed: number[], cr: Crossing[], isWater: (x: number, y: number) => boolean,
  gaps = [IC_MIN, BRANCH_CLEAR, 0],
): number[] | null {
  const L = polylineLength(pts);
  for (const gap of gaps) {
    for (let o = 0; o <= L / 2; o += CONN_STEP) {
      for (const sg of o === 0 ? [1] : [1, -1]) {
        const sc = L / 2 + sg * o;
        if (sc < BRANCH_CLEAR || sc > L - BRANCH_CLEAR) continue;
        if (cr.some((c) => Math.abs(c.s - sc) < BRANCH_CLEAR) || fixed.some((f) => Math.abs(f - sc) < gap + IC_EPS)) continue;
        const { pt, dir } = pointAtChainage(pts, sc);
        const q = connectorTo(g, pt, dir, isWater);
        if (!q) continue;
        const ids = g.addPolyline([pt, q], 'main', MAIN_WIDTH, { snap: BRANCH_SNAP });
        if (ids.length) return ids;
      }
    }
  }
  return null;
}

/**
 * A main road followed inward from boundary node `end`: at each node the straightest main
 * continuation (within 45 deg), until within 600 m of c or 20 km. Points from the boundary inward.
 */
function mainChainInward(g: RoadGraph, end: number, c: Vec2): Vec2[] {
  const out: Vec2[] = [{ x: g.nodes[end].x, y: g.nodes[end].y }];
  let n = end, prev = -1, len = 0;
  let din: Vec2 | null = null;
  while (len < 20000 && dist(g.nodes[n], c) > 600) {
    let best = -1, bdot = 0.7;
    for (const eid of g.edgesAt(n)) {
      const e = g.edges[eid];
      if (eid === prev || e.cls !== 'main') continue;
      const ep = e.a === n ? e.pts : e.pts.slice().reverse();
      const d0 = norm({ x: ep[Math.min(ep.length - 1, 1)].x - ep[0].x, y: ep[Math.min(ep.length - 1, 1)].y - ep[0].y });
      const dot = din ? din.x * d0.x + din.y * d0.y : 1 + (dist(ep[ep.length - 1], c) < dist(ep[0], c) ? 1 : 0);
      if (dot > bdot) { bdot = dot; best = eid; }
    }
    if (best < 0) break;
    const e = g.edges[best];
    const ep = e.a === n ? e.pts : e.pts.slice().reverse();
    for (let i = 1; i < ep.length; i++) out.push({ x: ep[i].x, y: ep[i].y });
    len += polylineLength(ep);
    din = norm({ x: ep[ep.length - 1].x - ep[ep.length - 2].x, y: ep[ep.length - 1].y - ep[ep.length - 2].y });
    prev = best;
    n = e.a === n ? e.b : e.a;
  }
  return out;
}


/** True when two non-adjacent segments of the polyline intersect. */
export function selfCrosses(pts: Vec2[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const minX = Math.min(a.x, b.x), maxX = Math.max(a.x, b.x), minY = Math.min(a.y, b.y), maxY = Math.max(a.y, b.y);
    for (let j = i + 2; j < pts.length; j++) {
      const c = pts[j - 1], d = pts[j];
      if (Math.max(c.x, d.x) < minX || Math.min(c.x, d.x) > maxX || Math.max(c.y, d.y) < minY || Math.min(c.y, d.y) > maxY) continue;
      const r = segIntersect(a, b, c, d);
      if (r && dist(r.pt, b) > 1e-6 && dist(r.pt, c) > 1e-6) return true;
    }
  }
  return false;
}

/** A MASK_CELL raster of cells within some distance of stamped polylines. */
class Raster {
  private readonly n: number;
  private readonly cells: Uint8Array;
  constructor(size: number) {
    this.n = Math.ceil(size / MASK_CELL);
    this.cells = new Uint8Array(this.n * this.n);
  }

  stamp(pts: Vec2[], r: number): void {
    const nm = this.n, rc = Math.ceil(r / MASK_CELL), r2 = r * r;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const n = Math.max(1, Math.ceil(dist(a, b) / (MASK_CELL / 2)));
      for (let s = 0; s <= n; s++) {
        const x = a.x + ((b.x - a.x) * s) / n, y = a.y + ((b.y - a.y) * s) / n;
        const ci = Math.floor(x / MASK_CELL), cj = Math.floor(y / MASK_CELL);
        for (let j = Math.max(0, cj - rc); j <= Math.min(nm - 1, cj + rc); j++) {
          for (let ii = Math.max(0, ci - rc); ii <= Math.min(nm - 1, ci + rc); ii++) {
            const dx = (ii + 0.5) * MASK_CELL - x, dy = (j + 0.5) * MASK_CELL - y;
            if (dx * dx + dy * dy <= r2) this.cells[j * nm + ii] = 1;
          }
        }
      }
    }
  }

  at(x: number, y: number): boolean {
    const i = Math.floor(x / MASK_CELL), j = Math.floor(y / MASK_CELL);
    return i >= 0 && j >= 0 && i < this.n && j < this.n && this.cells[j * this.n + i] === 1;
  }
}

/** Smallest angle (radians) between two bearings. */
function bearingGap(a: number, b: number): number {
  let d = Math.abs(a - b) % (2 * PI);
  if (d > PI) d = 2 * PI - d;
  return d;
}

/**
 * Glasgow-style urban motorways (24 m, class 'motorway'), added grade-separated:
 * - the inner motorway runs about OFFSET (x k, never under half) off one side of the centre grid, or two
 *   adjacent sides round the corner between them (SINGLE_SIDE_P), as the seed chooses; both ends carry on
 *   to the city boundary, straight or beside a main radial near straight ahead (the pair of ends leaving most
 *   room for spurs, and connectors, is chosen). Each end keeps to the bank its side mostly lies on; the river
 *   may be crossed only between ends on different banks, so at most once, and costed water makes that
 *   crossing square-on;
 * - SPURS branch from it out to the boundary, each beside a main radial (BESIDE m off it, so connectors stay
 *   short) whose boundary end the seed picks, SPUR_SEP apart and INNER_END_SEP from the inner motorway's ends;
 * - all alignment is routed by routeCurved at MIN_RADIUS, avoiding the grid and (spurs) other motorways;
 * - interchanges (shared nodes) only where a motorway crosses a main road, 1.2-3.5 km apart along
 *   each motorway (branch junctions count as interchanges); every other crossing with a road is
 *   left without a node and the motorway is carried over it on a bridge piece (RoadGraph
 *   addPolyline gradeSeparated). Railways are built later: buildRail's road-over-rail spans then
 *   bridge the motorway over each railway. Water crossings are bridged here (markCrossings).
 * A spur that cannot be routed, or whose gaps between interchanges a dry run of its connectors cannot close, is
 * dropped before it is added; should the real connectors still fail, the spur and its connectors are removed. A
 * motorway left with no way onto the main network gets a forced connector, or every motorway and connector is
 * removed. Each drop, and an inner gap left open, is noted in `dropped`. Returns per motorway (inner first) its
 * edge ids, and the connector main roads' edge ids, through splits (ids are invalid after compact()).
 * `hooks.failSpurConnectors` (tests only) treats every spur's real connectors as failed, forcing that removal.
 * `centre` is unused (the grid outline places everything); it keeps the stage signature uniform.
 */
export function buildMotorways(
  seed: number, t: Terrain, water: Water, centre: Vec2, gridPolygon: Vec2[], roads: RoadGraph,
  hooks: { failSpurConnectors?: boolean } = {},
): { routes: number[][]; connectors: number[][]; dropped: string[] } {
  void centre;
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'motorways'));
  const isWater = water.isWater;
  const off = OFFSET * Math.max(0.5, k);
  const dropped: string[] = [];
  const m = 30;
  const inMap = (p: Vec2): boolean => p.x >= m && p.y >= m && p.x <= size - m && p.y <= size - m;

  // Grid frame: u along the grid's first side (about east), v across it (about south).
  const [p0, p1, , p3] = gridPolygon;
  const u = norm({ x: p1.x - p0.x, y: p1.y - p0.y });
  const v = norm({ x: p3.x - p0.x, y: p3.y - p0.y });
  const hu = dist(p0, p1) / 2, hv = dist(p0, p3) / 2;
  const gc = { x: (p0.x + gridPolygon[2].x) / 2, y: (p0.y + gridPolygon[2].y) / 2 };
  const G = (a: number, b: number): Vec2 => ({ x: gc.x + u.x * a + v.x * b, y: gc.y + u.y * a + v.y * b });
  const W = (d: Vec2): Vec2 => ({ x: u.x * d.x + v.x * d.y, y: u.y * d.x + v.y * d.y });
  const nearGrid = (x: number, y: number, clear: number): boolean => {
    const dx = x - gc.x, dy = y - gc.y;
    return Math.abs(dx * u.x + dy * u.y) <= hu + clear && Math.abs(dx * v.x + dy * v.y) <= hv + clear;
  };
  const bank = (p: Vec2): number => water.side(p);

  // Rasters: main roads (running along one costs extra) and motorways already planned (spurs keep off them).
  const mainMask = new Raster(size);
  for (const e of roads.edges) if (!roads.isRemoved(e.id) && e.cls === 'main') mainMask.stamp(e.pts, ROAD_NEAR);
  const motorMask = new Raster(size);

  /**
   * A curved route along a guide polyline (first point to last): costed by length, grade, water, river
   * crossings and main roads it runs along, plus a corridor cost beyond CORRIDOR (x k) off the guide; the
   * search is steered by the guide length still to go. The river may be crossed only if the two ends lie on
   * different banks. `free` exempts the motorway mask and the wider grid keep-out near it (a spur's start).
   * Null if no route is found or it crosses itself.
   */
  const routeGuide = (rawGuide: Vec2[], o: { free?: Vec2; gridKeep: number }): Vec2[] | null => {
    // a straightened guide: the corridor absorbs the small wiggles of the radials it follows
    const guide = simplify(rawGuide, GUIDE_TOL * Math.max(0.5, k));
    const a = guide[0], b = guide[guide.length - 1];
    const bankB = bank(b), cross = bank(a) !== bankB;
    const f2 = START_FREE * START_FREE;
    const near = GRID_KEEP * off;
    const band = CORRIDOR * Math.max(0.5, k);
    const gl = polylineLength(guide);
    const cost = (p: Vec2, q: Vec2): number => {
      const l = dist(p, q);
      if (l === 0) return 0;
      const n = Math.max(1, Math.ceil(l / SAMPLE));
      let wet = 0, road = 0;
      for (let i = 0; i <= n; i++) {
        const x = p.x + ((q.x - p.x) * i) / n, y = p.y + ((q.y - p.y) * i) / n;
        if (x < 0 || y < 0 || x > size || y > size) return Infinity;
        const fd = o.free ? (x - o.free.x) * (x - o.free.x) + (y - o.free.y) * (y - o.free.y) : Infinity;
        if (nearGrid(x, y, fd < f2 ? near : o.gridKeep)) return Infinity;
        if (fd >= f2 && motorMask.at(x, y)) return Infinity;
        if (isWater(x, y)) wet++;
        if (mainMask.at(x, y)) road++;
      }
      let c = 0;
      if (bank(p) !== bank(q)) {
        if (!cross) return Infinity;
        c += CROSS_W;
      }
      const off2 = projectToPolyline(guide, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }).dist - band;
      if (off2 > 0) c += (l * CORRIDOR_W * off2) / band;
      const grade = Math.abs(heightAt(t, q.x, q.y) - heightAt(t, p.x, p.y)) / l;
      return c + l * (1 + GRADE_W * grade) + (l * (WET_W * wet + ROAD_W * road)) / (n + 1) + (wet > 0 && wet <= n ? BANK_W : 0);
    };
    const pts = routeCurved(a, b, {
      minRadius: MIN_RADIUS, cost, maxExpand: Math.max(50000, Math.ceil(EXPAND_PER_M * gl)),
      heuristic: (p) => {
        const pr = projectToPolyline(guide, p);
        return HEURISTIC_W * (gl - pr.s + pr.dist) + (cross && bank(p) !== bankB ? CROSS_W : 0);
      },
    });
    if (!pts) return null;
    const out = simplify(pts, SIMPLIFY_TOL);
    return selfCrosses(out) ? null : out;
  };

  /** Boundary point for a route leaving `from` along dir: slid along that boundary until dry, clear of road nodes and on bank `want` (0 = any). */
  const boundaryTarget = (from: Vec2, dir: Vec2, want: number): Vec2 => {
    const p = rayExitSquare(from, dir, size);
    const onV = p.x <= 0 || p.x >= size;
    const inward = onV ? { x: p.x <= 0 ? 1 : -1, y: 0 } : { x: 0, y: p.y <= 0 ? 1 : -1 };
    for (let o = 0; o <= END_SLIDE; o += 50) {
      for (const sg of o === 0 ? [1] : [1, -1]) {
        const q = onV ? { x: p.x, y: p.y + sg * o } : { x: p.x + sg * o, y: p.y };
        if (q.x < 0 || q.y < 0 || q.x > size || q.y > size) continue;
        let wet = false;
        for (let d = 1; d <= END_DRY && !wet; d += 20) wet = isWater(q.x + inward.x * d, q.y + inward.y * d);
        if (wet) continue;
        if (want && bank({ x: q.x + inward.x, y: q.y + inward.y }) !== want) continue;
        if (roads.nearestNode(q, END_CLEAR) < 0) return q;
      }
    }
    return boundaryEnd(from, dir, size, water, roads);
  };

  const brg = (p: Vec2): number => datan2(p.y - gc.y, p.x - gc.x);
  // Main radials' boundary ends; each is used by at most one motorway end or spur.
  const radialEnds: number[] = [];
  for (const nd of roads.nodes) {
    if (roads.isNodeRemoved(nd.id) || Math.min(nd.x, nd.y, size - nd.x, size - nd.y) > 5) continue;
    if (roads.edgesAt(nd.id).some((id) => roads.edges[id].cls === 'main')) radialEnds.push(nd.id);
  }
  const usedEnds: number[] = [];
  /** Offset line (boundary inwards) BESIDE m off the main radial ending at node `end`, on the side nearer `ref`. */
  const besideLine = (end: number, ref: Vec2[]): Vec2[] | null => {
    const chain = mainChainInward(roads, end, gc);
    if (chain.length < 2) return null;
    const Lc = polylineLength(chain);
    const line = (side: number): Vec2[] => {
      const o: Vec2[] = [];
      for (let sc = 0; sc <= Lc; sc += BESIDE_STEP / 2) {
        const { pt, dir: d } = pointAtChainage(chain, sc);
        o.push({ x: pt.x - d.y * side * BESIDE, y: pt.y + d.x * side * BESIDE });
      }
      return o;
    };
    const near = (o: Vec2[]): number => Math.min(...o.map((q) => ref.length > 1 ? projectToPolyline(ref, q).dist : dist(ref[0], q)));
    const a = line(1), b = line(-1);
    return near(a) <= near(b) ? a : b;
  };

  // ---- inner motorway ----
  // Sides 0..3 = north, east, south, west, travelled clockwise: frame normal of each (its travel direction is the next one's).
  const NRM = [{ x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 }];
  const single = rng.next() < SINGLE_SIDE_P;
  const s0 = rng.int(0, 3);
  const sides = single ? [s0] : [s0, (s0 + 1) % 4];
  // Guide: off from each chosen side, round the corner between two (an arc of radius off), on straight to the boundary.
  const mid: Vec2[] = [];
  sides.forEach((si, idx) => {
    const nr = NRM[si], dr = NRM[(si + 1) % 4];
    const hn = si % 2 === 0 ? hv : hu, hd = si % 2 === 0 ? hu : hv;
    mid.push(G(nr.x * (hn + off) - dr.x * hd, nr.y * (hn + off) - dr.y * hd));
    mid.push(G(nr.x * (hn + off) + dr.x * hd, nr.y * (hn + off) + dr.y * hd));
    if (idx === 0 && sides.length === 2) {
      const c = { x: nr.x * hn + dr.x * hd, y: nr.y * hn + dr.y * hd };
      for (let i = 1; i < ARC_POINTS; i++) {
        const th = ((PI / 2) * i) / ARC_POINTS;
        const ct = dcos(th), st = dsin(th);
        mid.push(G(c.x + off * (nr.x * ct + dr.x * st), c.y + off * (nr.y * ct + dr.y * st)));
      }
    }
  });
  const dFirst = NRM[(sides[0] + 1) % 4], dLast = NRM[(sides[sides.length - 1] + 1) % 4];
  /** The bank most of a side's offset line is on (dry samples), so its end stays on it. */
  const sideBank = (from: Vec2, to: Vec2): number => {
    let n = 0, wetN = 0;
    for (let i = 0; i <= 20; i++) {
      const q = { x: from.x + ((to.x - from.x) * i) / 20, y: from.y + ((to.y - from.y) * i) / 20 };
      if (isWater(q.x, q.y)) wetN += bank(q);
      else n += bank(q);
    }
    return (n !== 0 ? n : wetN) >= 0 ? 1 : -1;
  };
  /** p lies off the middle of a grid side the inner motorway is not on (at any distance). */
  const besideOtherSide = (p: Vec2): boolean => {
    const dx = p.x - gc.x, dy = p.y - gc.y;
    const a = dx * u.x + dy * u.y, b = dx * v.x + dy * v.y;
    return [0, 1, 2, 3].some((si) => {
      if (sides.includes(si)) return false;
      const nr = NRM[si], hn = si % 2 === 0 ? hv : hu, hd = si % 2 === 0 ? hu : hv;
      const nd = a * nr.x + b * nr.y - hn, td = Math.abs(a * nr.y - b * nr.x);
      return nd > 0 && td < hd * SIDE_BAND;
    });
  };
  /** Ways an end leaving corner point c along dir can go: beside a radial ending within END_RADIAL_DEG of that bearing, or straight on. */
  interface EndOpt { id: number; b: number; pref: number }
  const endOptions = (c: Vec2, dir: Vec2, want: number): EndOpt[] => {
    const exit = rayExitSquare(c, dir, size);
    const bx = brg(exit), fromC = (q: Vec2): number => datan2(q.y - c.y, q.x - c.x);
    const out: EndOpt[] = [];
    for (const id of radialEnds) {
      // the radial's end must lie near straight ahead as seen from the corner the end leaves
      const g = bearingGap(fromC(roads.nodes[id]), fromC(exit));
      // a radial on the wanted bank is preferred to one across the river
      if (g < END_RADIAL_DEG * DEG) out.push({ id, b: brg(roads.nodes[id]), pref: g + (bank(roads.nodes[id]) !== want ? END_RADIAL_DEG * DEG : 0) });
    }
    out.sort((p, q) => p.pref - q.pref || p.id - q.id);
    out.push({ id: -1, b: bx, pref: 3 * END_RADIAL_DEG * DEG });
    return out;
  };
  /** Most radial ends (not in `used`) pairwise SPUR_SEP apart and INNER_END_SEP from the bearings `ends` (+ planning margin). */
  const endSep = INNER_END_SEP * DEG, sep = SPUR_SEP * DEG, sepPlan = (SPUR_SEP + SPUR_SEP_MARGIN) * DEG;
  const spurCands = (ends: number[], used: number[], margin: number): { id: number; b: number }[] => radialEnds
    .filter((id) => !used.includes(id))
    .map((id) => ({ id, b: brg(roads.nodes[id]) }))
    .filter((c) => ends.every((e) => bearingGap(c.b, e) >= endSep + margin * DEG));
  const maxSpurs = (cs: { b: number }[]): number => {
    let best = 0;
    const rec = (from: number, acc: number[]): void => {
      best = Math.max(best, acc.length);
      for (let i = from; i < cs.length && best < SPURS[1]; i++) {
        if (acc.every((j) => bearingGap(cs[i].b, cs[j].b) >= sepPlan)) { acc.push(i); rec(i + 1, acc); acc.pop(); }
      }
    };
    rec(0, []);
    return best;
  };
  /** The guide of an end: outward along the radial's offset from END_RADIAL_CLEAR beyond c, then the boundary; or straight on. */
  const endGuide = (c: Vec2, dir: Vec2, want: number, opt: EndOpt): Vec2[] => {
    if (opt.id >= 0) {
      const o = besideLine(opt.id, [c]);
      if (o) {
        const rc = dist(c, gc) + END_RADIAL_CLEAR * Math.max(0.5, k);
        const way: Vec2[] = [];
        for (let i = o.length - 1; i >= 1; i--) if (dist(o[i], gc) > rc && inMap(o[i])) way.push(o[i]);
        // an end must not run along a grid side the inner motorway is not on
        if (way.length && !way.some(besideOtherSide)) {
          const last = way[way.length - 1];
          way.push(boundaryTarget(last, norm({ x: o[0].x - last.x, y: o[0].y - last.y }), bank(roads.nodes[opt.id])));
          return way;
        }
      }
    }
    return [boundaryTarget(c, dir, want)];
  };
  const bank0 = sideBank(mid[0], mid[1]), bank1 = sideBank(mid[mid.length - 2], mid[mid.length - 1]);
  const c0 = mid[0], dir0 = W({ x: -dFirst.x, y: -dFirst.y }), c1 = mid[mid.length - 1], dir1 = W(dLast);
  // End option pairs, best first: room for the most spurs, ends on their sides' banks, the preferred radials.
  const endBank = (e: EndOpt, want: number): number => (e.id >= 0 ? bank(roads.nodes[e.id]) : want);
  const pairs: { a: EndOpt; b: EndOpt; n: number; miss: number; pref: number }[] = [];
  for (const ea of endOptions(c0, dir0, bank0)) {
    for (const eb of endOptions(c1, dir1, bank1)) {
      if (ea.id >= 0 && ea.id === eb.id) continue;
      // planned end bearings shift a little once routed: plan with END_PLAN_MARGIN
      const n = maxSpurs(spurCands([ea.b, eb.b], [ea.id, eb.id], END_PLAN_MARGIN));
      const miss = Number(endBank(ea, bank0) !== bank0) + Number(endBank(eb, bank1) !== bank1);
      pairs.push({ a: ea, b: eb, n, miss, pref: ea.pref + eb.pref });
    }
  }
  pairs.sort((p, q) => q.n - p.n || p.miss - q.miss || p.pref - q.pref || p.a.id - q.a.id || p.b.id - q.b.id);
  let inner: Vec2[] | null = null;
  let firstRouted: { pts: Vec2[]; pr: typeof pairs[number] } | null = null;
  for (const pr of pairs.slice(0, INNER_TRIES)) {
    const pts = routeGuide([...endGuide(c0, dir0, bank0, pr.a).reverse(), ...mid, ...endGuide(c1, dir1, bank1, pr.b)], { gridKeep: GRID_KEEP * off });
    if (!pts) { dropped.push(`inner: ends ${pr.a.id}/${pr.b.id} not routed`); continue; }
    if (pts.some(besideOtherSide)) { dropped.push(`inner: ends ${pr.a.id}/${pr.b.id} run along another grid side`); continue; }
    firstRouted ??= { pts, pr };
    // an alignment with a gap between interchanges that no connector would close is passed over while others remain
    const cr = crossings(roads, pts, isWater);
    const ics = cr.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false }));
    if (!addConnectors(roads, pts, chooseInterchanges(ics).map((i) => ics[i].s), cr, isWater, true).closed) {
      dropped.push(`inner: ends ${pr.a.id}/${pr.b.id} leave an interchange gap`);
      continue;
    }
    inner = pts;
    for (const e of [pr.a, pr.b]) if (e.id >= 0) usedEnds.push(e.id);
    break;
  }
  if (!inner && firstRouted) {
    inner = firstRouted.pts;
    for (const e of [firstRouted.pr.a, firstRouted.pr.b]) if (e.id >= 0) usedEnds.push(e.id);
  }
  if (!inner) {
    dropped.push('inner: no route');
    return { routes: [], connectors: [], dropped };
  }
  motorMask.stamp(inner, MOTOR_CLEAR);
  const innerCum = cumulative(inner);
  const innerL = innerCum[innerCum.length - 1];
  const crIn = crossings(roads, inner, isWater);

  // ---- spurs ----
  // Main radials' boundary ends, with their bearings from the grid centre; candidates keep INNER_END_SEP
  // (+ SPUR_SEP_MARGIN) from the inner motorway's ends (endSep), and SPUR_SEP (+ margin) from each other (sepPlan).
  const innerEnds = [brg(inner[0]), brg(inner[inner.length - 1])];
  const cands = spurCands(innerEnds, usedEnds, SPUR_SEP_MARGIN);
  // The seed picks one set of SPURS[0..1] candidates pairwise sepPlan apart (fewer when none fits).
  const want = rng.int(SPURS[0], SPURS[1]);
  let chosen: number[] = [];
  for (let n = Math.min(want, cands.length); n >= 1 && !chosen.length; n--) {
    const sets: number[][] = [];
    const pick = (from: number, acc: number[]): void => {
      if (acc.length === n) { sets.push(acc.slice()); return; }
      for (let i = from; i < cands.length; i++) {
        if (acc.every((j) => bearingGap(cands[i].b, cands[j].b) >= sepPlan)) { acc.push(i); pick(i + 1, acc); acc.pop(); }
      }
    };
    pick(0, []);
    if (sets.length) chosen = sets[Math.floor(rng.next() * sets.length)];
  }
  // the other candidates (in node order) are backups for a spur that cannot be built
  const backups = cands.map((_, i) => i).filter((i) => !chosen.includes(i));

  interface SpurPlan { s: number; pts: Vec2[]; end: number }
  const branchAt: number[] = [];
  const spurEnds: number[] = [];
  /** Plan a spur beside the radial ending at `end`: branch chainage on the inner, routed points. */
  const planSpur = (end: number): SpurPlan | null => {
    const o = besideLine(end, inner!);
    if (!o) return null;
    const oc = cumulative(o);
    const Lo = oc[oc.length - 1];
    // the stretch of the line outside its last crossing of the inner motorway (seen from the boundary)
    let sCut = Lo;
    for (let i = 1; i < o.length && sCut === Lo; i++) {
      for (let j = 1; j < inner!.length; j++) {
        const x = segIntersect(o[i - 1], o[i], inner![j - 1], inner![j]);
        if (x) { sCut = oc[i - 1] + x.t * (oc[i] - oc[i - 1]); break; }
      }
    }
    const qs: { q: Vec2; so: number }[] = [];
    for (let so = 0; so <= sCut - JOIN_CLEAR; so += 200) {
      const q = pointAtChainage(o, so).pt;
      if (!inMap(q) || isWater(q.x, q.y) || nearGrid(q.x, q.y, SPUR_GRID_KEEP * off) || motorMask.at(q.x, q.y)) continue;
      qs.push({ q, so });
    }
    const keep = Math.max(END_KEEP * k, BRANCH_CLEAR);
    const pairs: { s: number; qi: number; score: number }[] = [];
    for (let s = keep; s <= innerL - keep; s += 100) {
      if (crIn.some((c) => Math.abs(c.s - s) < BRANCH_CLEAR) || branchAt.some((b) => Math.abs(b - s) < IC_MIN + IC_EPS)) continue;
      const { pt, dir } = pointAtChainage(inner!, s);
      qs.forEach((c, qi) => {
        const l = dist(pt, c.q);
        if (l < JOIN_MIN * Math.max(0.5, k) || l > JOIN_MAX * Math.max(0.5, k)) return;
        const sin = Math.abs(((c.q.x - pt.x) * dir.y - (c.q.y - pt.y) * dir.x) / l);
        if (sin < BRANCH_MIN_SIN) return;
        pairs.push({ s, qi, score: l + c.so });
      });
    }
    pairs.sort((a, b) => a.score - b.score || a.s - b.s || a.qi - b.qi);
    let tries = 0;
    for (const pr of pairs) {
      if (tries >= SPUR_TRIES) break;
      const start = pointAtChainage(inner!, pr.s).pt;
      const q = qs[pr.qi];
      // the join leg must stay clear of the grid and other motorways (beyond the branch)
      let ok = true;
      const l = dist(start, q.q);
      for (let d = START_FREE; d <= l && ok; d += SAMPLE) {
        const x = start.x + ((q.q.x - start.x) * d) / l, y = start.y + ((q.q.y - start.y) * d) / l;
        if (motorMask.at(x, y) || nearGrid(x, y, SPUR_GRID_KEEP * off)) ok = false;
      }
      if (!ok) continue;
      tries++;
      const guide = [start, q.q];
      for (let so = q.so - BESIDE_STEP; so > BESIDE_STEP / 2; so -= BESIDE_STEP) guide.push(pointAtChainage(o, so).pt);
      const last = guide[guide.length - 1];
      const outward = dist(o[0], last) > 1 ? { x: o[0].x - last.x, y: o[0].y - last.y } : { x: last.x - gc.x, y: last.y - gc.y };
      guide.push(boundaryTarget(last, norm(outward), 0));
      const pts = routeGuide(guide, { free: start, gridKeep: SPUR_GRID_KEEP * off });
      if (!pts) continue;
      const len = polylineLength(pts);
      if (len < SPUR_MIN * k || len > SPUR_SINUOSITY * dist(pts[0], pts[pts.length - 1])) continue;
      const eb = brg(pts[pts.length - 1]);
      if (innerEnds.some((e) => bearingGap(eb, e) < endSep) || spurEnds.some((e) => bearingGap(eb, e) < sep)) continue;
      return { s: pr.s, pts, end };
    }
    return null;
  };

  const spurs: SpurPlan[] = [];
  const queue = chosen.slice();
  const target = chosen.length;
  let bi = 0;
  while (spurs.length < target && (queue.length || bi < backups.length)) {
    const ci = queue.length ? queue.shift()! : backups[bi++];
    const c = cands[ci];
    if (spurEnds.some((e) => bearingGap(c.b, e) < sepPlan)) continue;
    const sp = planSpur(c.id);
    if (!sp) { dropped.push(`spur at ${(c.b / DEG).toFixed(0)} deg: no route`); continue; }
    spurs.push(sp);
    branchAt.push(sp.s);
    spurEnds.push(brg(sp.pts[sp.pts.length - 1]));
    motorMask.stamp(sp.pts, MOTOR_CLEAR);
  }

  // Inner interchanges: main-road crossings plus the (fixed) branch points.
  const icCands = crIn.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false, pt: c.pt }))
    .concat(spurs.map((b) => ({ s: b.s, fixed: true, pt: pointAtChainage(inner!, b.s).pt })))
    .sort((a, b) => a.s - b.s || Number(a.fixed) - Number(b.fixed) || a.pt.x - b.pt.x || a.pt.y - b.pt.y);
  const picked = chooseInterchanges(icCands).map((i) => icCands[i]);
  const routes: number[][] = [];
  routes.push(roads.addPolyline(inner, 'motorway', MOTORWAY_WIDTH, { snap: CLUSTER_SNAP, gradeSeparated: { junctions: picked.filter((c) => !c.fixed).map((c) => c.pt) } }));
  let innerIcs = picked.map((c) => c.s);
  const connectors: number[][] = [];
  const innerConn = (): void => {
    const conn = addConnectors(roads, inner!, innerIcs, crIn, isWater);
    connectors.push(...conn.ids);
    innerIcs = innerIcs.concat(conn.added).sort((a, b) => a - b);
    if (!conn.closed) dropped.push('inner: interchange gap not closed');
  };
  innerConn();

  let lost = false;
  const placedSpurs: { pts: Vec2[]; ics: number[]; cr: Crossing[] }[] = [];
  for (const sp of spurs) {
    const pts = sp.pts;
    const start = pts[0];
    const cr = crossings(roads, pts, isWater).filter((c) => c.s > BRANCH_CLEAR);
    const rc = [{ s: 0, fixed: true, pt: start }].concat(cr.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false, pt: c.pt })));
    const rp = chooseInterchanges(rc).map((i) => rc[i]);
    const notMotor = (c: Crossing): boolean => c.s > BRANCH_CLEAR && roads.edges[c.eid].cls !== 'motorway';
    // a gap over IC_MAX that no connector would close: drop the spur before anything is added
    if (!addConnectors(roads, pts, rp.map((c) => c.s), cr.filter(notMotor), isWater, true).closed) {
      dropped.push(`spur at ${(brg(pts[pts.length - 1]) / DEG).toFixed(0)} deg: interchange gap not closed`);
      lost = true;
      innerIcs = innerIcs.filter((s) => s !== sp.s);
      continue;
    }
    const ids = roads.addPolyline(pts, 'motorway', MOTORWAY_WIDTH, { snap: BRANCH_SNAP, gradeSeparated: { junctions: rp.filter((c) => !c.fixed).map((c) => c.pt) } });
    const conn = addConnectors(roads, pts, rp.map((c) => c.s), crossings(roads, pts, isWater).filter(notMotor), isWater);
    if (!conn.closed || hooks.failSpurConnectors) {
      // the dry run closed every gap but the real one did not: remove the spur and its connectors
      roads.removeEdges(roads.lineage([...ids, ...conn.ids.flat()]));
      innerIcs = innerIcs.filter((s) => s !== sp.s);
      dropped.push(`spur at ${(brg(pts[pts.length - 1]) / DEG).toFixed(0)} deg: interchange gap not closed`);
      lost = true;
      continue;
    }
    routes.push(ids);
    connectors.push(...conn.ids);
    placedSpurs.push({ pts, ics: rp.map((c) => c.s).concat(conn.added).sort((a, b) => a - b), cr });
  }
  if (lost) innerConn();

  // Every motorway must reach the main network: the inner through an interchange of its own or a spur's.
  const reach = (): boolean => {
    const c = roads.nearestNode(gc, size);
    const comp = c >= 0 ? roads.componentOf(c) : new Set<number>();
    return routes.every((r) => roads.lineage(r).every((id) => roads.isRemoved(id) || (comp.has(roads.edges[id].a) && comp.has(roads.edges[id].b))));
  };
  if (!reach()) {
    // one forced connector on any motorway, keeping the interchange spacing if anywhere possible
    const all = [{ pts: inner, ics: innerIcs, cr: crIn }, ...placedSpurs];
    let done = false;
    for (const gap of [IC_MIN, BRANCH_CLEAR, 0]) {
      for (const r of all) {
        if (done) break;
        const f = forceConnector(roads, r.pts, r.ics, r.cr, isWater, [gap]);
        if (f) { connectors.push(f); done = true; }
      }
      if (done) break;
    }
    if (!done || !reach()) {
      dropped.push('motorways: no connector onto the main network; removed');
      roads.removeEdges(roads.lineage([...routes.flat(), ...connectors.flat()]));
      return { routes: [], connectors: [], dropped };
    }
  }

  // bridged wherever within WATER_BUFFER of water: a later split may bend an edge by up to ~1.2 m (RoadGraph CLUSTER)
  const B = WATER_BUFFER;
  const nearWater = (x: number, y: number): boolean =>
    isWater(x, y) || isWater(x + B, y) || isWater(x - B, y) || isWater(x, y + B) || isWater(x, y - B);
  roads.markCrossings(waterBarrier(nearWater), (e) => e.cls === 'motorway');
  return { routes: routes.map((ids) => roads.lineage(ids)), connectors: connectors.map((ids) => roads.lineage(ids)), dropped };
}
