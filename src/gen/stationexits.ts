import { dist, pointAtChainage, polylineLength, projectToPolyline, segIntersect } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { Plot, Street } from '../model/types';
import { MinHeap } from '../transit/walk';
import type { Pipeline } from './city';
import { polyBox, segDist2 } from './plotgeom';
import type { RoadGraph } from './roadgraph';
import { STATION_PLOT_R } from './transfers';

// Second station exits. A surface station has one path, to a street on one side of its line; where a street close by
// in a straight line is a long walk away, it gets a second footpath there, round whatever stands in the way. Nothing
// else is moved or removed, and where no path fits the station stays as it is.

/** Cut off: a street node within this distance straight (m), but further than WALK_MAX on foot. */
const NEAR = 300;
const WALK_MAX = 600;
/** Longest second path (m). */
const PATH_MAX = 450;
/** Footpath width (m), and the gap kept between its edge and any building (m). */
const PATH_W = 3;
const BUILDING_CLEAR = 1.4;
/** Distance (m) the path's centre line keeps from surface track, and beyond the edge of a motorway or road bridge. */
const TRACK_CLEAR = 6;
const ROAD_CLEAR = 2;
/** Within this distance of the station (m) the path may cross the track: the way out on the far side, on the level. */
const ON_STATION = 24;
/** Search grid: cell (m) and cells each side of the station (360 m). */
const CELL = 4;
const HALF = 90;
const N = 2 * HALF + 1;
/** A grid path may be up to about 8% longer than the line it straightens to (m). */
const GRID_MAX = PATH_MAX * 1.09;
/** Each grid point lists the obstacles within this much of their clearance (m): enough for segments sampled every SAMPLE. */
const MARGIN = 4;
const SAMPLE = 2;
/** Obstacles are sorted into buckets this wide (m), so a grid point is worked out only when the search gets to it. */
const BUCKET = 16;
/** Plots are indexed only near cut-off stations, found on this coarse lattice (m). */
const BLOCK = 250;
const SQRT2 = 1.4142135623730951;

export interface StationExit {
  railNode: number;
  /** The path's footpath edges (ascending id), from the station's road node to `to`. */
  edgeIds: number[];
  /** The street node it was built to. */
  to: number;
}

/** Something the path's centre line must stay `r` from: a segment of a building, road or track. */
interface Obstacle { a: Vec2; b: Vec2; r: number; track: boolean }

function segSegDist2(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  if (segIntersect(a, b, c, d)) return 0;
  return Math.min(
    segDist2(a.x, a.y, c.x, c.y, d.x, d.y), segDist2(b.x, b.y, c.x, c.y, d.x, d.y),
    segDist2(c.x, c.y, a.x, a.y, b.x, b.y), segDist2(d.x, d.y, a.x, a.y, b.x, b.y),
  );
}

/** The parts of a-b further than ON_STATION from v: none, one or two segments. */
function offStation(a: Vec2, b: Vec2, v: Vec2): [Vec2, Vec2][] {
  const dx = b.x - a.x, dy = b.y - a.y, fx = a.x - v.x, fy = a.y - v.y;
  const A = dx * dx + dy * dy, B = fx * dx + fy * dy, C = fx * fx + fy * fy - ON_STATION * ON_STATION;
  const disc = B * B - A * C;
  if (A === 0) return C > 0 ? [[a, b]] : [];
  if (disc <= 0) return [[a, b]];
  const root = Math.sqrt(disc);
  const at = (t: number): Vec2 => ({ x: a.x + dx * t, y: a.y + dy * t });
  const out: [Vec2, Vec2][] = [];
  const t0 = (-B - root) / A, t1 = (-B + root) / A;
  if (t0 > 0) out.push([a, at(Math.min(1, t0))]);
  if (t1 < 1) out.push([at(Math.max(0, t1)), b]);
  return out;
}

