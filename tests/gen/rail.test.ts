import { describe, it, expect, beforeAll } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import type { Water } from '../../src/gen/water';
import { RoadGraph } from '../../src/gen/roadgraph';
import { placeCentre, buildCentreGrid } from '../../src/gen/centre';
import { buildMainRoads, waterBarrier } from '../../src/gen/mainroads';
import { buildMotorways } from '../../src/gen/motorways';
import { buildRail } from '../../src/gen/rail';
import { stationChainages } from '../../src/gen/rail/stations';
import { riverReaches, GridFrame } from '../../src/gen/rail/cost';
import { planNetwork } from '../../src/gen/rail/network';
import { JUNCTION_CLEAR } from '../../src/gen/rail/stations';
import { Mask } from '../../src/gen/geomutil';
import { makeRng, deriveSeed } from '../../src/core/rng';
import { START_DRY } from '../../src/gen/rail/cost';
import { runPipeline } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { dcos, dsin } from '../../src/core/dmath';
import { dist, pointAtChainage, pointInPolygon, polylineLength, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { RailEdge, RailLine, RailNode, Terrain } from '../../src/model/types';

interface Built {
  size: number; w: Water; t?: Terrain; centre?: Vec2; g: RoadGraph; gridPolygon: Vec2[];
  rail: { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[]; corridor(x: number, y: number): boolean };
}

function build(seed: number, size: number): Built {
  const t = generateTerrain(seed, size);
  const w = generateWater(seed, t);
  const { centre, gridAngle, gridPolygon } = placeCentre(seed, t, w);
  const g = new RoadGraph(size);
  buildCentreGrid(seed, t, centre, gridAngle, g, w.isOpenWater);
  buildMainRoads(seed, t, w, centre, g, gridPolygon);
  buildMotorways(seed, t, w, gridPolygon, g);
  const rail = buildRail(seed, t, w, centre, gridPolygon, g);
  return { size, w, t, centre, g, gridPolygon, rail };
}

/**
 * A road clipping the inside of a curved canal bend crosses water twice with a dry gap under 10 m between, and
 * the road builder bridges the gap too: a short piece (<= 25 m) with water within 4 m of both ends.
 */
function isDryGapBridge(pts: Vec2[], length: number, isWater: (x: number, y: number) => boolean): boolean {
  const nearWater = (q: Vec2): boolean => [0, 2, 4].some((d) => [0, 1, 2, 3, 4, 5, 6, 7].some((a) => isWater(q.x + d * dcos(a * 0.7853981633974483), q.y + d * dsin(a * 0.7853981633974483))));
  return length <= 25 && nearWater(pts[0]) && nearWater(pts[pts.length - 1]);
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}
const polyDist = (p: Vec2, poly: Vec2[]): number =>
  Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length])));

function adjacency(r: Built['rail']): Map<number, { to: number; e: RailEdge }[]> {
  const adj = new Map<number, { to: number; e: RailEdge }[]>();
  for (const n of r.nodes) adj.set(n.id, []);
  for (const e of r.edges) { adj.get(e.a)!.push({ to: e.b, e }); adj.get(e.b)!.push({ to: e.a, e }); }
  return adj;
}

type Box = { minX: number; minY: number; maxX: number; maxY: number };
const boxOf = (pts: Vec2[], pad = 0): Box => ({
  minX: Math.min(...pts.map((p) => p.x)) - pad, minY: Math.min(...pts.map((p) => p.y)) - pad,
  maxX: Math.max(...pts.map((p) => p.x)) + pad, maxY: Math.max(...pts.map((p) => p.y)) + pad,
});
const overlap = (a: Box, b: Box): boolean => a.minX <= b.maxX && b.minX <= a.maxX && a.minY <= b.maxY && b.minY <= a.maxY;

/** A line as one polyline from its centre end, with the chainage of each of its nodes. */
interface LinePath { line: RailLine; pts: Vec2[]; at: Map<number, number> }

function linePath(rail: Built['rail'], line: RailLine): LinePath {
  const pts: Vec2[] = [];
  const at = new Map<number, number>();
  let s = 0;
  at.set(line.nodeIds[0], 0);
  for (let i = 1; i < line.nodeIds.length; i++) {
    const a = line.nodeIds[i - 1], b = line.nodeIds[i];
    const e = rail.edges.find((x) => ((x.a === a && x.b === b) || (x.a === b && x.b === a)) && x.lineIds.includes(line.id));
    if (!e) throw new Error(`line ${line.id}: no edge ${a}-${b}`);
    const seg = e.a === a ? e.pts : e.pts.slice().reverse();
    for (let j = pts.length ? 1 : 0; j < seg.length; j++) pts.push(seg[j]);
    s += polylineLength(seg);
    at.set(b, s);
  }
  return { line, pts, at };
}

/** The connector: the chain of edges no line runs, between two junction nodes on lines (null if none). */
function connectorPath(rail: Built['rail']): { pts: Vec2[]; ends: [number, number] } | null {
  const free = rail.edges.filter((e) => e.lineIds.length === 0);
  if (!free.length) return null;
  const deg = new Map<number, number>();
  for (const e of free) for (const n of [e.a, e.b]) deg.set(n, (deg.get(n) ?? 0) + 1);
  const ends = [...deg].filter(([, d]) => d === 1).map(([n]) => n).sort((x, y) => x - y);
  if (ends.length !== 2) throw new Error(`connector has ${ends.length} ends`);
  const pts: Vec2[] = [];
  const used = new Set<number>();
  let at = ends[0];
  while (at !== ends[1]) {
    const e = free.find((x) => !used.has(x.id) && (x.a === at || x.b === at));
    if (!e) throw new Error(`connector breaks off at node ${at}`);
    used.add(e.id);
    const seg = e.a === at ? e.pts : e.pts.slice().reverse();
    for (let j = pts.length ? 1 : 0; j < seg.length; j++) pts.push(seg[j]);
    at = e.a === at ? e.b : e.a;
  }
  if (used.size !== free.length) throw new Error('edges with no line off the connector');
  return { pts, ends: [ends[0], ends[1]] };
}

/** Tightest radius on the connector away from the turnouts at its ends (within 600 m x k), and everywhere. */
function connectorRadii(pts: Vec2[], k: number): { mainline: number; all: number } {
  const sm = samples(pts, 50);
  const L = polylineLength(pts);
  let mainline = Infinity, all = Infinity;
  for (let i = 2; i < sm.length; i++) {
    const r = circumradius(sm[i - 2].p, sm[i - 1].p, sm[i].p);
    const s = sm[i - 1].s;
    all = Math.min(all, r);
    if (s - 50 > 600 * k && L - s - 50 > 600 * k) mainline = Math.min(mainline, r);
  }
  return { mainline, all };
}

