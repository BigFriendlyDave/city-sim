import { dist } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import { datan2 } from '../../core/dmath';
import { MinHeap } from '../../transit/walk';
import type { RoadGraph } from '../roadgraph';
import type { Pipeline } from '../city';
import type { TransitRoute, TransitStop } from '../../model/types';
import { buildWalkGraph, walkFrom } from '../../transit/walk';
import { BUS_KMH, INTERCHANGE_M, minutesAt } from '../transit';
import { CAMPUS_STOP_M, campusesByEntrance, crossStreetName, districtName, freeCampusName, freeStationName, lineTrack, pickStops, stationsByEntrance } from './stops';
import type { StopRule } from './stops';

export { CAMPUS_STOP_M };

/** Bus routes at full size, and the fewest on any map. */
export const BUS_FULL_MIN = 30, BUS_FULL_MAX = 60, BUS_FLOOR = 3;
/** The coverage walk (m): nearly every address lies within this of a bus stop. */
export const COVER_M = 400;
/** A demand node within this (m, straight line) of a route node counts as served. */
const SERVE_R = 200;
/** Cost per metre on bus roads, before the overlap penalty. */
const MAIN_COST = 1, LOCAL_COST = 1.6;
/** Each route already on an edge adds this to its cost factor. */
const OVERLAP = 0.5;
/** Unserved demand near an edge's far end lowers its cost: factor 1 / (1 + ATTRACT x demand / mean cell demand). */
const ATTRACT = 8;
/** Seed cells (m). */
const CELL = 250;
/** Grid for nearest-node lookups (m). */
const GRID = 200;
/** Radials start at least this far out; cross-town routes keep this far from the centre; radials end within the first. */
const RADIAL_FROM = 1500, CROSS_CLEAR = 600;
/** Cross-town targets lie this far from the seed (m x kk). */
const CROSS_MIN = 2000, CROSS_MAX = 6000;
/** A new route sharing this much of a shorter route's edges is a duplicate. */
const DUP = 0.8;
/** Once the minimum is met, a new route must serve at least this share of all demand. */
const MIN_GAIN = 0.001;
/** Seed cells are scored by unserved demand x (1 + distance from the centre / OUTER_W m x kk): outer suburbs get routes too. */
const OUTER_W = 3000;
/** Seeds tried, best first, for the route to a university's main core. */
const CAMPUS_TRIES = 12;
/** Radials take about this share of the routes; numbers stop at 49. */
const RADIAL_SHARE = 2 / 3, RADIAL_MAX = 49;

/** A bus route's path: road node ids end to end and the edge ids joining them. radial: an outer end (nodes[0]) to the centre. */
export interface BusLine { nodes: number[]; edges: number[]; radial: boolean; demand: number }

/** Route-count bounds for a map of this k (size / 15000). */
export function busCount(k: number): { min: number; max: number } {
  if (k >= 1) return { min: BUS_FULL_MIN, max: BUS_FULL_MAX };
  return { min: Math.max(BUS_FLOOR, Math.round(BUS_FULL_MIN * k * k)), max: Math.max(BUS_FLOOR, Math.round(BUS_FULL_MAX * k * k)) };
}

/**
 * Edge ids buses may use: main and local, not removed, and not on a dead-end branch (a cul-de-sac or close: a street,
 * or a tree of streets, that ends without a loop). Branches are pruned from their tips in. An estate whose streets
 * form a loop stays usable even when a single road leads into it: a bus can end its route there without doubling back.
 */