/** The ground round one station as the path search sees it: a grid centred on the station's road node. */
class Field {
  private readonly obstacles: Obstacle[] = [];
  /** Obstacle numbers by bucket; per grid point, on first use, those near it and whether the path may stand there. */
  private readonly buckets = new Map<number, number[]>();
  private readonly lists: (number[] | undefined)[] = new Array(N * N);
  /** 0 not yet worked out, 1 open, 2 blocked. */
  private readonly state = new Uint8Array(N * N);
  private readonly stamp: Int32Array;
  private epoch = 0;

  constructor(private readonly p: Pipeline, readonly v: Vec2, plots: SpatialGrid<Plot>) {
    const reach = HALF * CELL + 20;
    const box = { minX: v.x - reach, minY: v.y - reach, maxX: v.x + reach, maxY: v.y + reach };
    for (const pl of plots.query(box)) {
      const f = pl.footprint;
      // its own station's building is the way through
      if (pl.type === 'station' && f.some((c) => dist(c, v) <= STATION_PLOT_R)) continue;
      for (let i = 0; i < f.length; i++) this.add(f[i], f[(i + 1) % f.length], PATH_W / 2 + BUILDING_CLEAR, false);
    }
    for (const id of p.g.edgesIn(box)) {
      const e = p.g.edges[id];
      if (e.cls !== 'motorway' && !e.bridge) continue;
      for (let i = 1; i < e.pts.length; i++) this.add(e.pts[i - 1], e.pts[i], e.width / 2 + ROAD_CLEAR, false);
    }
    for (const e of p.rail.edges) {
      if (e.tunnel) continue;
      for (let i = 1; i < e.pts.length; i++) this.add(e.pts[i - 1], e.pts[i], TRACK_CLEAR, true);
    }
    this.stamp = new Int32Array(this.obstacles.length);
  }

  point(k: number): Vec2 {
    const i = k % N, j = (k - i) / N;
    return { x: this.v.x + (i - HALF) * CELL, y: this.v.y + (j - HALF) * CELL };
  }

  /** In the map (a station can stand on its very edge). */
  private dry(q: Vec2): boolean {
    return q.x >= 0 && q.y >= 0 && q.x <= this.p.size && q.y <= this.p.size;
  }