/**
 * The connector: junctions on a line from each terminus (away from and facing the river), each 1.5 km x k or more out.
 * Small cities (k < 1) may fall back to junctions nearer the termini, or to one end at a terminus.
 */
function checkConnector(b: Built): Vec2[] {
  const { rail } = b;
  const k = Math.min(1, b.size / 15000);
  const c = connectorPath(rail);
  expect(c, 'connector').not.toBeNull();
  const termOf: number[] = [];
  for (const id of c!.ends) {
    if (k < 1 && rail.nodes[id].station?.terminus) { termOf.push(id); continue; }
    expect(rail.nodes[id].junction, `connector end ${id} is a junction`).toBe(true);
    const l = rail.lines.find((x) => x.nodeIds.includes(id));
    expect(l, `connector end ${id} on a line`).toBeDefined();
    const lp = linePath(rail, l!);
    if (k === 1) expect(lp.at.get(id)!, `connector junction ${id} from its terminus`).toBeGreaterThanOrEqual(1500 - 1);
    termOf.push(l!.nodeIds[0]);
  }
  expect(new Set(termOf).size, 'connector joins lines of both termini').toBe(2);
  // outside the grid (away from a terminus end)
  const termini = rail.nodes.filter((n) => n.station?.terminus);
  for (const { p } of samples(c!.pts, 10)) {
    if (termini.some((n) => dist(n, p) <= 100)) continue;
    expect(pointInPolygon(p, b.gridPolygon), 'connector inside grid').toBe(false);
    expect(polyDist(p, b.gridPolygon), 'connector by grid').toBeGreaterThanOrEqual(40);
  }
  return c!.pts;
}

/** Radius of the circle through three points (Infinity when collinear). */
/**
 * The connector: on both banks (regions), and every unlined bridge over a main river ('river' or, Pittsburgh-like,
 * 'river-b': the nearer, with a point within its half width + 20 m) square-on (>= 60 deg) to that river.
 */
function checkConnectorSquare(b: Built): void {
  const { rail, w } = b;
  const pts = checkConnector(b);
  expect(w.side(pts[0]), 'connector ends on both banks').not.toBe(w.side(pts[pts.length - 1]));
  const rivers = w.bodies.filter((x) => x.id === 'river' || x.id === 'river-b');
  const nearest = (cl: Vec2[], m: Vec2): number => {
    let i = 0;
    for (let j = 1; j < cl.length; j++) if (dist(cl[j], m) < dist(cl[i], m)) i = j;
    return i;
  };
  let free = 0;
  for (const e of rail.edges.filter((x) => x.lineIds.length === 0 && x.bridge)) {
    const a = e.pts[0], c = e.pts[e.pts.length - 1];
    // the bridge's point nearest a main river (a long bridge's midpoint can lie off the water)
    let near = { r: rivers[0], i: 0, d: Infinity };
    for (const r of rivers) {
      for (const q of e.pts) {
        const i = nearest(r.centreline, q), d = dist(r.centreline[i], q);
        if (d < near.d) near = { r, i, d };
      }
    }
    const cl = near.r.centreline, i = near.i;
    if (near.d > near.r.width[i] / 2 + 20) continue;
    free++;
    const t = { x: cl[Math.min(cl.length - 1, i + 1)].x - cl[Math.max(0, i - 1)].x, y: cl[Math.min(cl.length - 1, i + 1)].y - cl[Math.max(0, i - 1)].y };
    const d = { x: c.x - a.x, y: c.y - a.y };
    const sin = Math.abs(t.x * d.y - t.y * d.x) / (Math.hypot(t.x, t.y) * Math.hypot(d.x, d.y));
    expect(sin, `connector bridge ${e.id} over ${near.r.id} angle`).toBeGreaterThanOrEqual(Math.sin(60 * Math.PI / 180));
  }
  expect(free).toBeGreaterThan(0);
}

function circumradius(a: Vec2, b: Vec2, c: Vec2): number {
  const cr = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return cr < 1e-9 ? Infinity : (dist(a, b) * dist(b, c) * dist(a, c)) / (2 * cr);
}

/** Points every d metres along pts, with their chainage. */
function samples(pts: Vec2[], d: number): { p: Vec2; s: number }[] {
  const L = polylineLength(pts);
  const out: { p: Vec2; s: number }[] = [];
  for (let s = 0; s <= L; s += d) out.push({ p: pointAtChainage(pts, s).pt, s });
  return out;
}

/** Tightest radius on a line, split into the mainline (away from termini and junction turnouts) and everywhere. */
function lineRadii(rail: Built['rail'], lp: LinePath, k: number): { mainline: number; all: number } {
  const junctions = lp.line.nodeIds.filter((id) => rail.nodes[id].junction).map((id) => lp.at.get(id)!);
  const sm = samples(lp.pts, 50);
  let mainline = Infinity, all = Infinity;
  for (let i = 2; i < sm.length; i++) {
    const r = circumradius(sm[i - 2].p, sm[i - 1].p, sm[i].p);
    const s = sm[i - 1].s;
    all = Math.min(all, r);
    const nearTerminus = s - 50 <= 1500 * k;
    const nearJunction = junctions.some((j) => Math.abs(s - j) <= 600 * k + 50);
    if (!nearTerminus && !nearJunction) mainline = Math.min(mainline, r);
  }
  return { mainline, all };
}

function connected(rail: Built['rail']): boolean {
  const adj = adjacency(rail);
  const seen = new Set<number>([0]);
  const stack = [0];
  while (stack.length) for (const x of adj.get(stack.pop()!)!) if (!seen.has(x.to)) { seen.add(x.to); stack.push(x.to); }
  return seen.size === rail.nodes.length;
}

/** The suburban lines (L1..), without the low-level lines. */
const mainlines = (r: Built['rail']): RailLine[] => r.lines.filter((l) => l.kind === 'mainline');

const onEdgeOfMap = (p: Vec2, size: number): boolean => Math.min(p.x, p.y, size - p.x, size - p.y) <= 50;

/** Distinct line ends at the map edge. */
function edgeEnds(b: Built): number[] {
  const ends = new Set<number>();
  for (const l of mainlines(b.rail)) {
    const id = l.nodeIds[l.nodeIds.length - 1];
    if (onEdgeOfMap(b.rail.nodes[id], b.size)) ends.add(id);
  }
  return [...ends];
}

