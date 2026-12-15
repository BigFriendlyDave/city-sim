import { makeRng, deriveSeed } from '../core/rng';
import { dist, pointAtChainage, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import { cumulative, pointAt, slice } from './roadgraph';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import type { RailEdge, RailLine, RailNode, Terrain } from '../model/types';
import { Mask } from './geomutil';
import { GridFrame, ROAD_NEAR } from './rail/cost';
import type { CostCtx } from './rail/cost';
import { planNetwork } from './rail/network';
import { placeStations, wetRuns } from './rail/stations';
import { planLowLevel } from './rail/lowlevel';

export {
  TRUNKS, BRANCHES, LINE_ENDS, MIN_TRUNK_GAP, MAIN_RADIUS, THROAT_RADIUS, THROAT_LEN, TURNOUT_LEN, JUNCTION_MIN, CONNECTOR_MIN,
} from './rail/network';
export { STATION_SPACING, JUNCTION_CLEAR } from './rail/stations';
export { LOWLEVEL, TUNNEL_RADIUS, PORTAL_DIST, UG_REACH, UG_STATIONS } from './rail/lowlevel';

/** At least this many stations at full size (x k): branches are added, up to the most line ends, until there are. */
export const STATION_MIN = 50;
/** Stations keep this far from a motorway (m). */
const STATION_MOTORWAY_CLEAR = 150;
/** Formation half-width (m), and the wider throats at termini and stations. */
const CORRIDOR_R = 12;
const TERMINUS_R = 24;
const STATION_R = 18;
/** Road bridge over rail: abutment each side beyond the formation, and the overall cap (m). */
const ABUTMENT = 10;
const BRIDGE_MAX = 80;
const CELL = 5;
/** Raster cells are tested by centre, so inflate by the half cell diagonal. */
const CELL_SLACK = 3.6;
/** Graph pieces shorter than this (m) are not cut off. */
const MIN_PIECE = 2;
/** A portal's open cutting: the surface track this far out from the portal (m) keeps CUTTING_R clear (m). */
export const CUTTING_LEN = 150;
const CUTTING_R = 24;

/**
 * Railways: two termini just outside the centre grid (north edge, and the river-facing south edge),
 * 4-6 curved trunks out to the map edge (grade-averse, square river crossings, clear of the grid, main
 * roads and earlier track; trunk 1 hugs the river valley), a connector joining a north trunk to a south
 * trunk out of town, branches leaving trunks on turnouts (enough for STATION_MIN stations), stations
 * 1-1.5 km apart along every line (shared track carries one set), lines L1.. from terminus to edge, low-level
 * lines LL1.. (planLowLevel: junction, portal, tunnel under the grid with underground stations, portal, junction),
 * and road bridges where a road crosses the surface track. Tunnels are not in the corridor (roads and plots may
 * cross over them); the open cutting outside each portal is, wider than plain track.
 */
export function buildRail(
  seed: number, t: Terrain, water: Water, centre: Vec2, gridPolygon: Vec2[], roads: RoadGraph,
): { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[]; corridor(x: number, y: number): boolean } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'rail'));
  const isWater = water.isWater;

  const roadMask = new Mask(size), motorMask = new Mask(size);
  for (const e of roads.edges) {
    if (roads.isRemoved(e.id)) continue;
    if (e.cls === 'main' || e.cls === 'motorway') roadMask.stamp(e.pts, ROAD_NEAR);
    if (e.cls === 'motorway') motorMask.stamp(e.pts, STATION_MOTORWAY_CLEAR);
  }
  const ctx: CostCtx = { size, k, t, water, grid: new GridFrame(gridPolygon), roadMask, railMask: new Mask(size) };
  const net = planNetwork(ctx, rng, centre, gridPolygon);
  const { termini, trunks, pieces, junctions } = net;
  const low = planLowLevel(ctx, makeRng(deriveSeed(seed, 'lowlevel')), net, roads);
  const nLow = low.reduce((n, l) => n + l.stations.length, 0);
  for (const l of low) {
    const cum = cumulative(l.pts);
    for (const s of l.stations) net.underground.push(pointAt(l.pts, cum, s));
  }

  // Stations; short of STATION_MIN, more branches while line ends allow.
  const nearMotorway = (x: number, y: number): boolean => motorMask.at(x, y);
  const place = (): ReturnType<typeof placeStations> => placeStations(pieces, junctions, k, isWater, nearMotorway);
  const count = (ps: ReturnType<typeof placeStations>): number => termini.length + nLow + ps.reduce((n, p) => n + p.stations.length, 0);
  let placed = place();
  while (count(placed) < Math.ceil(STATION_MIN * k) && pieces.length < net.ends[1] && net.addBranch()) placed = place();
  pieces.forEach((p, i) => { p.line = `L${i + 1}`; });

  // ---- graph: termini first, then each piece cut at stations, junctions and bridge ends ----
  const nodes: RailNode[] = [];
  const edges: RailEdge[] = [];
  const lines: RailLine[] = pieces.map((p) => ({ id: p.line, kind: 'mainline', nodeIds: [] }));
  termini.forEach((pt, i) => {
    nodes.push({ id: i, x: pt.x, y: pt.y, station: { name: `Station ${i + 1}`, terminus: true, underground: false } });
  });
  let nStation = termini.length;
  /** Junction node ids by `trunk:chainage`. */
  const junctionNode = new Map<string, number>();
  pieces.forEach((pc, pi) => {
    const { cum, runs, stations: stn } = placed[pi];
    const L = cum[cum.length - 1];
    const isTrunk = pc.parent < 0;
    const branchesHere = isTrunk ? pieces.filter((q) => q.parent === pi) : [];
    const jAt = junctions[pi].slice().sort((x, y) => x - y);
    const cuts: { s: number; kind: 'station' | 'junction' | 'cut' }[] = [];
    for (const s of stn) cuts.push({ s, kind: 'station' });
    for (const s of jAt) cuts.push({ s, kind: 'junction' });
    for (const [a, b] of runs) {
      if (a > 0) cuts.push({ s: a, kind: 'cut' });
      if (b < L) cuts.push({ s: b, kind: 'cut' });
    }
    const rank = { station: 0, junction: 1, cut: 2 };
    cuts.sort((p, q) => p.s - q.s || rank[p.kind] - rank[q.kind]);
    const brk: { s: number; kind: 'start' | 'station' | 'junction' | 'cut' }[] = [{ s: 0, kind: 'start' }];
    for (const c of cuts) {
      const last = brk[brk.length - 1];
      if (c.s - last.s < MIN_PIECE || (c.kind === 'cut' && L - c.s < MIN_PIECE)) continue;
      if (c.s > L) continue;
      brk.push(c);
    }
    if (brk[brk.length - 1].s < L - MIN_PIECE / 2) brk.push({ s: L, kind: 'cut' });
    else if (brk.length > 1) brk[brk.length - 1].s = L;
    const line = lines[pi];
    if (!isTrunk) {
      const tl = lines[pc.parent];
      const jn = junctionNode.get(`${pc.parent}:${pc.sJ}`)!;
      line.nodeIds.push(...tl.nodeIds.slice(0, tl.nodeIds.indexOf(jn) + 1));
    } else line.nodeIds.push(pc.terminus);
    const lineIdsAt = (s: number): string[] => {
      const ids = [pc.line];
      for (const q of branchesHere) if (q.sJ >= s) ids.push(q.line);
      return ids.sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
    };
    let prevNode = line.nodeIds[line.nodeIds.length - 1];
    for (let i = 1; i < brk.length; i++) {
      const p = pointAt(pc.pts, cum, brk[i].s);
      const id = nodes.length;
      const node: RailNode = { id, x: p.x, y: p.y };
      if (brk[i].kind === 'station') node.station = { name: `Station ${++nStation}`, terminus: false, underground: false };
      if (brk[i].kind === 'junction') {
        node.junction = true;
        junctionNode.set(`${pi}:${brk[i].s}`, id);
      }
      nodes.push(node);
      const mid = (brk[i - 1].s + brk[i].s) / 2;
      edges.push({
        id: edges.length, a: prevNode, b: id,
        pts: slice(pc.pts, cum, brk[i - 1].s, brk[i].s, pointAt(pc.pts, cum, brk[i - 1].s), p),
        bridge: runs.some(([a, b]) => mid >= a && mid <= b), tunnel: false, lineIds: lineIdsAt(brk[i].s),
      });
      line.nodeIds.push(id);
      prevNode = id;
    }
  });

  // The connector: junction to junction, cut only at bridge ends, carrying no line.
  if (net.connector) {
    const { pts, a, b } = net.connector;
    const na = a.terminus ?? junctionNode.get(`${a.trunk}:${a.s}`)!, nb = junctionNode.get(`${b.trunk}:${b.s}`)!;
    const cum = cumulative(pts);
    const L = cum[cum.length - 1];
    const runs = wetRuns(pts, cum, isWater);
    const brk = [0];
    for (const [x, y] of runs) for (const c of [x, y]) if (c - brk[brk.length - 1] >= MIN_PIECE && L - c >= MIN_PIECE) brk.push(c);
    brk.push(L);
    let prevNode = na;
    for (let i = 1; i < brk.length; i++) {
      const last = i === brk.length - 1;
      const p = last ? { x: nodes[nb].x, y: nodes[nb].y } : pointAt(pts, cum, brk[i]);
      let id = nb;
      if (!last) {
        id = nodes.length;
        nodes.push({ id, x: p.x, y: p.y });
      }
      const mid = (brk[i - 1] + brk[i]) / 2;
      const p0 = i === 1 ? { x: nodes[na].x, y: nodes[na].y } : pointAt(pts, cum, brk[i - 1]);
      edges.push({
        id: edges.length, a: prevNode, b: id, pts: slice(pts, cum, brk[i - 1], brk[i], p0, p),
        bridge: runs.some(([x, y]) => mid >= x && mid <= y), tunnel: false, lineIds: [],
      });
      prevNode = id;
    }
  }

  // Low-level lines: junction to junction, cut at portals, underground stations and bridge ends.
  low.forEach((ll, li) => {
    const { pts, portals: [p0, p1] } = ll;
    const line: RailLine = { id: `LL${li + 1}`, kind: 'lowlevel', nodeIds: [] };
    if (ll.lastResort) line.lastResort = true;
    lines.push(line);
    const nodeOf = (e: (typeof ll.ends)[number]): number => {
      const id = junctionNode.get(`${e.piece}:${e.s}`);
      if (id === undefined) throw new Error(`buildRail: ${line.id} junction at ${e.s} m on piece ${e.piece} was not cut`);
      return id;
    };
    const na = nodeOf(ll.ends[0]), nb = nodeOf(ll.ends[1]);
    const cum = cumulative(pts);
    const L = cum[cum.length - 1];
    // surface bridges only, outside the tunnel
    const runs = wetRuns(pts, cum, isWater)
      .flatMap(([a, b]): [number, number][] => [[a, Math.min(b, p0)], [Math.max(a, p1), b]])
      .filter(([a, b]) => b > a);
    const cuts: { s: number; kind: 'station' | 'portal' | 'cut' }[] = [{ s: p0, kind: 'portal' }, { s: p1, kind: 'portal' }];
    for (const s of ll.stations) cuts.push({ s, kind: 'station' });
    for (const [a, b] of runs) for (const c of [a, b]) cuts.push({ s: c, kind: 'cut' });
    const rank = { portal: 0, station: 1, cut: 2 };
    cuts.sort((p, q) => p.s - q.s || rank[p.kind] - rank[q.kind]);
    const brk: { s: number; kind: string }[] = [{ s: 0, kind: 'start' }];
    for (const c of cuts) if (c.s - brk[brk.length - 1].s >= MIN_PIECE && L - c.s >= MIN_PIECE) brk.push(c);
    brk.push({ s: L, kind: 'end' });
    line.nodeIds.push(na);
    let prevNode = na;
    for (let i = 1; i < brk.length; i++) {
      const last = i === brk.length - 1;
      const p = last ? { x: nodes[nb].x, y: nodes[nb].y } : pointAt(pts, cum, brk[i].s);
      let id = nb;
      if (!last) {
        id = nodes.length;
        const node: RailNode = { id, x: p.x, y: p.y };
        if (brk[i].kind === 'portal') node.portal = true;
        if (brk[i].kind === 'station') node.station = { name: `Station ${++nStation}`, terminus: false, underground: true };
        nodes.push(node);
      }
      const mid = (brk[i - 1].s + brk[i].s) / 2;
      const tunnel = mid > p0 && mid < p1;
      const p0pt = i === 1 ? { x: nodes[na].x, y: nodes[na].y } : pointAt(pts, cum, brk[i - 1].s);
      edges.push({
        id: edges.length, a: prevNode, b: id, pts: slice(pts, cum, brk[i - 1].s, brk[i].s, p0pt, p),
        bridge: !tunnel && runs.some(([a, b]) => mid >= a && mid <= b), tunnel, lineIds: [line.id],
      });
      line.nodeIds.push(id);
      prevNode = id;
    }
  });

  // Corridor raster: formation discs along every surface edge, wider throats at termini and stations.
  const n = Math.ceil(size / CELL);
  const mask = new Uint8Array(n * n);
  const stamp = (cx: number, cy: number, r: number): void => {
    const rr = r + CELL_SLACK, r2 = rr * rr;
    const i0 = Math.max(0, Math.floor((cx - rr) / CELL)), i1 = Math.min(n - 1, Math.floor((cx + rr) / CELL));
    const j0 = Math.max(0, Math.floor((cy - rr) / CELL)), j1 = Math.min(n - 1, Math.floor((cy + rr) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * CELL - cx, dy = (j + 0.5) * CELL - cy;
        if (dx * dx + dy * dy <= r2) mask[j * n + i] = 1;
      }
    }
  };
  const surface = edges.filter((e) => !e.tunnel);
  for (const e of surface) {
    const cum = cumulative(e.pts);
    const L = cum[cum.length - 1];
    const m = Math.max(1, Math.ceil(L / CELL));
    for (let i = 0; i <= m; i++) {
      const p = pointAtChainage(e.pts, (L * i) / m).pt;
      stamp(p.x, p.y, CORRIDOR_R);
    }
  }
  for (const nd of nodes) if (nd.station && !nd.station.underground) stamp(nd.x, nd.y, nd.station.terminus ? TERMINUS_R : STATION_R);
  // portal cuttings: wider, the CUTTING_LEN of surface track outside each portal
  for (const { pts, portals } of low) {
    const cum = cumulative(pts);
    const L = cum[cum.length - 1];
    for (const [from, to] of [[portals[0] - CUTTING_LEN, portals[0]], [portals[1], portals[1] + CUTTING_LEN]]) {
      for (let s = Math.max(0, from); s <= Math.min(L, to); s += CELL) { const q = pointAt(pts, cum, s); stamp(q.x, q.y, CUTTING_R); }
    }
  }
  const corridor = (x: number, y: number): boolean => {
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
    return i >= 0 && j >= 0 && i < n && j < n && mask[j * n + i] === 1;
  };

  // Bridges only where a road really crosses a surface rail edge: centred on the crossing, formation
  // width over sin(angle) plus abutments, capped.
  const railIndex = new SpatialGrid<{ a: Vec2; b: Vec2 }>(size, 100);
  for (const e of surface) {
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      railIndex.insert({ a, b }, { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
    }
  }
  roads.markSpans((pts, cum) => {
    const spans: [number, number, number][] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const l = cum[i] - cum[i - 1];
      if (l === 0) continue;
      for (const r of railIndex.query({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) })) {
        const hit = segIntersect(a, b, r.a, r.b);
        if (!hit) continue;
        const sin = Math.abs((b.x - a.x) * (r.b.y - r.a.y) - (b.y - a.y) * (r.b.x - r.a.x)) / (l * dist(r.a, r.b));
        const half = Math.min(BRIDGE_MAX / 2, (2 * CORRIDOR_R) / Math.max(sin, 0.01) / 2 + ABUTMENT);
        const s = cum[i - 1] + l * hit.t;
        spans.push([s - half, s + half, s]);
      }
    }
    // a road crossing two tracks close together (by a junction) gets one bridge, held to BRIDGE_MAX where
    // that still spans both formations
    spans.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    const out: [number, number][] = [];
    let cur: number[] | null = null;
    const flush = (): void => {
      if (!cur) return;
      const [a, b, lo, hi] = cur;
      const mid = (lo + hi) / 2;
      if (b - a > BRIDGE_MAX && hi - lo + 2 * (CORRIDOR_R + ABUTMENT) <= BRIDGE_MAX) out.push([mid - BRIDGE_MAX / 2, mid + BRIDGE_MAX / 2]);
      else out.push([a, b]);
    };
    for (const [a, b, s] of spans) {
      if (cur && a <= cur[1]) { cur[1] = Math.max(cur[1], b); cur[2] = Math.min(cur[2], s); cur[3] = Math.max(cur[3], s); continue; }
      flush();
      cur = [a, b, s, s];
    }
    flush();
    return out;
  });
  return { nodes, edges, lines, corridor };
}