  private add(a: Vec2, b: Vec2, r: number, track: boolean): void {
    const out = r + MARGIN, reach = HALF * CELL;
    const lo = (x: number, c: number): number => Math.floor(Math.max(x - out - c, -reach - BUCKET) / BUCKET);
    const hi = (x: number, c: number): number => Math.floor(Math.min(x + out - c, reach + BUCKET) / BUCKET);
    const i0 = lo(Math.min(a.x, b.x), this.v.x), i1 = hi(Math.max(a.x, b.x), this.v.x);
    const j0 = lo(Math.min(a.y, b.y), this.v.y), j1 = hi(Math.max(a.y, b.y), this.v.y);
    if (i0 > i1 || j0 > j1) return;
    const n = this.obstacles.push({ a, b, r, track }) - 1;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = j * 1000 + i;
        const l = this.buckets.get(k);
        if (l) l.push(n); else this.buckets.set(k, [n]);
      }
    }
  }

  /** Work out grid point k: the obstacles near it, and whether it is open. */
  private look(k: number): number {
    if (this.state[k]) return this.state[k];
    const { x, y } = this.point(k);
    const dx = x - this.v.x, dy = y - this.v.y;
    let state = !this.dry({ x, y }) || this.p.w.isWater(x, y) ? 2 : 1;
    const near: number[] = [];
    for (const n of this.buckets.get(Math.floor(dy / BUCKET) * 1000 + Math.floor(dx / BUCKET)) ?? []) {
      const o = this.obstacles[n];
      const out = o.r + MARGIN;
      const d2 = segDist2(x, y, o.a.x, o.a.y, o.b.x, o.b.y);
      if (d2 >= out * out) continue;
      near.push(n);
      if (d2 < o.r * o.r && !(o.track && dx * dx + dy * dy <= ON_STATION * ON_STATION)) state = 2;
    }
    this.lists[k] = near;
    return (this.state[k] = state);
  }

  open(k: number): boolean {
    return this.look(k) === 1;
  }

  private breaks(o: Obstacle, a: Vec2, b: Vec2): boolean {
    const r2 = o.r * o.r;
    if (segSegDist2(a, b, o.a, o.b) >= r2) return false;
    return !o.track || offStation(a, b, this.v).some(([c, d]) => segSegDist2(c, d, o.a, o.b) < r2);
  }

  /** The path may run straight from a to b: exact, over the whole width for water. */
  clear(a: Vec2, b: Vec2): boolean {
    if (!this.dry(a) || !this.dry(b)) return false;
    const len = dist(a, b);
    if (len === 0) return true;
    const sx = (-(b.y - a.y) / len) * (PATH_W / 2), sy = ((b.x - a.x) / len) * (PATH_W / 2);
    const wet = this.p.w.segmentWet;
    if (wet(a, b) || wet({ x: a.x + sx, y: a.y + sy }, { x: b.x + sx, y: b.y + sy }) || wet({ x: a.x - sx, y: a.y - sy }, { x: b.x - sx, y: b.y - sy })) return false;
    this.epoch++;
    const steps = Math.ceil(len / SAMPLE);
    for (let s = 0; s <= steps; s++) {
      const i = Math.round((a.x + ((b.x - a.x) * s) / steps - this.v.x) / CELL) + HALF;
      const j = Math.round((a.y + ((b.y - a.y) * s) / steps - this.v.y) / CELL) + HALF;
      if (i < 0 || j < 0 || i >= N || j >= N) return false;
      const k = j * N + i;
      this.look(k);
      for (const n of this.lists[k]!) {
        if (this.stamp[n] === this.epoch) continue;
        this.stamp[n] = this.epoch;
        if (this.breaks(this.obstacles[n], a, b)) return false;
      }
    }
    return true;
  }
}

/**
 * The shortest grid path from the station to any of the goals (road nodes), as points from the station's node to the
 * goal's; null when none is within GRID_MAX.
 */
function search(field: Field, goals: { id: number; at: Vec2 }[]): { pts: Vec2[]; to: number } | null {
  // grid points next to each goal; heap values from N * N on stand for arriving at goal (value - N * N)
  const by = new Map<number, number[]>();
  goals.forEach((g, n) => {
    const i = Math.round((g.at.x - field.v.x) / CELL) + HALF, j = Math.round((g.at.y - field.v.y) / CELL) + HALF;
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const k = (j + b) * N + i + a;
        const l = by.get(k);
        if (l) l.push(n); else by.set(k, [n]);
      }
    }
  });
  // the straight distance to the nearest goal: the search heads that way, and stops where no path can be short enough
  const left = (q: Vec2): number => goals.reduce((m, g) => Math.min(m, dist(q, g.at)), Infinity);
  const d = new Float64Array(N * N).fill(Infinity);
  const from = new Int32Array(N * N).fill(-1);
  const arrive = goals.map(() => ({ d: Infinity, from: -1 }));
  const start = HALF * N + HALF;
  const h = new MinHeap();
  d[start] = 0;
  h.push(left(field.point(start)), start);
  const done = new Uint8Array(N * N);
  while (h.size) {
    const u = h.pop();
    if (u >= N * N) {
      const g = goals[u - N * N];
      const pts = [g.at];
      for (let k = arrive[u - N * N].from; k >= 0; k = from[k]) pts.push(field.point(k));
      return { pts: pts.reverse(), to: g.id };
    }
    if (done[u]) continue;
    done[u] = 1;
    const du = d[u];
    const at = field.point(u);
    for (const n of by.get(u) ?? []) {
      const total = du + dist(at, goals[n].at);
      if (total < arrive[n].d && total <= GRID_MAX && field.clear(at, goals[n].at)) {
        arrive[n] = { d: total, from: u };
        h.push(total, N * N + n);
      }
    }
    const i = u % N, j = (u - i) / N;
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const x = i + a, y = j + b;
        if ((!a && !b) || x < 0 || y < 0 || x >= N || y >= N) continue;
        const w = y * N + x;
        const dw = du + (a && b ? CELL * SQRT2 : CELL);
        if (dw >= d[w] || dw > GRID_MAX || done[w] || !field.open(w)) continue;
        const to = field.point(w);
        const least = dw + left(to);
        if (least > GRID_MAX || !field.clear(at, to)) continue;
        d[w] = dw;
        from[w] = u;
        h.push(least, w);
      }
    }
  }
  return null;
}