/** Station-to-station gaps along lines between plain stations (no terminus, no interchange) outside the grid ring; each pair once. */
function stationGaps(b: Built): number[] {
  const adj = adjacency(b.rail);
  const plain = (id: number): boolean => {
    const n = b.rail.nodes[id];
    return !!n.station && !n.station.terminus && adj.get(id)!.length <= 2 &&
      !pointInPolygon(n, b.gridPolygon) && polyDist(n, b.gridPolygon) > 100;
  };
  const gaps = new Map<string, number>();
  for (const l of mainlines(b.rail)) {
    const lp = linePath(b.rail, l);
    const st = l.nodeIds.filter((id) => b.rail.nodes[id].station);
    for (let i = 1; i < st.length; i++) {
      if (!plain(st[i - 1]) || !plain(st[i])) continue;
      gaps.set(`${Math.min(st[i - 1], st[i])}-${Math.max(st[i - 1], st[i])}`, lp.at.get(st[i])! - lp.at.get(st[i - 1])!);
    }
  }
  return [...gaps.values()];
}

/** Longest run (m) along any line staying within band of the river centreline. */
function riverRun({ rail, w }: Built, band: number): number {
  let best = 0;
  for (const l of rail.lines) {
    let run = 0;
    for (const { p } of samples(linePath(rail, l).pts, 50)) {
      run = w.riverDist(p) <= band ? run + 50 : 0;
      best = Math.max(best, run);
    }
  }
  return best;
}

/**
 * Longest stretch of surface track along any line (or the connector) with consecutive points both within 30 m of
 * the grid outline (m). Tunnels are left out: they run under the grid.
 */
function longestRingRun(b: Built): number {
  const { rail } = b;
  // each line as its run of edges in order, oriented
  const paths: { pts: Vec2[]; tunnel: boolean }[][] = rail.lines.map((l) => l.nodeIds.slice(1).map((id, i) => {
    const a = l.nodeIds[i];
    const e = rail.edges.find((x) => ((x.a === a && x.b === id) || (x.a === id && x.b === a)) && x.lineIds.includes(l.id))!;
    return { pts: e.a === a ? e.pts : e.pts.slice().reverse(), tunnel: e.tunnel };
  }));
  const c = connectorPath(rail);
  if (c) paths.push([{ pts: c.pts, tunnel: false }]);
  let best = 0;
  for (const path of paths) {
    let run = 0;
    for (const { pts, tunnel } of path) {
      for (let i = 1; i < pts.length; i++) {
        const near = !tunnel && polyDist(pts[i - 1], b.gridPolygon) <= 30 && polyDist(pts[i], b.gridPolygon) <= 30;
        run = near ? run + dist(pts[i - 1], pts[i]) : 0;
        best = Math.max(best, run);
      }
    }
  }
  return best;
}