export function busRoads(g: RoadGraph): Set<number> {
  const usable = (eid: number): boolean => {
    const e = g.edges[eid];
    return !!e && !g.isRemoved(eid) && e.a !== e.b && (e.cls === 'main' || e.cls === 'local');
  };
  const n = g.nodes.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  g.edges.forEach((e, i) => { if (usable(i)) { adj[e.a].push(i); adj[e.b].push(i); } });
  const other = (eid: number, v: number): number => { const e = g.edges[eid]; return e.a === v ? e.b : e.a; };

  // bridges: iterative Tarjan over edges (parallel edges handled by skipping only the parent edge id)
  const disc = new Int32Array(n).fill(-1), low = new Int32Array(n);
  const bridge = new Set<number>();
  let time = 0;
  for (let s = 0; s < n; s++) {
    if (disc[s] >= 0 || !adj[s].length) continue;
    const stack: [number, number, number][] = [[s, -1, 0]]; // node, parent edge, next adjacency index
    disc[s] = low[s] = time++;
    while (stack.length) {
      const top = stack[stack.length - 1];
      const [v, pe] = top;
      if (top[2] < adj[v].length) {
        const eid = adj[v][top[2]++];
        if (eid === pe) continue;
        const w = other(eid, v);
        if (disc[w] < 0) { disc[w] = low[w] = time++; stack.push([w, eid, 0]); }
        else low[v] = Math.min(low[v], disc[w]);
      } else {
        stack.pop();
        if (stack.length) {
          const u = stack[stack.length - 1][0];
          low[u] = Math.min(low[u], low[v]);
          if (low[v] > disc[u]) bridge.add(pe);
        }
      }
    }
  }

  // 2-edge-connected components, and whether each holds a main road (or any road: a loop) inside
  const comp = new Int32Array(n).fill(-1);
  const holdsMain: boolean[] = [];
  const holdsLoop: boolean[] = [];
  let nc = 0;
  for (let s = 0; s < n; s++) {
    if (comp[s] >= 0 || !adj[s].length) continue;
    const c = nc++;
    holdsMain.push(false);
    holdsLoop.push(false);
    comp[s] = c;
    const st = [s];
    while (st.length) {
      const v = st.pop()!;
      for (const eid of adj[v]) {
        if (bridge.has(eid)) continue;
        holdsLoop[c] = true;
        if (g.edges[eid].cls === 'main') holdsMain[c] = true;
        const w = other(eid, v);
        if (comp[w] < 0) { comp[w] = c; st.push(w); }
      }
    }
  }
  // the bridge tree: prune dead-end branches, i.e. leaves (and isolated nodes) with no road inside them (no loop) and no
  // main road on their last bridge; an estate whose streets loop stays, even behind a single entrance
  const treeAdj: number[][] = Array.from({ length: nc }, () => []);
  for (const b of [...bridge].sort((x, y) => x - y)) { const e = g.edges[b]; treeAdj[comp[e.a]].push(b); treeAdj[comp[e.b]].push(b); }
  const liveBridges = treeAdj.map((l) => new Set(l));
  const pruned = new Uint8Array(nc);
  const prunable = (c: number): boolean => {
    if (pruned[c] || holdsMain[c] || holdsLoop[c] || liveBridges[c].size > 1) return false;
    for (const b of liveBridges[c]) if (g.edges[b].cls === 'main') return false;
    return true;
  };
  const queue: number[] = [];
  for (let c = 0; c < nc; c++) if (prunable(c)) queue.push(c);
  const deadBridge = new Set<number>();
  while (queue.length) {
    const c = queue.shift()!;
    if (!prunable(c)) continue;
    pruned[c] = 1;
    for (const b of liveBridges[c]) {
      deadBridge.add(b);
      const e = g.edges[b];
      const d = comp[e.a] === c ? comp[e.b] : comp[e.a];
      liveBridges[d].delete(b);
      if (prunable(d)) queue.push(d);
    }
    liveBridges[c].clear();
  }
  const out = new Set<number>();
  g.edges.forEach((e, i) => {
    if (!usable(i) || deadBridge.has(i)) return;
    if (pruned[comp[e.a]] || pruned[comp[e.b]]) return;
    out.add(i);
  });
  return out;
}

/** Nodes bucketed on a square grid, for nearest and within-radius lookups. */
class NodeGrid {
  private cells = new Map<number, number[]>();
  private readonly w: number;
  constructor(private readonly pts: Vec2[], ids: number[], private readonly cell: number, size: number) {
    this.w = Math.ceil(size / cell) + 1;
    for (const id of ids) {
      const k = this.key(pts[id]);
      const l = this.cells.get(k);
      if (l) l.push(id); else this.cells.set(k, [id]);
    }
  }
  private key(q: Vec2): number { return Math.floor(q.y / this.cell) * this.w + Math.floor(q.x / this.cell); }
  /** Every node within r of q (ids ascending within each cell, cells in row order). */
  within(q: Vec2, r: number, f: (id: number) => void): void {
    const x0 = Math.floor((q.x - r) / this.cell), x1 = Math.floor((q.x + r) / this.cell);
    const y0 = Math.floor((q.y - r) / this.cell), y1 = Math.floor((q.y + r) / this.cell);
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) {
      for (const id of this.cells.get(cy * this.w + cx) ?? []) if (dist(this.pts[id], q) <= r) f(id);
    }
  }
  /** The nearest node to q (ties by id), searching outward ring by ring; -1 if none within maxR. */
  nearest(q: Vec2, maxR: number): number {
    let best = -1, bd = Infinity;
    for (let r = this.cell; r <= maxR + this.cell; r += this.cell) {
      this.within(q, r, (id) => { const d = dist(this.pts[id], q); if (d < bd || (d === bd && id < best)) { bd = d; best = id; } });
      if (best >= 0) {
        // one more ring can still hold a nearer node across a cell edge
        this.within(q, r + this.cell, (id) => { const d = dist(this.pts[id], q); if (d < bd || (d === bd && id < best)) { bd = d; best = id; } });
        return best;
      }
    }
    return -1;
  }
}