/** Straightened: from each point kept, straight on to the furthest later point the path may run to. */
function straighten(field: Field, pts: Vec2[]): Vec2[] {
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1;) {
    let j = pts.length - 1;
    while (j > i + 1 && !field.clear(pts[i], pts[j])) j--;
    out.push(pts[j]);
    i = j;
  }
  return out;
}

/**
 * Add the path to the road graph, once a try on a copy of the ground shows that it stays clear there too (adding can
 * bend it by a metre or so to join nodes it passes). Returns the new edge ids, or null when it does not stay clear.
 */
function lay(g: RoadGraph, field: Field, pts: Vec2[]): number[] | null {
  const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
  const box: BBox = { minX: Math.min(...xs) - 10, minY: Math.min(...ys) - 10, maxX: Math.max(...xs) + 10, maxY: Math.max(...ys) + 10 };
  const add = (to: RoadGraph): number[] => to.addPolyline(pts, 'footpath', PATH_W, { snap: 1.2 });
  const trial = g.excerpt(box);
  const ids = add(trial);
  const clean = ids.length > 0 && ids.every((id) => trial.edges[id].pts.every((q, i, all) => !i || field.clear(all[i - 1], q)));
  return clean ? add(g) : null;
}

/** Walking distances from a node, no further than WALK_MAX: a small search on the graph itself. */
function walkNear(g: RoadGraph, from: number): Set<number> {
  const d = new Map<number, number>([[from, 0]]);
  const done = new Set<number>();
  const h = new MinHeap();
  h.push(0, from);
  while (h.size) {
    const du = h.peekKey();
    const u = h.pop();
    if (done.has(u)) continue;
    done.add(u);
    for (const id of g.edgesAt(u)) {
      const e = g.edges[id];
      if (e.cls === 'motorway') continue;
      const o = e.a === u ? e.b : e.a;
      const dv = du + polylineLength(e.pts);
      if (dv <= WALK_MAX && dv < (d.get(o) ?? Infinity)) { d.set(o, dv); h.push(dv, o); }
    }
  }
  return done;
}

/** Every node walking reaches from the centre. */
function walkable(g: RoadGraph, centre: Vec2): Uint8Array {
  const start = g.nearestNode(centre, g.size);
  const seen = new Uint8Array(g.nodes.length);
  if (start < 0) return seen;
  seen[start] = 1;
  const stack = [start];
  while (stack.length) {
    const n = stack.pop()!;
    for (const id of g.edgesAt(n)) {
      const e = g.edges[id];
      if (e.cls === 'motorway') continue;
      const o = e.a === n ? e.b : e.a;
      if (!seen[o]) { seen[o] = 1; stack.push(o); }
    }
  }
  return seen;
}

/** The street nodes near the station's node that are a long walk from it. */
function farStreetNodes(g: RoadGraph, main: Uint8Array, from: number): { id: number; at: Vec2 }[] {
  const near = walkNear(g, from);
  const out: { id: number; at: Vec2 }[] = [];
  for (const id of g.nodesNear(g.nodes[from], NEAR).sort((a, b) => a - b)) {
    if (near.has(id) || !main[id]) continue;
    const cls = g.edgesAt(id).map((e) => g.edges[e].cls);
    if (cls.includes('motorway') || !cls.some((c) => c === 'main' || c === 'local' || c === 'lane')) continue;
    out.push({ id, at: { x: g.nodes[id].x, y: g.nodes[id].y } });
  }
  return out;
}