/** Connected; wet edges bridged; bridges end dry; edges meet only at nodes; roads bridged where they cross rail; corridor. */
function check(b: Built, full: boolean): void {
  const { rail, w, g } = b;
  expect(connected(rail)).toBe(true);

  // every rail edge over water is a bridge; every bridge ends on dry ground
  for (const e of rail.edges) {
    if (e.tunnel) continue; // underground: no bridge over anything above
    const L = polylineLength(e.pts);
    let wet = false;
    for (let s = 0; s <= L; s += 3) { const p = pointAtChainage(e.pts, s).pt; if (w.isWater(p.x, p.y)) wet = true; }
    if (wet) expect(e.bridge, `edge ${e.id} wet`).toBe(true);
    if (e.bridge) {
      for (const p of [e.pts[0], e.pts[e.pts.length - 1]]) expect(w.isWater(p.x, p.y), `bridge ${e.id} ends in water`).toBe(false);
    }
  }
  expect(rail.edges.some((e) => e.bridge)).toBe(true);

  const surface = rail.edges.filter((e) => !e.tunnel);
  // corridor covers the centreline and 11 m either side
  for (const e of surface.slice(0, 40)) {
    const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2);
    expect(rail.corridor(m.pt.x, m.pt.y)).toBe(true);
    expect(rail.corridor(m.pt.x - m.dir.y * 11, m.pt.y + m.dir.x * 11)).toBe(true);
  }

  // rail edges only meet at shared nodes
  const boxes = rail.edges.map((e) => boxOf(e.pts, 1));
  for (let i = 0; i < rail.edges.length; i++) {
    for (let j = i + 1; j < rail.edges.length; j++) {
      if (!overlap(boxes[i], boxes[j])) continue;
      const A = rail.edges[i], B = rail.edges[j];
      if (A.tunnel || B.tunnel) continue; // a tunnel passes under (or below another tunnel)
      const shared = [A.a, A.b].filter((n) => n === B.a || n === B.b);
      for (let p = 1; p < A.pts.length; p++) for (let q = 1; q < B.pts.length; q++) {
        const r = segIntersect(A.pts[p - 1], A.pts[p], B.pts[q - 1], B.pts[q]);
        // consecutive edges of one dead-straight line are collinear: segIntersect then returns rounding noise
        const da = { x: A.pts[p].x - A.pts[p - 1].x, y: A.pts[p].y - A.pts[p - 1].y };
        const db = { x: B.pts[q].x - B.pts[q - 1].x, y: B.pts[q].y - B.pts[q - 1].y };
        const cr = da.x * db.y - da.y * db.x;
        if (cr * cr < 1e-12 * (da.x * da.x + da.y * da.y) * (db.x * db.x + db.y * db.y)) continue;
        if (r && !shared.some((n) => dist(r.pt, rail.nodes[n]) < 1)) throw new Error(`rail edges ${A.id} and ${B.id} cross`);
      }
    }
  }

  // road edges crossing rail have a bridge piece at the crossing
  let crossings = 0;
  for (const re of g.edges) {
    const rb = boxOf(re.pts, 1);
    for (let k = 0; k < rail.edges.length; k++) {
      if (!overlap(rb, boxes[k])) continue;
      const ra = rail.edges[k];
      if (ra.tunnel) continue;
      for (let i = 1; i < re.pts.length; i++) {
        for (let j = 1; j < ra.pts.length; j++) {
          if (!segIntersect(re.pts[i - 1], re.pts[i], ra.pts[j - 1], ra.pts[j])) continue;
          crossings++;
          expect(re.bridge, `road ${re.id} crosses rail ${ra.id}`).toBe(true);
        }
      }
    }
  }
  if (full) expect(crossings).toBeGreaterThan(0);

  // converse: a road bridge not over water exists only where it meets a rail edge, and is short
  // (motorways also bridge roads; their grade separation is checked in motorways.test.ts)
  let railBridges = 0;
  for (const re of g.edges) {
    if (!re.bridge || re.cls === 'motorway') continue;
    const L = polylineLength(re.pts);
    /** Wet as the road builder sees it: <= 10 m steps along each segment, each tested by waterBarrier (RoadGraph.markCrossings). */
    const wetAlong = (pts: Vec2[]): boolean => {
      const wetStep = waterBarrier(w.isWater);
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        const m = Math.max(1, Math.ceil(dist(a, b) / 10));
        for (let j = 0; j < m; j++) {
          const p = { x: a.x + ((b.x - a.x) * j) / m, y: a.y + ((b.y - a.y) * j) / m };
          const q = { x: a.x + ((b.x - a.x) * (j + 1)) / m, y: a.y + ((b.y - a.y) * (j + 1)) / m };
          if (wetStep(p, q)) return true;
        }
      }
      return false;
    };
    if (wetAlong(re.pts)) continue;
    if (isDryGapBridge(re.pts, L, w.isWater)) continue;
    // a short dry piece of a water bridge split at a node (a slanted crossing of the canal in town): part of it
    if (L <= 25 && g.edges.some((o) => o.id !== re.id && o.bridge && !g.isRemoved(o.id) && (o.a === re.a || o.b === re.a || o.a === re.b || o.b === re.b) && wetAlong(o.pts))) continue;
    railBridges++;
    const rb = boxOf(re.pts, 1);
    let hits = 0;
    for (let k = 0; k < rail.edges.length; k++) {
      if (!overlap(rb, boxes[k]) || rail.edges[k].tunnel) continue;
      const ra = rail.edges[k];
      let hit = false;
      for (let i = 1; i < re.pts.length && !hit; i++) {
        for (let j = 1; j < ra.pts.length && !hit; j++) hit = !!segIntersect(re.pts[i - 1], re.pts[i], ra.pts[j - 1], ra.pts[j]);
      }
      if (hit) hits++;
    }
    expect(hits).toBeGreaterThan(0);
    // BRIDGE_MAX (80 m); one bridge over two tracks by a junction may be longer where 80 m cannot span both
    // formations (rail.ts markSpans), but never past two spans
    expect(L, `road bridge ${re.id} over ${hits} rail edges`).toBeLessThanOrEqual(hits >= 2 ? 160.5 : 80.5);
  }
  if (full) expect(railBridges).toBeGreaterThan(0);

  // corridor is false well clear of the track (and over tunnels)
  for (const e of surface.slice(0, 40)) {
    const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2);
    const q = { x: m.pt.x - m.dir.y * 20, y: m.pt.y + m.dir.x * 20 };
    const near = surface.some((o) => o.pts.some((p, i) => i > 0 && segDist(q, o.pts[i - 1], p) < 19));
    const byStation = rail.nodes.some((n) => n.station && dist(n, q) < 45);
    // a portal's cutting is wider (24 m) for 150 m outside it
    const byCutting = rail.nodes.some((n) => n.portal && dist(n, q) < 180);
    if (!near && !byStation && !byCutting) expect(rail.corridor(q.x, q.y)).toBe(false);
  }
  for (const e of rail.edges) {
    if (!e.tunnel) continue;
    const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
    const portal = rail.nodes.some((n) => n.portal && dist(n, m) < 60);
    const byTrack = surface.some((o) => o.pts.some((p, i) => i > 0 && segDist(m, o.pts[i - 1], p) < 40));
    if (!portal && !byTrack) expect(rail.corridor(m.x, m.y), `tunnel ${e.id} in the corridor`).toBe(false);
  }
}

/** Lines, line ids on edges, model fields and station rules that hold at every size. */
function checkModel(b: Built): void {
  const { rail } = b;
  const termini = rail.nodes.filter((n) => n.station?.terminus);
  expect(termini.length).toBe(2);
  for (const n of termini) expect(polyDist(n, b.gridPolygon)).toBeLessThanOrEqual(150);
  const main = mainlines(rail), low = rail.lines.filter((l) => l.kind === 'lowlevel');
  expect(main.length).toBeGreaterThanOrEqual(2);
  expect(main.length + low.length).toBe(rail.lines.length);
  // mainlines first (L1..), then the low-level lines (LL1..)
  expect(rail.lines.slice(0, main.length)).toEqual(main);
  main.forEach((l, i) => {
    expect(l.id).toBe(`L${i + 1}`);
    expect(rail.nodes[l.nodeIds[0]].station?.terminus).toBe(true);
    linePath(rail, l); // every consecutive pair is an edge carrying the line
  });
  low.forEach((l, i) => {
    expect(l.id).toBe(`LL${i + 1}`);
    linePath(rail, l);
  });
  checkConnector(b); // edges carrying no line form the connector between the termini' lines
  const lowIds = new Set(low.map((l) => l.id));
  for (const e of rail.edges) {
    // tunnels only on low-level lines
    if (e.tunnel) expect(e.lineIds.length === 1 && lowIds.has(e.lineIds[0]), `tunnel ${e.id} on ${e.lineIds}`).toBe(true);
    for (const id of e.lineIds) {
      const l = rail.lines.find((x) => x.id === id)!;
      const i = l.nodeIds.indexOf(e.a), j = l.nodeIds.indexOf(e.b);
      expect(i >= 0 && j >= 0 && Math.abs(i - j) === 1, `edge ${e.id} on ${id}`).toBe(true);
    }
  }
  // underground stations (and portals) only on low-level lines
  const onLow = new Set(low.flatMap((l) => l.nodeIds));
  for (const n of rail.nodes) if (n.station?.underground || n.portal) expect(onLow.has(n.id), `node ${n.id} on a low-level line`).toBe(true);
  // a low-level line meets other track only at its two end junctions
  for (const l of low) {
    const ends = [l.nodeIds[0], l.nodeIds[l.nodeIds.length - 1]];
    for (const id of ends) expect(rail.nodes[id].junction, `${l.id} ends at a junction`).toBe(true);
    for (const o of rail.lines) {
      if (o === l) continue;
      for (const id of l.nodeIds) if (o.nodeIds.includes(id)) expect(ends.includes(id), `${l.id}/${o.id} share ${id}`).toBe(true);
    }
  }
  // lines share nodes only as a common prefix from their terminus, ending at a junction
  for (const l of main) {
    for (const o of main) {
      if (o === l) continue;
      let p = 0;
      while (p < l.nodeIds.length && p < o.nodeIds.length && l.nodeIds[p] === o.nodeIds[p]) p++;
      if (p > 1) expect(rail.nodes[l.nodeIds[p - 1]].junction, `${l.id}/${o.id} part at a junction`).toBe(true);
      const shared = l.nodeIds.filter((id) => o.nodeIds.includes(id)).length;
      expect(shared, `${l.id}/${o.id} share only a prefix`).toBe(p);
    }
  }
  // stations never on a bridge, never within 200 m of a junction
  const junctions = rail.nodes.filter((n) => n.junction);
  for (const n of rail.nodes) {
    if (!n.station) continue;
    for (const e of rail.edges) if (e.bridge && (e.a === n.id || e.b === n.id)) throw new Error(`station ${n.id} ends bridge ${e.id}`);
    for (const jn of junctions) expect(dist(n, jn), `station ${n.id} by junction ${jn.id}`).toBeGreaterThanOrEqual(200 * Math.min(1, b.size / 15000) - 1);
  }
}

