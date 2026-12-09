import { makeRng, deriveSeed } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { datan2 } from '../core/dmath';
import { dist, norm, pointAtChainage, polylineLength, projectToPolyline, segIntersect, simplify } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { dryBoundaryPoint, rayExitSquare, traceRadial, waterBarrier } from './mainroads';
import { cumulative } from './roadgraph';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import type { Terrain } from '../model/types';

const DEG = 3.141592653589793 / 180;
export const MOTORWAY_WIDTH = 24;
const MAIN_WIDTH = 14;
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
/** Connector roads (class main) from a motorway to the nearest main road where no crossing serves (m). */
const CONN_MAX = 600;
const CONN_STEP = 50;
/** Radials aim this far along the boundary beside the end of the main radial nearest their bearing (m). */
const BESIDE = 350;
const BESIDE_MAX_DEG = 40;
/** Waypoint spacing along the offset of the main radial (m). */
const BESIDE_STEP = 400;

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
 * CONN_MAX: dry, crossing no other road, leaving the motorway within 30 deg of square. Returns the far end.
 */
function connectorTo(g: RoadGraph, p: Vec2, dir: Vec2, isWater: (x: number, y: number) => boolean): Vec2 | null {
  let best: { q: Vec2; d: number } | null = null;
  const box = { minX: p.x - CONN_MAX, minY: p.y - CONN_MAX, maxX: p.x + CONN_MAX, maxY: p.y + CONN_MAX };
  for (const eid of g.edgesIn(box)) {
    const e = g.edges[eid];
    if (e.cls !== 'main' || e.bridge) continue;
    const pr = projectToPolyline(e.pts, p);
    if (pr.dist > CONN_MAX || pr.dist < 100 || (best && pr.dist >= best.d)) continue;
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
 * interchanges. ics: interchange chainages (ascending); the ends are interchanges if startIc/endIc,
 * else city-boundary ends (no minimum spacing there). New interchanges keep IC_MIN from the others
 * and BRANCH_CLEAR from any crossing.
 */
function addConnectors(
  g: RoadGraph, pts: Vec2[], ics: number[], cr: Crossing[], isWater: (x: number, y: number) => boolean,
): number {
  let added = 0;
  const L = polylineLength(pts);
  const marks = [{ s: 0, ic: ics.length > 0 && ics[0] < 1 }];
  for (const s of ics) if (s >= 1) marks.push({ s, ic: true });
  marks.push({ s: L, ic: false });
  for (let i = 1; i < marks.length; i++) {
    let a = marks[i - 1];
    const b = marks[i];
    while (b.s - a.s > IC_MAX) {
      const lo = a.s + (a.ic ? IC_MIN : 0), hi = Math.min(a.s + IC_MAX, b.s - (b.ic ? IC_MIN : 0));
      const n = Math.ceil((b.s - a.s) / IC_HI);
      const want = Math.min(hi, Math.max(lo, a.s + (b.s - a.s) / n));
      let placed = -1;
      for (let o = 0; o <= hi - lo && placed < 0; o += CONN_STEP) {
        for (const sg of o === 0 ? [1] : [1, -1]) {
          const sc = want + sg * o;
          if (sc < lo || sc > hi || cr.some((c) => Math.abs(c.s - sc) < BRANCH_CLEAR)) continue;
          const { pt, dir } = pointAtChainage(pts, sc);
          const q = connectorTo(g, pt, dir, isWater);
          if (!q) continue;
          if (!g.addPolyline([pt, q], 'main', MAIN_WIDTH, { snap: BRANCH_SNAP }).length) continue;
          placed = sc;
          added++;
          break;
        }
      }
      if (placed < 0) break;
      a = { s: placed, ic: true };
    }
  }
  return added;
}

/**
 * A motorway with no interchange onto the main network (small cities, where no main road crosses
 * it cleanly and it is shorter than IC_MAX) gets one connector interchange: the chainage nearest
 * the middle, BRANCH_CLEAR from any crossing, preferring IC_MIN from the fixed branch points.
 * Returns true when one was added.
 */
function forceConnector(
  g: RoadGraph, pts: Vec2[], fixed: number[], cr: Crossing[], isWater: (x: number, y: number) => boolean,
): boolean {
  const L = polylineLength(pts);
  for (const gap of [IC_MIN, BRANCH_CLEAR, 0]) {
    for (let o = 0; o <= L / 2; o += CONN_STEP) {
      for (const sg of o === 0 ? [1] : [1, -1]) {
        const sc = L / 2 + sg * o;
        if (sc < BRANCH_CLEAR || sc > L - BRANCH_CLEAR) continue;
        if (cr.some((c) => Math.abs(c.s - sc) < BRANCH_CLEAR) || fixed.some((f) => Math.abs(f - sc) < gap)) continue;
        const { pt, dir } = pointAtChainage(pts, sc);
        const q = connectorTo(g, pt, dir, isWater);
        if (q && g.addPolyline([pt, q], 'main', MAIN_WIDTH, { snap: BRANCH_SNAP }).length) return true;
      }
    }
  }
  return false;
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
  // south bank at x = wX: walk south from the grid's latitude until past the river, then off beyond it
  const southBank = (): Vec2 => {
    let y = clamp({ x: wX, y: gc.y }).y;
    for (let i = 0; i < 400 && (water.side({ x: wX, y }) !== -1 || isWater(wX, y)); i++) y = clamp({ x: wX, y: y + 50 }).y;
    return clamp({ x: wX, y: y + off });
  };
  const south = dry(southBank(), v);
  const west = dry(G(-hu - off, 0), { x: -u.x, y: -u.y });
  const arc: Vec2[] = [];
  for (let i = 0; i <= 4; i++) {
    const th = (180 + 22.5 * i) * DEG;
    arc.push(G(-hu + off * dcos(th), -hv + off * dsin(th)));
  }
  const northEnd = G(hu, -hv - off);

  // Legs out to the boundary run BESIDE m off the main radial whose boundary end is nearest their
  // bearing (each main radial used once), so connectors to it stay short.
  const mainEnds: number[] = [];
  for (const nd of roads.nodes) {
    if (roads.isNodeRemoved(nd.id) || Math.min(nd.x, nd.y, size - nd.x, size - nd.y) > 5) continue;
    if (roads.edgesAt(nd.id).some((id) => roads.edges[id].cls === 'main')) mainEnds.push(nd.id);
  }
  const used = new Set<number>();
  /** Offset line (boundary inwards) beside the main radial nearest bearing dir, on ref's side (else dir's). */
  const besideLine = (dir: Vec2, ref: Vec2 | null): Vec2[] | null => {
    const want = datan2(dir.y, dir.x);
    const north = (q: Vec2): boolean => water.side(q) === 1;
    const order: { id: number; d: number }[] = [];
    for (const id of mainEnds) {
      if (used.has(id)) continue;
      const nd = roads.nodes[id];
      let d = Math.abs(datan2(nd.y - gc.y, nd.x - gc.x) - want);
      if (d > 3.141592653589793) d = 2 * 3.141592653589793 - d;
      if (d < BESIDE_MAX_DEG * DEG) order.push({ id, d });
    }
    order.sort((p, q) => p.d - q.d || p.id - q.id);
    let end = -1, chain: Vec2[] = [];
    for (const c of order) {
      const ch = mainChainInward(roads, c.id, gc);
      if (ch.length < 2) continue;
      // with a reference point, the radial's stretch outside it must stay on its bank of the river
      if (ref) {
        const rr = dist(ref, gc);
        if (ch.some((q) => dist(q, gc) > rr && north(q) !== north(ref))) continue;
      }
      end = c.id;
      chain = ch;
      break;
    }
    if (end < 0) return null;
    const Lc = polylineLength(chain);
    const line = (side: number): Vec2[] => {
      const o: Vec2[] = [];
      for (let sc = 0; sc <= Lc; sc += BESIDE_STEP / 2) {
        const { pt, dir: d } = pointAtChainage(chain, sc);
        o.push(clamp({ x: pt.x - d.y * side * BESIDE, y: pt.y + d.x * side * BESIDE }));
      }
      return o;
    };
    let side: number;
    if (ref) {
      const near = (o: Vec2[]): number => Math.min(...o.map((q) => dist(q, ref)));
      side = near(line(1)) <= near(line(-1)) ? 1 : -1;
    } else {
      const o0 = pointAtChainage(chain, 0);
      side = (dir.x * -o0.dir.y + dir.y * o0.dir.x) >= 0 ? 1 : -1;
    }
    used.add(end);
    return line(side);
  };
  /** Waypoints outward along an offset line from ref (only points well outside ref's radius), then the boundary. */
  const outward = (o: Vec2[], ref: Vec2, from: number): Vec2[] => {
    const rr = dist(ref, gc) + 200;
    const way: Vec2[] = [];
    for (let so = from - BESIDE_STEP; so > 0; so -= BESIDE_STEP) {
      const q = pointAtChainage(o, so).pt;
      // never back across the river: the inner motorway crosses it once, west of the grid
      if (dist(q, gc) > rr && water.side(q) === water.side(ref)) way.push(q);
    }
    const last = way.length ? way[way.length - 1] : ref;
    way.push(boundaryEnd(last, norm({ x: o[0].x - last.x, y: o[0].y - last.y }), size, water, roads));
    return way;
  };
  const legOut = (ref: Vec2, dir: Vec2): Vec2[] => {
    const o = besideLine(dir, ref);
    const way = o ? outward(o, ref, projectToPolyline(o, ref).s) : [boundaryEnd(ref, dir, size, water, roads)];
    const lg: Vec2[][] = [];
    let from = ref;
    for (const w of way) { lg.push(traceRadial(t, water, from, w)); from = w; }
    return join(lg);
  };
  const legs: Vec2[][] = [legOut(south, v).reverse(), traceRadial(t, water, south, west)];
  let at = west;
  for (const w of [...arc, northEnd]) { legs.push(traceRadial(t, water, at, w)); at = w; }
  legs.push(legOut(northEnd, u));
  const inner = simplify(join(legs), 1);
  const innerCum = cumulative(inner);
  const innerL = innerCum[innerCum.length - 1];

  // Radials: south-west from the southern leg and/or north-east from the north side, branching
  // where their offset line meets the inner motorway.
  const r = rng.next();
  const wantSW = r < 0.7, wantNE = r < 0.4 || r >= 0.7;
  const crIn = crossings(roads, inner, isWater);
  const sSouth = projectToPolyline(inner, south).s;
  const sNorth0 = projectToPolyline(inner, arc[arc.length - 1]).s;
  const sNorth1 = projectToPolyline(inner, northEnd).s;
  const planBeside = (dir: Vec2, sLo: number, sHi: number): { s: number; way: Vec2[] } | null => {
    const o = besideLine(dir, null);
    if (!o) return null;
    const oc = cumulative(o);
    let hit: { so: number; si: number } | null = null;
    for (let i = 1; i < o.length && !hit; i++) {
      for (let j = 1; j < inner.length; j++) {
        const x = segIntersect(o[i - 1], o[i], inner[j - 1], inner[j]);
        if (x) { hit = { so: oc[i - 1] + x.t * (oc[i] - oc[i - 1]), si: innerCum[j - 1] + x.u * (innerCum[j] - innerCum[j - 1]) }; break; }
      }
    }
    // a meeting point just outside the allowed stretch moves to its end (up to 1 km)
    if (!hit || hit.si < sLo - 1000 || hit.si > sHi + 1000) return null;
    const si = Math.min(sHi, Math.max(sLo, hit.si));
    const sb = clearChainage(si, Math.max(sLo, si - 400), Math.min(sHi, si + 400), crIn);
    return { s: sb, way: outward(o, pointAtChainage(inner, sb).pt, hit.so) };
  };
  const branches: { s: number; dir: Vec2; way: Vec2[] | null }[] = [];
  if (wantSW && sSouth > 400) {
    const dir = norm({ x: v.x - u.x, y: v.y - u.y });
    const pl = planBeside(dir, 300, sSouth);
    branches.push(pl ? { s: pl.s, dir, way: pl.way } : { s: clearChainage(sSouth * 0.6, sSouth * 0.3, sSouth * 0.85, crIn), dir, way: null });
  }
  if (wantNE && sNorth1 - sNorth0 > 200) {
    const dir = norm({ x: u.x - v.x, y: u.y - v.y });
    const pl = planBeside(dir, sNorth0, Math.min(innerL - 400, sNorth1 + 1500));
    const want = sNorth0 + (sNorth1 - sNorth0) * 0.75;
    branches.push(pl ? { s: pl.s, dir, way: pl.way } : { s: clearChainage(want, sNorth0, Math.min(innerL - 400, sNorth1 + 600), crIn), dir, way: null });
  }

  // Inner interchanges: main-road crossings plus the (fixed) branch points.
  const cands = crIn.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false, pt: c.pt }))
    .concat(branches.map((b) => ({ s: b.s, fixed: true, pt: pointAtChainage(inner, b.s).pt })))
    .sort((a, b) => a.s - b.s || Number(a.fixed) - Number(b.fixed) || a.pt.x - b.pt.x || a.pt.y - b.pt.y);
  const picked = chooseInterchanges(cands).map((i) => cands[i]);
  const chosen = picked.filter((c) => !c.fixed).map((c) => c.pt);
  const routes: number[][] = [];
  routes.push(roads.addPolyline(inner, 'motorway', MOTORWAY_WIDTH, { snap: CLUSTER_SNAP, gradeSeparated: { junctions: chosen } }));
  const conns = addConnectors(roads, inner, picked.map((c) => c.s), crIn, isWater);
  if (chosen.length === 0 && conns === 0) forceConnector(roads, inner, picked.map((c) => c.s), crIn, isWater);

  for (const b of branches) {
    const start = pointAtChainage(inner, b.s).pt;
    const way = b.way ?? [boundaryEnd(start, b.dir, size, water, roads)];
    const rlegs: Vec2[][] = [];
    let from = start;
    for (const w of way) { rlegs.push(traceRadial(t, water, from, w)); from = w; }
    const pts = simplify(join(rlegs), 1);
    const cr = crossings(roads, pts, isWater).filter((c) => c.s > BRANCH_CLEAR);
    const rc = [{ s: 0, fixed: true, pt: start }].concat(cr.filter((c) => c.ok).map((c) => ({ s: c.s, fixed: false, pt: c.pt })));
    const rp = chooseInterchanges(rc).map((i) => rc[i]);
    const ch = rp.filter((c) => !c.fixed).map((c) => c.pt);
    routes.push(roads.addPolyline(pts, 'motorway', MOTORWAY_WIDTH, { snap: BRANCH_SNAP, gradeSeparated: { junctions: ch } }));
    addConnectors(roads, pts, rp.map((c) => c.s), crossings(roads, pts, isWater).filter((c) => c.s > BRANCH_CLEAR && roads.edges[c.eid].cls !== 'motorway'), isWater);
  }

  roads.markCrossings(waterBarrier(isWater), (e) => e.cls === 'motorway');
  return { routes: routes.map((ids) => roads.lineage(ids)) };
}