/** The buildings that can matter: plots near a station of `at`, gap sites left out. */
function buildingsNear(size: number, plots: Plot[], at: Vec2[]): SpatialGrid<Plot> {
  const near = new Set<number>();
  for (const v of at) {
    const i = Math.floor(v.x / BLOCK), j = Math.floor(v.y / BLOCK);
    for (let b = -2; b <= 2; b++) for (let a = -2; a <= 2; a++) near.add((j + b) * 100000 + i + a);
  }
  const grid = new SpatialGrid<Plot>(size, 50);
  for (const pl of plots) {
    const f = pl.footprint[0];
    if (pl.type !== 'gap_site' && near.has(Math.floor(f.y / BLOCK) * 100000 + Math.floor(f.x / BLOCK))) grid.insert(pl, polyBox(pl.footprint));
  }
  return grid;
}

/**
 * Give every street the edges that now bear its id, in order along its line: footpaths crossing a street cut its edges
 * (here and in the transfers stage) and the new pieces are in no list yet.
 */
function relistStreets(g: RoadGraph, streets: Street[]): void {
  const listed = new Uint8Array(g.edges.length);
  for (const s of streets) for (const id of s.edgeIds) listed[id] = 1;
  const byId = new Map(streets.map((s) => [s.id, s]));
  for (const e of g.edges) {
    if (listed[e.id] || g.isRemoved(e.id) || e.streetId === undefined) continue;
    const st = byId.get(e.streetId);
    if (!st) continue;
    const chainage = (id: number): number => {
      const pts = g.edges[id].pts;
      return projectToPolyline(st.line, pointAtChainage(pts, polylineLength(pts) / 2).pt).s;
    };
    const s = chainage(e.id);
    const at = st.edgeIds.findIndex((id) => chainage(id) > s);
    st.edgeIds.splice(at < 0 ? st.edgeIds.length : at, 0, e.id);
  }
}

/** Add a second footpath at every surface station that is cut off and where one fits, in rail node order. */
export function buildStationExits(p: Pipeline): StationExit[] {
  const g = p.g;
  const main = walkable(g, p.centre);
  const stations = p.transfers
    .filter((t) => t.kind === 'station_entrance' && !p.rail.nodes[t.railNode!].station!.underground)
    .sort((a, b) => a.railNode! - b.railNode!);
  // cut off before any second path: later paths only shorten walks, so no other station can become a candidate
  const cut = stations.filter((t) => farStreetNodes(g, main, t.roadNode).length > 0);
  const buildings = buildingsNear(p.size, p.plots, cut.map((t) => g.nodes[t.roadNode]));
  const out: StationExit[] = [];
  for (const t of cut) {
    const goals = farStreetNodes(g, main, t.roadNode);
    if (!goals.length) continue;
    const v = g.nodes[t.roadNode];
    const field = new Field(p, { x: v.x, y: v.y }, buildings);
    const found = search(field, goals);
    if (!found) continue;
    const straight = straighten(field, found.pts);
    if (polylineLength(straight) > PATH_MAX) continue;
    // if joining nodes on the way bends the straight line into something, the grid path itself may still fit
    const ids = lay(g, field, straight) ?? (polylineLength(found.pts) <= PATH_MAX ? lay(g, field, found.pts) : null);
    if (ids) out.push({ railNode: t.railNode!, edgeIds: ids, to: found.to });
  }
  // a later path can cut an earlier one in two
  for (const x of out) x.edgeIds = g.lineage(x.edgeIds);
  relistStreets(g, p.streets);
  return out;
}