/**
 * Tightest radius on a low-level line: everywhere, and on surface track more than 600 m x k (along the line) from a
 * portal, off its turnouts (600 m x k from its end junctions) and more than 1.5 km x k from a terminus (that track
 * is mainline).
 */
function lowLevelRadii(rail: Built['rail'], lp: LinePath, k: number): { surface: number; all: number } {
  const ids = lp.line.nodeIds;
  const [p0, p1] = ids.filter((id) => rail.nodes[id].portal).map((id) => lp.at.get(id)!);
  const L = polylineLength(lp.pts);
  const termini = rail.nodes.filter((n) => n.station?.terminus);
  const sm = samples(lp.pts, 50);
  let surface = Infinity, all = Infinity;
  for (let i = 2; i < sm.length; i++) {
    const r = circumradius(sm[i - 2].p, sm[i - 1].p, sm[i].p);
    const { s, p } = sm[i - 1];
    all = Math.min(all, r);
    const ease = 600 * k + 50;
    const mainline = (s < p0 - ease || s > p1 + ease) && s > ease && s < L - ease && !termini.some((t) => dist(t, p) <= 1500 * k);
    if (mainline) surface = Math.min(surface, r);
  }
  return { surface, all };
}

/**
 * Low-level lines: 1-2 (at size 6000+), each junction - surface - portal - tunnel - portal - surface - junction;
 * portals dry on the city bank (side 1) 400-1500 m x k from the grid, clear of roads; 2-4 underground stations by the
 * grid, one by a terminus; the throat radius; no bridge in a tunnel; cuttings in the corridor.
 */
function checkLowLevel(b: Built): void {
  const { rail, w, g } = b;
  const k = Math.min(1, b.size / 15000);
  const low = rail.lines.filter((l) => l.kind === 'lowlevel');
  expect(low.length, 'low-level lines').toBeGreaterThanOrEqual(1);
  expect(low.length).toBeLessThanOrEqual(2);
  const termini = rail.nodes.filter((n) => n.station?.terminus);
  for (const l of low) {
    const lp = linePath(rail, l);
    const ids = l.nodeIds;
    const portalAt = ids.map((id, i) => (rail.nodes[id].portal ? i : -1)).filter((i) => i >= 0);
    expect(portalAt.length, `${l.id} portals`).toBe(2);
    const [i0, i1] = portalAt;
    // tunnel between the portals, surface outside them
    for (let i = 1; i < ids.length; i++) {
      const e = rail.edges.find((x) => ((x.a === ids[i - 1] && x.b === ids[i]) || (x.a === ids[i] && x.b === ids[i - 1])) && x.lineIds.includes(l.id))!;
      expect(e.tunnel, `${l.id} edge ${e.id}`).toBe(i > i0 && i <= i1);
      if (e.tunnel) expect(e.bridge, `tunnel ${e.id} bridged`).toBe(false);
    }
    for (const i of portalAt) {
      const n = rail.nodes[ids[i]];
      expect(w.isWater(n.x, n.y), `portal ${n.id} wet`).toBe(false);
      expect(w.side(n), `portal ${n.id} bank`).toBe(1);
      expect(pointInPolygon(n, b.gridPolygon)).toBe(false);
      const d = polyDist(n, b.gridPolygon);
      expect(d, `portal ${n.id} from the grid`).toBeGreaterThanOrEqual(400 * k - 1);
      expect(d, `portal ${n.id} from the grid`).toBeLessThanOrEqual(1500 * k + 1);
      // clear of roads (a road over the cutting is bridged)
      for (const re of g.edges) {
        if (re.bridge) continue;
        for (let j = 1; j < re.pts.length; j++) expect(segDist(n, re.pts[j - 1], re.pts[j]), `portal ${n.id} by road ${re.id}`).toBeGreaterThanOrEqual(30);
      }
      // the cutting: 150 m of surface track outside the portal is in the corridor 20 m either side
      const s0 = lp.at.get(n.id)!;
      const out = i === i0 ? -1 : 1;
      for (let s = 0; s <= 150; s += 10) {
        const m = pointAtChainage(lp.pts, s0 + out * s);
        for (const sd of [1, -1]) expect(rail.corridor(m.pt.x - m.dir.y * 20 * sd, m.pt.y + m.dir.x * 20 * sd), `cutting at ${s} m`).toBe(true);
      }
    }
    // underground stations: 2-4, in the tunnel, inside the grid or within 400 m of it, one by a terminus
    const stations = ids.map((id) => rail.nodes[id]).filter((n) => n.station);
    expect(stations.length, `${l.id} stations`).toBeGreaterThanOrEqual(2);
    expect(stations.length).toBeLessThanOrEqual(4);
    for (const n of stations) {
      expect(n.station!.underground, `station ${n.id} underground`).toBe(true);
      expect(w.isWater(n.x, n.y), `station ${n.id} wet`).toBe(false);
      expect(w.side(n), `station ${n.id} bank`).toBe(1);
      const i = ids.indexOf(n.id);
      expect(i > i0 && i < i1, `station ${n.id} in the tunnel`).toBe(true);
      expect(pointInPolygon(n, b.gridPolygon) || polyDist(n, b.gridPolygon) <= 400, `station ${n.id} by the grid`).toBe(true);
    }
    expect(stations.some((n) => termini.some((t) => dist(n, t) <= 200)), `${l.id} station by a terminus`).toBe(true);
    // curvature: the throat radius throughout; mainline radius on surface track away from portals, turnouts, termini
    const r = lowLevelRadii(rail, lp, k);
    expect(r.all, `${l.id} radius`).toBeGreaterThanOrEqual(190);
    // a last-resort line (below full size only) keeps the throat radius on its surface approach too
    if (l.lastResort) expect(k, `${l.id} last resort at full size`).toBeLessThan(1);
    else expect(r.surface, `${l.id} surface radius`).toBeGreaterThanOrEqual(380);
    // no tunnel crosses under any other track, or another tunnel, within 150 m inside a portal (60 m for a
    // last-resort line)
    const clear = l.lastResort ? 60 : 150;
    for (const i of portalAt) {
      const s0 = lp.at.get(ids[i])!;
      const inward = i === i0 ? 1 : -1;
      const stretch = samples(lp.pts, 5).filter(({ s }) => inward * (s - s0) >= 0 && inward * (s - s0) <= clear).map(({ p }) => p);
      const sb = boxOf(stretch, 1);
      const under: number[] = [];
      for (const e of rail.edges) {
        if (e.lineIds.includes(l.id) || !overlap(sb, boxOf(e.pts, 1))) continue;
        for (let a = 1; a < stretch.length; a++) {
          for (let j = 1; j < e.pts.length; j++) if (segIntersect(stretch[a - 1], stretch[a], e.pts[j - 1], e.pts[j])) under.push(e.id);
        }
      }
      expect(under, `${l.id} portal ${ids[i]}: tunnel under edges`).toEqual([]);
    }
  }
}

