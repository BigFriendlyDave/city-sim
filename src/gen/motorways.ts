import { makeRng, deriveSeed } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist, norm, pointAtChainage, projectToPolyline, segIntersect, simplify } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { riverYAt } from './centre';
import { dryBoundaryPoint, rayExitSquare, traceRadial, waterBarrier } from './mainroads';
import { cumulative } from './roadgraph';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import type { Terrain } from '../model/types';

const DEG = 3.141592653589793 / 180;
export const MOTORWAY_WIDTH = 24;
/** Inner motorway offset from the grid outline at full size (m); scaled with the city, never under half. */
const OFFSET = 600;
/** Interchange spacing along a motorway (m): hard minimum, preferred band, hard-ish maximum. */
const IC_MIN = 1200;
const IC_LO = 1500;
const IC_HI = 3000;
const IC_MAX = 3500;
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

interface Crossing { s: number; pt: Vec2; main: boolean; ok: boolean }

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
        out.push({ s: cum[i - 1] + r.t * li, pt: r.pt, main, ok: main && !e.bridge && sin >= IC_MIN_SIN && dry && !isWater(r.pt.x, r.pt.y) });
      }
    }
  }
  out.sort((p, q) => p.s - q.s || p.pt.x - q.pt.x || p.pt.y - q.pt.y);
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
      if (best[j] > -Infinity && cands[i].s - cands[j].s >= IC_MIN) {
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

/** Concatenate traced legs, dropping the duplicated joint points. */
function join(legs: Vec2[][]): Vec2[] {
  const out: Vec2[] = [];
  for (const leg of legs) for (const p of leg) if (!out.length || dist(out[out.length - 1], p) > 1) out.push(p);
  return out;
}

/** Chainage near want (stepping outwards by 50 m within [lo, hi]) with no crossing within BRANCH_CLEAR. */
function clearChainage(want: number, lo: number, hi: number, cr: Crossing[]): number {
  for (let o = 0; o <= hi - lo; o += 50) {
    for (const s of o === 0 ? [want] : [want + o, want - o]) {
      if (s < lo || s > hi) continue;
      if (!cr.some((c) => Math.abs(c.s - s) < BRANCH_CLEAR)) return s;
    }
  }
  return want;
}

/**
 * Glasgow-style urban motorways (24 m, class 'motorway'), added grade-separated:
 * - the inner motorway comes in from the southern boundary, crosses the river west of the centre
 *   grid, runs ~600 m (scaled) off the grid's west side, rounds its north-west corner, runs along
 *   the north side and on east to the boundary; legs are traced with the radial steering helper
 *   (traceRadial), so the river crossing goes square-on;
 * - 1-2 radial motorways branch from it, south-west from its southern leg and/or north-east from
 *   its north side, out to the boundary;
 * - interchanges (shared nodes) only where a motorway crosses a main road, 1.2-3.5 km apart along
 *   each motorway (branch junctions count as interchanges); every other crossing with a road is
 *   left without a node and the motorway is carried over it on a bridge piece (RoadGraph
 *   addPolyline gradeSeparated). Railways are built later: buildRail's road-over-rail spans then
 *   bridge the motorway over each railway. Water crossings are bridged here (markCrossings).
 * Returns per motorway (inner first) its edge ids, through splits (ids are invalid after compact()).
 * `centre` is unused (the grid outline places everything); it keeps the stage signature uniform.
 */
export function buildMotorways(
  seed: number, t: Terrain, water: Water, centre: Vec2, gridPolygon: Vec2[], roads: RoadGraph,
): { routes: number[][] } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'motorways'));
  const isWater = water.isWater;
  const off = OFFSET * Math.max(0.5, k);
  const m = 30;
  const clamp = (p: Vec2): Vec2 => ({ x: Math.min(size - m, Math.max(m, p.x)), y: Math.min(size - m, Math.max(m, p.y)) });

  // Grid frame: u along the grid's first side (about east), v across it (about south).
  const [p0, p1, , p3] = gridPolygon;
  const u = norm({ x: p1.x - p0.x, y: p1.y - p0.y });
  const v = norm({ x: p3.x - p0.x, y: p3.y - p0.y });
  const hu = dist(p0, p1) / 2, hv = dist(p0, p3) / 2;
  const gc = {
    x: gridPolygon.reduce((s, p) => s + p.x, 0) / gridPolygon.length,
    y: gridPolygon.reduce((s, p) => s + p.y, 0) / gridPolygon.length,
  };
  const G = (a: number, b: number): Vec2 => clamp({ x: gc.x + u.x * a + v.x * b, y: gc.y + u.y * a + v.y * b });
  const dry = (p: Vec2, step: Vec2): Vec2 => {
    let q = p;
    for (let i = 0; i < 20 && isWater(q.x, q.y); i++) q = clamp({ x: q.x + step.x * 50, y: q.y + step.y * 50 });
    return q;
  };

  // Inner motorway waypoints: south of the river west of the grid, up the west side, round the
  // north-west corner (quarter arc of radius off about the grid corner), along the north side.
  const wX = G(-hu - off, 0).x;
  const south = dry(clamp({ x: wX, y: riverYAt(water, wX) + off }), v);
  const west = dry(G(-hu - off, 0), { x: -u.x, y: -u.y });
  const arc: Vec2[] = [];
  for (let i = 0; i <= 4; i++) {
    const th = (180 + 22.5 * i) * DEG;
    arc.push(G(-hu + off * dcos(th), -hv + off * dsin(th)));
  }
  const northEnd = G(hu, -hv - off);
  const southTarget = boundaryEnd(south, v, size, water, roads);
  const eastTarget = boundaryEnd(northEnd, u, size, water, roads);
  const legs: Vec2[][] = [traceRadial(t, water, south, southTarget).reverse(), traceRadial(t, water, south, west)];
  let at = west;
  for (const w of [...arc, northEnd]) { legs.push(traceRadial(t, water, at, w)); at = w; }
  legs.push(traceRadial(t, water, northEnd, eastTarget));
  const inner = simplify(join(legs), 1);
  const innerCum = cumulative(inner);
  const innerL = innerCum[innerCum.length - 1];

  // Radials: south-west from the southern leg and/or north-east from the north side.
  const r = rng.next();
  const wantSW = r < 0.7, wantNE = r < 0.4 || r >= 0.7;
  const crIn = crossings(roads, inner, isWater);
  const sSouth = projectToPolyline(inner, south).s;
  const sNorth0 = projectToPolyline(inner, arc[arc.length - 1]).s;
  const sNorth1 = projectToPolyline(inner, northEnd).s;
  const branches: { s: number; dir: Vec2 }[] = [];
  if (wantSW && sSouth > 400) {
    branches.push({ s: clearChainage(sSouth * 0.6, sSouth * 0.3, sSouth * 0.85, crIn), dir: norm({ x: v.x - u.x, y: v.y - u.y }) });
  }
  if (wantNE && sNorth1 - sNorth0 > 200) {
    const want = sNorth0 + (sNorth1 - sNorth0) * 0.75;
    branches.push({ s: clearChainage(want, sNorth0, Math.min(innerL - 400, sNorth1 + 600), crIn), dir: norm({ x: u.x - v.x, y: u.y - v.y }) });
  }

  // Inner interchanges: main-road crossings plus the (fixed) branch points.
  const cands = crIn.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false, pt: c.pt }))
    .concat(branches.map((b) => ({ s: b.s, fixed: true, pt: pointAtChainage(inner, b.s).pt })))
    .sort((a, b) => a.s - b.s || Number(a.fixed) - Number(b.fixed));
  const chosen = chooseInterchanges(cands).map((i) => cands[i]).filter((c) => !c.fixed).map((c) => c.pt);
  const routes: number[][] = [];
  routes.push(roads.addPolyline(inner, 'motorway', MOTORWAY_WIDTH, { snap: CLUSTER_SNAP, gradeSeparated: { junctions: chosen } }));

  for (const b of branches) {
    const start = pointAtChainage(inner, b.s).pt;
    const target = boundaryEnd(start, b.dir, size, water, roads);
    const pts = simplify(traceRadial(t, water, start, target), 1);
    const cr = crossings(roads, pts, isWater).filter((c) => c.s > BRANCH_CLEAR);
    const rc = [{ s: 0, fixed: true, pt: start }].concat(cr.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false, pt: c.pt })));
    const ch = chooseInterchanges(rc).map((i) => rc[i]).filter((c) => !c.fixed).map((c) => c.pt);
    routes.push(roads.addPolyline(pts, 'motorway', MOTORWAY_WIDTH, { snap: BRANCH_SNAP, gradeSeparated: { junctions: ch } }));
  }

  roads.markCrossings(waterBarrier(isWater), (e) => e.cls === 'motorway');
  return { routes: routes.map((ids) => roads.lineage(ids)) };
}