const DEG = 180 / Math.PI;

/**
 * The bus routes' paths, chosen greedily by demand: each new route serves the most not-yet-served dwellings and
 * business units it can. Radials run from an outer seed to the centre; cross-town routes from a seed to a district
 * centre, keeping clear of the centre. Then a route ends at each university's main core (unless one already does),
 * past the most routes allowed only by dropping the routes serving least. Returned radials first, then cross-town,
 * each clockwise from north.
 */
export function busLines(seed: number, p: Pipeline): BusLine[] {
  void seed; // the choice is fully determined by the city; the seed is kept for the interface and any later jitter
  const g = p.g;
  const size = g.size;
  const k = size / 15000;
  const kk = Math.max(k, 0.5);
  const c = p.centre;
  const { min, max } = busCount(k);
  const roads = busRoads(g);
  const n = g.nodes.length;
  const adj: number[][] = Array.from({ length: n }, () => []);
  const len = new Float64Array(g.edges.length);
  for (const eid of [...roads].sort((a, b) => a - b)) {
    const e = g.edges[eid];
    adj[e.a].push(eid); adj[e.b].push(eid);
    let s = 0;
    for (let j = 1; j < e.pts.length; j++) s += dist(e.pts[j - 1], e.pts[j]);
    len[eid] = s;
  }
  const busNodes: number[] = [];
  for (let i = 0; i < n; i++) if (adj[i].length) busNodes.push(i);
  if (!busNodes.length) return [];
  const pts = g.nodes as unknown as Vec2[];
  const grid = new NodeGrid(pts, busNodes, GRID, size);
  const toC = (v: number): number => dist(pts[v], c);

  // demand: plots' dwellings and business units, summed per GRID cell at the cell's weighted centre, go to the bus
  // node nearest that centre (one lookup per cell rather than per plot)
  const demand = new Float64Array(n);
  const gw = Math.ceil(size / GRID) + 1;
  const cellW = new Map<number, { w: number; x: number; y: number }>();
  for (const pl of p.plots) {
    const w = pl.dwellings + pl.businessUnits;
    if (!w || !pl.footprint.length) continue;
    let x = 0, y = 0;
    for (const q of pl.footprint) { x += q.x; y += q.y; }
    x /= pl.footprint.length; y /= pl.footprint.length;
    const key = Math.floor(y / GRID) * gw + Math.floor(x / GRID);
    const cw0 = cellW.get(key);
    if (cw0) { cw0.w += w; cw0.x += w * x; cw0.y += w * y; } else cellW.set(key, { w, x: w * x, y: w * y });
  }
  for (const key of [...cellW.keys()].sort((a, b) => a - b)) {
    const { w, x, y } = cellW.get(key)!;
    const v = grid.nearest({ x: x / w, y: y / w }, size);
    if (v >= 0) demand[v] += w;
  }
  const demandNodes = busNodes.filter((v) => demand[v] > 0);
  const dgrid = new NodeGrid(pts, demandNodes, GRID, size);
  let total = 0;
  for (const v of demandNodes) total += demand[v];
  const unserved = Float64Array.from(demand);

  // seed cells
  const cw = Math.ceil(size / CELL) + 1;
  const cellOf = (v: number): number => Math.floor(pts[v].y / CELL) * cw + Math.floor(pts[v].x / CELL);
  const cellNodes = new Map<number, number[]>();
  for (const v of demandNodes) { const k2 = cellOf(v); const l = cellNodes.get(k2); if (l) l.push(v); else cellNodes.set(k2, [v]); }
  const cellSum = new Map<number, number>();
  for (const [k2, l] of cellNodes) cellSum.set(k2, l.reduce((s, v) => s + demand[v], 0));
  const blocked = new Set<number>();
  const cellDist = new Map<number, number>();
  for (const k2 of cellSum.keys()) cellDist.set(k2, dist({ x: ((k2 % cw) + 0.5) * CELL, y: (Math.floor(k2 / cw) + 0.5) * CELL }, c));
  // each bus node's GRID cell of demand nodes, for the pull of unserved demand on route paths
  const dw = Math.ceil(size / GRID) + 1;
  const dcell = (v: number): number => Math.floor(pts[v].y / GRID) * dw + Math.floor(pts[v].x / GRID);
  const dcellUnserved = new Map<number, number>();
  for (const v of demandNodes) dcellUnserved.set(dcell(v), (dcellUnserved.get(dcell(v)) ?? 0) + demand[v]);
  const meanCell = dcellUnserved.size ? total / dcellUnserved.size : 1;
  const nearUnserved = (v: number): number => dcellUnserved.get(dcell(v)) ?? 0;

  const centreNode = grid.nearest(c, size);

  // district centres as targets for cross-town routes
  const targets: number[] = [];
  for (const d of [...p.districts].sort((a, b) => a.id - b.id)) {
    if (!d.polygon.length) continue;
    let x = 0, y = 0;
    for (const q of d.polygon) { x += q.x; y += q.y; }
    const v = grid.nearest({ x: x / d.polygon.length, y: y / d.polygon.length }, size);
    if (v >= 0 && toC(v) > CROSS_CLEAR * kk && !targets.includes(v)) targets.push(v);
  }

  const usage = new Int32Array(g.edges.length);
  const cost = new Float64Array(n).fill(Infinity), parent = new Int32Array(n).fill(-1);
  const touched: number[] = [];
  /** Cheapest path s -> t over bus roads (overlap penalised), optionally keeping clear of the centre; null if none. */
  const path = (s: number, t: number, clear: boolean): { nodes: number[]; edges: number[] } | null => {
    for (const v of touched) { cost[v] = Infinity; parent[v] = -1; }
    touched.length = 0;
    const heap = new MinHeap();
    cost[s] = 0; touched.push(s); heap.push(0, s);
    while (heap.size) {
      const key = heap.peekKey();
      const u = heap.pop();
      if (key > cost[u]) continue;
      if (u === t) break;
      for (const eid of adj[u]) {
        const e = g.edges[eid];
        const v = e.a === u ? e.b : e.a;
        if (clear && toC(v) <= CROSS_CLEAR * kk) continue;
        const pull = 1 / (1 + ATTRACT * nearUnserved(v) / meanCell);
        const nc = cost[u] + len[eid] * (e.cls === 'main' ? MAIN_COST : LOCAL_COST) * (1 + OVERLAP * usage[eid]) * pull;
        if (nc < cost[v] || (nc === cost[v] && parent[v] >= 0 && eid < parent[v])) {
          if (cost[v] === Infinity) touched.push(v);
          if (nc < cost[v]) heap.push(nc, v);
          cost[v] = nc; parent[v] = eid;
        }
      }
    }
    if (!Number.isFinite(cost[t])) return null;
    const nodes = [t], edges: number[] = [];
    for (let v = t; v !== s;) { const eid = parent[v]; const e = g.edges[eid]; v = e.a === v ? e.b : e.a; edges.push(eid); nodes.push(v); }
    nodes.reverse(); edges.reverse();
    return { nodes, edges };
  };
  /** Unserved demand within SERVE_R of any of these nodes, and the demand nodes concerned. */
  const reach = (nodes: number[]): { gain: number; hit: number[] } => {
    const hit = new Set<number>();
    for (const v of nodes) dgrid.within(pts[v], SERVE_R, (d) => { if (unserved[d] > 0) hit.add(d); });
    let gain = 0;
    for (const d of hit) gain += unserved[d];
    return { gain, hit: [...hit] };
  };

  const radialQuota = Math.min(RADIAL_MAX, Math.round(RADIAL_SHARE * max));
  const crossQuota = max - radialQuota;
  const lines: BusLine[] = [];
  const edgeSets: Set<number>[] = [];
  let radials = 0, crosses = 0;
  while (lines.length < max) {
    // the seed: the unblocked cell with the most unserved demand, and its node with the most
    let bestCell = -1, bestSum = 0;
    for (const [k2, sum] of cellSum) {
      if (blocked.has(k2) || sum <= 0) continue;
      const score = sum * (1 + cellDist.get(k2)! / (OUTER_W * kk));
      if (score > bestSum || (score === bestSum && k2 < bestCell)) { bestSum = score; bestCell = k2; }
    }
    if (bestCell < 0) break;
    let sNode = -1;
    for (const v of cellNodes.get(bestCell)!) if (sNode < 0 || unserved[v] > unserved[sNode]) sNode = v;
    const dc = toC(sNode);
    let cand: { nodes: number[]; edges: number[] } | null = null;
    let radial = false;
    // keep the mix: a radial while radials are below their share of the routes so far (counting this one)
    const wantRadial = radials < radialQuota && (crosses >= crossQuota || radials < Math.round(RADIAL_SHARE * (lines.length + 1)));
    if (dc >= RADIAL_FROM * kk && (wantRadial || crosses >= crossQuota)) {
      if (radials < radialQuota) { cand = path(sNode, centreNode, false); radial = true; }
    }
    if (!cand && dc > CROSS_CLEAR * kk && crosses < crossQuota) {
      let t = -1, tg = 0;
      for (const v of targets) {
        const d = dist(pts[v], pts[sNode]);
        if (d < CROSS_MIN * kk || d > CROSS_MAX * kk) continue;
        const gsum = reach([v]).gain;
        if (gsum > tg) { tg = gsum; t = v; }
      }
      if (t >= 0) cand = path(sNode, t, true);
    }
    if (!cand || cand.nodes.length < 2) { blocked.add(bestCell); continue; }
    const { gain, hit } = reach(cand.nodes);
    const es = new Set(cand.edges);
    const dup = edgeSets.some((o) => {
      let sh = 0;
      for (const e of es) if (o.has(e)) sh++;
      return sh / Math.min(o.size, es.size) >= DUP;
    });
    if (dup || gain <= 0) { blocked.add(bestCell); continue; }
    // once the minimum is met, a route that serves too little is skipped (its seed cell blocked), not the end
    if (lines.length >= min && gain < MIN_GAIN * total) { blocked.add(bestCell); continue; }
    for (const d of hit) {
      const k2 = cellOf(d);
      cellSum.set(k2, cellSum.get(k2)! - unserved[d]);
      dcellUnserved.set(dcell(d), dcellUnserved.get(dcell(d))! - unserved[d]);
      unserved[d] = 0;
    }
    for (const e of cand.edges) usage[e]++;
    lines.push({ nodes: cand.nodes, edges: cand.edges, radial, demand: gain });
    edgeSets.push(es);
    if (radial) radials++; else crosses++;
  }

  // campus cores. A university's main core should be a route's end; any other (college) core should have a route
  // passing within CAMPUS_STOP_M walk, so a stop can stand by it. A core without one gets a route, the first that
  // works of: (1) from the seed with the most unserved demand (else the most demand) CROSS_MIN..CROSS_MAX (m x kk)
  // away to the core, cross-town clear of the centre, or a radial if the core lies within CROSS_CLEAR of the centre;
  // (2) a radial from the core, if it lies RADIAL_FROM out; (3) a radial from such a seed through the core to the
  // centre (or through a node within its reach). A main core that gets none of these as an end is still served by a
  // route passing it, if one does.
  const walk = p.universities.length ? buildWalkGraph(g) : null;
  const campusLines = new Set<BusLine>();
  const endsAt = (l: BusLine, t: number): boolean => l.nodes[0] === t || l.nodes[l.nodes.length - 1] === t;
  const passes = (l: BusLine, reach: Map<number, number>): boolean => l.nodes.some((v) => reach.has(v));
  const isDup = (es: Set<number>): boolean => edgeSets.some((o) => {
    let sh = 0;
    for (const e of es) if (o.has(e)) sh++;
    return sh / Math.min(o.size, es.size) >= DUP;
  });
  const addLine = (cand: { nodes: number[]; edges: number[] } | null, radial: boolean): boolean => {
    if (!cand || cand.nodes.length < 2 || new Set(cand.nodes).size !== cand.nodes.length) return false;
    const es = new Set(cand.edges);
    if (isDup(es)) return false;
    const { gain, hit } = reach(cand.nodes);
    for (const d of hit) {
      const k2 = cellOf(d);
      cellSum.set(k2, cellSum.get(k2)! - unserved[d]);
      dcellUnserved.set(dcell(d), dcellUnserved.get(dcell(d))! - unserved[d]);
      unserved[d] = 0;
    }
    for (const e of cand.edges) usage[e]++;
    const line: BusLine = { nodes: cand.nodes, edges: cand.edges, radial, demand: gain };
    lines.push(line);
    campusLines.add(line);
    edgeSets.push(es);
    return true;
  };
  /** Seed nodes (one per seed cell) best first, that `ok` accepts. */
  const campusSeeds = (ok: (v: number) => boolean): number[] => {
    const seeds: { v: number; un: number; all: number }[] = [];
    for (const k2 of [...cellNodes.keys()].sort((a, b) => a - b)) {
      let v = -1;
      for (const x of cellNodes.get(k2)!) if (v < 0 || unserved[x] > unserved[v] || (unserved[x] === unserved[v] && demand[x] > demand[v])) v = x;
      if (!ok(v)) continue;
      const w = 1 + cellDist.get(k2)! / (OUTER_W * kk);
      seeds.push({ v, un: cellSum.get(k2)! * w, all: cellNodes.get(k2)!.reduce((s2, x) => s2 + demand[x], 0) * w });
    }
    return seeds.sort((a, b) => b.un - a.un || b.all - a.all || a.v - b.v).slice(0, CAMPUS_TRIES).map((x) => x.v);
  };
  const cores: { t: number; main: boolean; reach: Map<number, number> }[] = [];
  for (const u of [...p.universities].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    u.cores.forEach((core, i) => {
      const t = adj[core.node]?.length ? core.node : grid.nearest(core.at, size);
      if (t >= 0) cores.push({ t, main: i === 0, reach: walkFrom(walk!, core.node, CAMPUS_STOP_M) });
    });
  }
  for (const { t, main, reach: near } of cores) {
    if (main ? lines.some((l) => endsAt(l, t)) : lines.some((l) => passes(l, near))) continue;
    const radialEnd = toC(t) <= CROSS_CLEAR * kk;
    const far = (v: number): boolean => { const d = dist(pts[v], pts[t]); return d >= CROSS_MIN * kk && d <= CROSS_MAX * kk; };
    let done = campusSeeds((v) => far(v) && (radialEnd ? toC(v) >= RADIAL_FROM * kk : toC(v) > CROSS_CLEAR * kk))
      .some((v) => addLine(path(v, t, !radialEnd), radialEnd));
    if (!done && toC(t) >= RADIAL_FROM * kk) done = addLine(path(t, centreNode, false), true);
    if (!done && !(main && lines.some((l) => passes(l, near)))) {
      // through the core's node, else another bus node within its reach (nearest by walk first): a core on a spur
      // would have the route double back
      const via = [t, ...[...near].filter(([w]) => w !== t && adj[w].length).sort((x, y) => x[1] - y[1] || x[0] - y[0]).map(([w]) => w)].slice(0, CAMPUS_TRIES);
      const seeds = campusSeeds((v) => toC(v) >= RADIAL_FROM * kk && !near.has(v));
      via.some((w) => seeds.some((v) => {
        const a = path(v, w, false);
        const b = a && path(w, centreNode, false);
        return !!b && addLine({ nodes: [...a.nodes, ...b.nodes.slice(1)], edges: [...a.edges, ...b.edges] }, true);
      }));
    }
  }
  // each core keeps a route serving it (for a main core one ending there, else one passing it): if none was added
  // for it, the one serving most demand is kept
  for (const { t, main, reach: near } of cores) {
    let serving = main ? lines.filter((l) => endsAt(l, t)) : [];
    if (!serving.length) serving = lines.filter((l) => passes(l, near));
    if (!serving.length || serving.some((l) => campusLines.has(l))) continue;
    campusLines.add(serving.reduce((a, b) => (b.demand > a.demand ? b : a)));
  }
  // past the most routes allowed, the other routes serving least go (latest first among equals)
  while (lines.length > max) {
    let drop = -1;
    lines.forEach((l, i) => { if (!campusLines.has(l) && (drop < 0 || l.demand <= lines[drop].demand)) drop = i; });
    if (drop < 0) break;
    lines.splice(drop, 1);
  }

  const compass = (v: number): number => { const b = datan2(pts[v].x - c.x, -(pts[v].y - c.y)) * DEG; return b < 0 ? b + 360 : b; };
  const key = (l: BusLine): number => compass(l.radial ? l.nodes[0] : l.nodes[Math.floor(l.nodes.length / 2)]);
  const byCompass = (a: BusLine, b: BusLine): number => key(a) - key(b) || a.nodes[0] - b.nodes[0];
  return [...lines.filter((l) => l.radial).sort(byCompass), ...lines.filter((l) => !l.radial).sort(byCompass)];
}