describe('rail (full size)', () => {
  const B: Record<number, Built> = {};
  beforeAll(() => { for (const seed of [1, 2, 3]) B[seed] = build(seed, 15000); }, 240000);

  for (const seed of [1, 2, 3]) {
    describe(`seed ${seed}`, () => {
      it('every line curves no tighter than its radius', () => {
        for (const l of mainlines(B[seed].rail)) {
          const r = lineRadii(B[seed].rail, linePath(B[seed].rail, l), 1);
          expect(r.mainline, `${l.id} mainline`).toBeGreaterThanOrEqual(380);
          expect(r.all, `${l.id} overall`).toBeGreaterThanOrEqual(190);
        }
        // low-level lines: mainline radius on surface track away from portals, turnouts and termini
        for (const l of B[seed].rail.lines.filter((x) => x.kind === 'lowlevel')) {
          const r = lowLevelRadii(B[seed].rail, linePath(B[seed].rail, l), 1);
          expect(r.surface, `${l.id} surface`).toBeGreaterThanOrEqual(380);
          expect(r.all, `${l.id} overall`).toBeGreaterThanOrEqual(190);
        }
        // the connector: mainline radius away from its turnouts
        const r = connectorRadii(checkConnector(B[seed]), 1);
        expect(r.mainline, 'connector mainline').toBeGreaterThanOrEqual(380);
        expect(r.all, 'connector overall').toBeGreaterThanOrEqual(190);
      });

      it('the connector crosses the river square-on on a bridge', () => {
        checkConnectorSquare(B[seed]);
      });

      it('6-9 line ends at the map edge, 50-80 stations, spacing 1-1.5 km', () => {
        const b = B[seed];
        const ends = edgeEnds(b);
        expect(ends.length).toBeGreaterThanOrEqual(6);
        expect(ends.length).toBeLessThanOrEqual(9);
        expect(ends.length).toBe(mainlines(b.rail).length);
        const stations = b.rail.nodes.filter((n) => n.station).length;
        expect(stations).toBeGreaterThanOrEqual(50);
        expect(stations).toBeLessThanOrEqual(80);
        const gaps = stationGaps(b);
        expect(gaps.length).toBeGreaterThan(30);
        const inBand = gaps.filter((gp) => gp >= 900 && gp <= 1600).length;
        expect(inBand / gaps.length, `gaps ${gaps.map((x) => Math.round(x)).join(',')}`).toBeGreaterThanOrEqual(0.9);
      });

      it('termini: 2, at the grid edge; no edge follows the grid ring', () => {
        checkModel(B[seed]);
        expect(longestRingRun(B[seed])).toBeLessThanOrEqual(150);
      });

      it('connected; every surface crossing of a road or water is bridged; bridges end dry', () => {
        check(B[seed], true);
      }, 60000);

      it('low-level lines: tunnel between dry city-bank portals, underground stations by the grid', () => {
        checkLowLevel(B[seed]);
      });

      it('a line hugs the river within 800 m for 4 km or more', () => {
        expect(riverRun(B[seed], 800)).toBeGreaterThanOrEqual(4000);
      });

      it('crosses the river on a bridge; lines do not run inside the river', () => {
        const { rail, w } = B[seed];
        expect(rail.edges.some((e) => e.bridge && w.side(e.pts[0]) !== w.side(e.pts[e.pts.length - 1]))).toBe(true);
        let wet = 0, total = 0;
        for (const e of rail.edges) {
          const L = polylineLength(e.pts);
          total += L;
          if (e.bridge) wet += L;
        }
        expect(wet / total).toBeLessThan(0.05);
      });
    });
  }

  it('50-80 stations and 6-9 line ends on seeds 1-10, 21 and 28', () => {
    const low: string[] = [];
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 21, 28]) {
      const b = B[seed] ?? build(seed, 15000);
      const stations = b.rail.nodes.filter((n) => n.station).length;
      const ends = edgeEnds(b).length;
      if (stations < 50 || stations > 80 || ends < 6 || ends > 9) low.push(`seed ${seed}: ${stations} stations, ${ends} ends`);
    }
    expect(low).toEqual([]);
  }, 600000);

  it('holds for seeds 4 and 5', () => {
    for (const seed of [4, 5]) {
      const b = build(seed, 15000);
      checkModel(b);
      check(b, true);
    }
  }, 240000);

  it('is deterministic', () => {
    const a = build(1, 4000), c = build(1, 4000);
    expect(JSON.stringify(a.rail.edges)).toBe(JSON.stringify(c.rail.edges));
    expect(JSON.stringify(a.rail.nodes)).toBe(JSON.stringify(c.rail.nodes));
    expect(JSON.stringify(a.rail.lines)).toBe(JSON.stringify(c.rail.lines));
  }, 60_000); // builds a city: slow under a full parallel run
});

describe('rail in small cities', () => {
  for (const size of [3000, 4000]) {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      it(`builds; 2+ lines reach the edge; termini dry with entrances (seed ${seed}, size ${size})`, () => {
        const p = runPipeline(seed, { size, until: 'transfers' }) as Required<Pipeline>;
        const b: Built = { size, w: p.w, g: p.g, gridPolygon: p.gridPolygon, rail: p.rail };
        expect(edgeEnds(b).length).toBeGreaterThanOrEqual(2);
        expect(connected(b.rail), 'connected').toBe(true);
        checkModel(b);
        const termini = p.rail.nodes.filter((n) => n.station?.terminus);
        const wet = termini.filter((n) => p.w.isWater(n.x, n.y)).map((n) => `${n.id} ${n.x.toFixed(0)},${n.y.toFixed(0)}`);
        expect(wet).toEqual([]);
        for (const n of termini) expect(p.transfers.some((t) => t.kind === 'station_entrance' && t.railNode === n.id), `terminus ${n.id} entrance`).toBe(true);
      }, 60_000); // builds a city: slow under a full parallel run
    }
  }
});

describe('rail at size 6000', () => {
  for (const seed of [1, 2, 3, 4]) {
    it(`connected, with 2+ lines and a connector (seed ${seed})`, () => {
      const b = build(seed, 6000);
      expect(edgeEnds(b).length).toBeGreaterThanOrEqual(2);
      expect(connected(b.rail), 'connected').toBe(true);
      checkModel(b);
    }, 60000);
  }
});

describe('low-level lines at size 6000, seeds 1-20', () => {
  // at least one line from size 6000 up: if the strict rules lay none, the k < 1 last resort does
  for (let seed = 1; seed <= 20; seed++) {
    it(`seed ${seed} has a low-level line`, () => {
      const b = build(seed, 6000);
      expect(b.rail.lines.filter((l) => l.kind === 'lowlevel').length).toBeGreaterThanOrEqual(1);
      checkLowLevel(b);
    }, 60000);
  }
  // the whole network passes check() at seeds 13-20 (branch turnouts that braided with their trunk at 15, 17, 18)
  for (let seed = 13; seed <= 20; seed++) {
    it(`seed ${seed}: network check`, () => check(build(seed, 6000), false), 60000);
  }
  it('seed 26 needs the last resort, and passes under its rules', () => {
    const b = build(26, 6000);
    expect(b.rail.lines.some((l) => l.kind === 'lowlevel' && l.lastResort)).toBe(true);
    checkLowLevel(b);
    check(b, false);
  }, 60000);
});

describe('low-level lines at sizes 6000 and 4000', () => {
  for (const [seed, size] of [[1, 6000], [5, 6000], [8, 6000], [6, 4000]]) {
    it(`a low-level line with portals, tunnel and underground stations (seed ${seed}, size ${size})`, () => {
      const b = build(seed, size);
      checkModel(b);
      checkLowLevel(b);
      check(b, false);
    }, 60000);
  }
});

describe('branch junctions and underground stations', () => {
  it('a branch junction keeps JUNCTION_CLEAR x k from an underground station marked on the network (seed 1)', () => {
    const p = runPipeline(1, { size: 15000, until: 'roads' }) as Required<Pipeline>;
    const make = () => planNetwork(
      { size: 15000, k: 1, t: p.t, water: p.w, grid: new GridFrame(p.gridPolygon), roadMask: new Mask(15000), railMask: new Mask(15000) },
      makeRng(deriveSeed(1, 'rail')), p.centre, p.gridPolygon,
    );
    // where the first extra branch's junction lands with nothing underground
    const n1 = make();
    const before = n1.junctions.map((j) => j.slice());
    expect(n1.addBranch(), 'a branch can be added').toBe(true);
    const added = n1.junctions.flatMap((ss, pi) => ss.filter((s) => !before[pi]?.includes(s)).map((s) => pointAtChainage(n1.pieces[pi].pts, s).pt));
    expect(added.length).toBeGreaterThan(0);
    // an underground station there: the branch goes elsewhere (or not at all)
    const n2 = make();
    n2.underground.push(...added);
    const before2 = n2.junctions.map((j) => j.slice());
    n2.addBranch();
    const added2 = n2.junctions.flatMap((ss, pi) => ss.filter((s) => !before2[pi]?.includes(s)).map((s) => pointAtChainage(n2.pieces[pi].pts, s).pt));
    for (const j of added2) for (const u of added) expect(dist(j, u), 'junction by underground station').toBeGreaterThanOrEqual(JUNCTION_CLEAR - 1);
  }, 120000);
});

describe('riverReaches', () => {
  it('a main river reaches its local half width + START_DRY, not its widest (seeds 1 and 8)', () => {
    for (const seed of [1, 8]) {
      const w = generateWater(seed, generateTerrain(seed, 15000));
      const r = riverReaches(w);
      expect(r.length, `seed ${seed} rivers`).toBe(w.frameB ? 2 : 1);
      const main = w.bodies.find((b) => b.id === 'river')!;
      let s = 0, narrower = 0;
      for (let i = 0; i < main.centreline.length; i++) {
        if (i > 0) s += dist(main.centreline[i - 1], main.centreline[i]);
        expect(r[0].reachAt(s), `seed ${seed} vertex ${i}`).toBeCloseTo(main.width[i] / 2 + START_DRY, 6);
        if (r[0].reachAt(s) < r[0].maxReach - 20) narrower++;
      }
      expect(narrower, 'narrow stretches reach less').toBeGreaterThan(0);
      expect(r[0].maxReach).toBeCloseTo(Math.max(...main.width) / 2 + START_DRY, 6);
    }
  }, 60000);
});