/** One colour for every bus route: the plain bus lines, stop rings, a picked route and a journey's bus legs. */
export const BUS_COLOUR = '#455a64';
/** Stops every 300-400 m (real metres); bus stops within 60 m of each other are one stop. */
export const BUS_STOPS: StopRule = { min: 300, max: 400, ideal: 350, lastMin: 200, share: 60, carry: true };
/** Minutes between buses, most frequent first: routes ranked by demand take them by quarters. */
export const BUS_HEADWAYS = [10, 12, 15, 20] as const;

/**
 * The bus routes (B<n>, "Bus <n>": radials 1.., cross-town 50..) and their stops (b1..), stops every 300-400 m, shared
 * between bus routes. A stop takes a free station name (rail, subway or tram stop within INTERCHANGE_M walk), else a
 * free campus core name (within CAMPUS_STOP_M walk), else "<street> / <cross street>", else "<street> (<district>)";
 * names are unique among bus stops. A campus core with no stop within CAMPUS_STOP_M walk gets one on a route passing.
 */
export function planBuses(seed: number, p: Pipeline, others: TransitStop[]): { routes: TransitRoute[]; stops: TransitStop[] } {
  const g = p.g;
  const lines = busLines(seed, p);
  const wg = buildWalkGraph(g);
  const stationAt = stationsByEntrance(others);
  const campusAt = campusesByEntrance(p.universities);
  const streetName = new Map(p.streets.map((s) => [s.id, s.name]));

  // public numbers, and headways by demand rank (ties by number)
  let r = 0, x = 0;
  const nums = lines.map((l) => (l.radial ? ++r : 50 + x++));
  const rank = lines.map((_, i) => i).sort((a, b) => lines[b].demand - lines[a].demand || nums[a] - nums[b]);
  const headway: number[] = [];
  rank.forEach((li, i) => { headway[li] = BUS_HEADWAYS[Math.min(BUS_HEADWAYS.length - 1, Math.floor((BUS_HEADWAYS.length * i) / lines.length))]; });

  const stops: TransitStop[] = [];
  const stopAtNode = new Map<number, TransitStop>();
  const taken = new Set<string>();
  const routes: TransitRoute[] = [];
  // bus stops on a grid of BUS_STOPS.share cells, for the crowding check
  const share = BUS_STOPS.share;
  const near = new Map<string, TransitStop[]>();
  const cellKey = (q: Vec2, dx = 0, dy = 0): string => `${Math.floor(q.x / share) + dx},${Math.floor(q.y / share) + dy}`;
  const crowded = (node: number): boolean => {
    const q = g.nodes[node];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      for (const s of near.get(cellKey(q, dx, dy)) ?? []) if (s.entrance !== node && dist(s.at, q) < share) return true;
    }
    return false;
  };
  const claim = (cands: string[]): string => {
    const free = cands.find((c) => !taken.has(c));
    let out = free ?? cands[0];
    for (let i = 2; taken.has(out); i++) out = `${cands[0]} ${i}`;
    taken.add(out);
    return out;
  };
  const nameFor = (node: number, arriving: number): string => {
    const station = freeStationName(wg, stationAt, node, INTERCHANGE_M, taken);
    if (station) { taken.add(station); return station; }
    const campus = freeCampusName(wg, campusAt, node, CAMPUS_STOP_M, taken);
    if (campus) { taken.add(campus); return campus; }
    const ownId = g.edges[arriving]?.streetId;
    const own = ownId ? streetName.get(ownId) : undefined;
    const cross = crossStreetName(g, node, ownId, streetName);
    const dn = districtName(p, node);
    if (own && cross) return claim([`${own} / ${cross}`, `${cross} / ${own}`, ...(dn ? [`${own} / ${cross} (${dn})`] : [])]);
    const one = own ?? cross;
    if (one) return claim(dn ? [`${one} (${dn})`, one] : [one]);
    return claim([dn ?? 'Bus stop']);
  };

  const addStop = (v: number, arriving: number): TransitStop => {
    const q = g.nodes[v];
    const s: TransitStop = { id: `b${stops.length + 1}`, name: nameFor(v, arriving), at: { x: q.x, y: q.y }, entrance: v, routeIds: [] };
    stops.push(s);
    stopAtNode.set(v, s);
    const k2 = cellKey(s.at);
    const l = near.get(k2);
    if (l) l.push(s); else near.set(k2, [s]);
    return s;
  };
  const placed: { id: string; li: number; line: BusLine; track: Vec2[]; cum: number[]; picks: number[] }[] = [];
  lines.forEach((line0, li) => {
    let line = line0;
    const id = `B${nums[li]}`;
    // an end within BUS_STOPS.share of another route's stop moves inward, node by node, so the two do not crowd
    let a = 0, b = line.nodes.length - 1;
    while (b - a > 1 && crowded(line.nodes[a])) a++;
    while (b - a > 1 && crowded(line.nodes[b])) b--;
    line = { ...line, nodes: line.nodes.slice(a, b + 1), edges: line.edges.slice(a, b) };
    const { track, cum } = lineTrack(g, line);
    // trimming stops at two nodes: an end still crowded there gets no stop of its own; a route left with under two stops is dropped
    const all = pickStops(cum, line.nodes, BUS_STOPS, (v) => stopAtNode.has(v), crowded, (v) => g.degree(v));
    const picks = all.filter((j, n) => (n > 0 && n < all.length - 1) || stopAtNode.has(line.nodes[j]) || !crowded(line.nodes[j]));
    if (picks.length < 2) return;
    for (const j of picks) {
      const v = line.nodes[j];
      const s = stopAtNode.get(v) ?? addStop(v, line.edges[j > 0 ? j - 1 : 0]);
      if (!s.routeIds.includes(id)) s.routeIds.push(id);
    }
    placed.push({ id, li, line, track, cum, picks });
  });

  // every campus core gets a bus stop within CAMPUS_STOP_M walk: where none arose, one is added at the nearest node
  // (by walk; then route, then node order) of a route passing within reach, if it can stand there: clear of other
  // stops by BUS_STOPS.share and at least BUS_STOPS.lastMin along the route from the stops either side
  for (const u of [...p.universities].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    for (const core of u.cores) {
      const reach = walkFrom(wg, core.node, CAMPUS_STOP_M);
      if ([...reach.keys()].some((v) => stopAtNode.has(v))) continue;
      let best: { m: number; r: number; j: number; n: number } | null = null;
      placed.forEach((pr, r) => {
        for (let n = 1; n < pr.picks.length; n++) {
          const lo = pr.picks[n - 1], hi = pr.picks[n];
          for (let j = lo + 1; j < hi; j++) {
            const v = pr.line.nodes[j];
            const m = reach.get(v);
            if (m === undefined || crowded(v)) continue;
            if (pr.cum[j] - pr.cum[lo] < BUS_STOPS.lastMin || pr.cum[hi] - pr.cum[j] < BUS_STOPS.lastMin) continue;
            if (!best || m < best.m) best = { m, r, j, n };
          }
        }
      });
      if (!best) continue;
      const { r, j, n } = best as { m: number; r: number; j: number; n: number };
      const pr = placed[r];
      const s = addStop(pr.line.nodes[j], pr.line.edges[j - 1]);
      s.routeIds.push(pr.id);
      pr.picks.splice(n, 0, j);
    }
  }

  for (const { id, li, line, track, cum, picks } of placed) {
    const stopIds = picks.map((j) => stopAtNode.get(line.nodes[j])!.id);
    const minutes = picks.slice(1).map((j, n) => minutesAt(cum[j] - cum[picks[n]], BUS_KMH));
    routes.push({ id, mode: 'bus', name: `Bus ${nums[li]}`, colour: BUS_COLOUR, stopIds, loop: false, headway: headway[li], track, minutes });
  }
  for (const s of stops) s.routeIds.sort();
  return { routes, stops };
}