describe('stationChainages', () => {
  const sp = { min: 1000, max: 1500, ideal: 1200 };
  const gaps = (prev: number, st: number[]): number[] => st.map((s, i) => s - (i ? st[i - 1] : prev));

  it('spaces stations within min..max and ends at the far end', () => {
    const st = stationChainages(10000, 0, [], sp);
    expect(st[st.length - 1]).toBe(10000);
    for (const g of gaps(0, st)) { expect(g).toBeGreaterThanOrEqual(1000); expect(g).toBeLessThanOrEqual(1500); }
  });

  it('counts the gap from the previous station before the piece', () => {
    const st = stationChainages(5000, -900, [], sp);
    expect(st[0]).toBeGreaterThanOrEqual(100);
    expect(st[0]).toBeLessThanOrEqual(600);
  });

  it('never places a station in a banned interval', () => {
    const banned: [number, number][] = [[1100, 1400], [5000, 5600]];
    const st = stationChainages(9000, 0, banned, sp);
    for (const s of st) for (const [a, c] of banned) expect(s >= a && s <= c, `station at ${s}`).toBe(false);
  });

  it('a long banned stretch still leaves stations beyond it', () => {
    const st = stationChainages(12000, 0, [[1500, 7500]], sp);
    expect(st.some((s) => s > 7500)).toBe(true);
    expect(st[st.length - 1]).toBe(12000);
    const after = st.filter((s) => s > 7500);
    for (const g of gaps(after[0], after).slice(1)) expect(g).toBeLessThanOrEqual(1500);
  });
});

// ---- Rail follows any river layout (rivers-follow-the-land Task 7)

/** The stage-1 network checks: radii, 50-80 stations, connected, the connector bridging square-on, >= 1 low-level line. */
function networkChecks(b: Built): void {
  for (const l of mainlines(b.rail)) {
    const r = lineRadii(b.rail, linePath(b.rail, l), 1);
    expect(r.mainline, `${l.id} mainline`).toBeGreaterThanOrEqual(380);
    expect(r.all, `${l.id} overall`).toBeGreaterThanOrEqual(190);
  }
  const stations = b.rail.nodes.filter((n) => n.station).length;
  expect(stations, 'stations').toBeGreaterThanOrEqual(50);
  expect(stations, 'stations').toBeLessThanOrEqual(80);
  expect(connected(b.rail), 'connected').toBe(true);
  checkModel(b);
  checkConnectorSquare(b);
  expect(b.rail.lines.filter((l) => l.kind === 'lowlevel').length, 'low-level lines').toBeGreaterThanOrEqual(1);
  checkLowLevel(b);
}

/**
 * Termini in river terms: both in the city's region; one on the grid's side away from the river, one on its
 * river-facing side. Trunk 1 reaches the map edge near the river's exit, on the city's side of it along that edge.
 */
function checkRiverTermini(b: Built): void {
  const { w, rail, centre, t } = b;
  const termini = rail.nodes.filter((n) => n.station?.terminus);
  expect(termini.length).toBe(2);
  const f = w.frame;
  const near = f.pointAt(f.project(centre!).s);
  const toRiver = { x: near.x - centre!.x, y: near.y - centre!.y };
  const facing = termini.map((n) => Math.sign((n.x - centre!.x) * toRiver.x + (n.y - centre!.y) * toRiver.y));
  expect(facing.sort(), 'one terminus away from the river, one facing it').toEqual([-1, 1]);
  for (const n of termini) expect(w.region(n), `terminus ${n.id} region`).toBe(0);
  // trunk 1: a line end on the exit's map edge, within 2 km (x k) of the exit, on the city's side of it
  const k = Math.min(1, b.size / 15000);
  const exit = t!.courses.exit;
  const nrm = f.normalAt(f.length);
  const along = exit.edge === 0 || exit.edge === 2 ? { x: 1, y: 0 } : { x: 0, y: 1 };
  const citySign = Math.sign(nrm.x * along.x + nrm.y * along.y) || 1;
  const ends = mainlines(rail).map((l) => rail.nodes[l.nodeIds[l.nodeIds.length - 1]]);
  const onExitEdge = ends.filter((p) => {
    const off = ((p.x - exit.p.x) * along.x + (p.y - exit.p.y) * along.y) * citySign;
    const edgeGap = exit.edge === 0 ? p.y : exit.edge === 2 ? b.size - p.y : exit.edge === 3 ? p.x : b.size - p.x;
    return edgeGap <= 60 && off > 0 && off <= 2000 * k;
  });
  expect(onExitEdge.length, 'trunk 1 ends by the exit, on the city side').toBeGreaterThanOrEqual(1);
}

describe('rail follows the river', () => {
  /** First seed in 1-48 at full size matching `pick`. */
  const find = (pick: (t: Terrain) => boolean): number => {
    for (let seed = 1; seed <= 48; seed++) if (pick(generateTerrain(seed, 15000))) return seed;
    return -1;
  };
  for (const edge of [0, 1, 2, 3]) {
    it(`rail for entry edge ${edge}`, () => {
      const seed = find((t) => t.courses.entry[0].edge === edge);
      expect(seed, `a seed entering on edge ${edge}`).toBeGreaterThan(0);
      const b = build(seed, 15000);
      networkChecks(b);
      checkRiverTermini(b);
    }, 240000);
  }
  for (const sign of [1, -1]) {
    it(`mirror-image city: cityNormalSign ${sign}`, () => {
      const seed = find((t) => t.courses.cityNormalSign === sign);
      const b = build(seed, 15000);
      networkChecks(b);
      checkRiverTermini(b);
    }, 240000);
  }
  it('Pittsburgh-like seeds 8, 21, 38: the connector crosses both rivers square-on', () => {
    for (const seed of [8, 21, 38]) checkConnectorSquare(build(seed, 15000));
  }, 240000);

  it('every full-size Pittsburgh-like seed in 1-48 still gets a connector', () => {
    for (const seed of [8, 12, 14, 19, 21, 23, 25, 28, 31, 38, 44, 45]) checkConnector(build(seed, 15000));
  }, 900000);

  it('Pittsburgh-like city: rail connected across the regions that hold stations', () => {
    const seed = find((t) => t.courses.kind === 'pittsburgh');
    expect(seed).toBeGreaterThan(0);
    const b = build(seed, 15000);
    expect(connected(b.rail), 'connected').toBe(true);
    const regions = new Set(b.rail.nodes.filter((n) => n.station).map((n) => b.w.region(n)));
    expect(regions.size, 'regions with stations').toBeGreaterThanOrEqual(2);
    checkRiverTermini(b);
  }, 240000);
  for (const size of [3000, 4000, 6000]) {
    it(`size ${size} seeds 1-8: connected${size === 6000 ? ', with a low-level line' : ''}`, () => {
      for (let seed = 1; seed <= 8; seed++) {
        const b = build(seed, size);
        expect(connected(b.rail), `seed ${seed} connected`).toBe(true);
        if (size === 6000) expect(b.rail.lines.some((l) => l.kind === 'lowlevel'), `seed ${seed} low-level`).toBe(true);
      }
    }, 240000);
  }
});
