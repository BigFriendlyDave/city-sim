import { dist, pointAtChainage, polylineLength, projectToPolyline, segIntersect } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { GEdge, Plot, RailEdge, Street } from '../model/types';
import { MinHeap } from '../transit/walk';
import type { Pipeline } from './city';
import { polyBox, segDist2 } from './plotgeom';
import type { RoadGraph } from './roadgraph';

// Second station exits. A surface station has one path, to a street on one side of its line; where a street close by
// in a straight line is a long walk away, it gets a second footpath there, round whatever stands in the way. Nothing
// else is moved or removed, and where no path fits the station stays as it is. No new path runs beside a street or
// footpath: where the way out goes along one, that is used, and new path is laid only for the parts with none.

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
/**
 * New path is beside a street or footpath when within the sum of their half widths of its centre line. Joining or
 * crossing at 30 degrees or steeper is that close for no more than this many times the sum from the shared node.
 */
const JUNCTION = 2;
/** Spacing (m) of the points where a way out may join or leave a street or footpath. */
const JOIN = 4;
/** A grid path may be up to about 8% longer than the line it straightens to (m). */
const GRID_MAX = PATH_MAX * 1.09;
/** Each grid point lists the obstacles within this much of their clearance (m): enough for segments sampled every SAMPLE. */
const MARGIN = 4;
const SAMPLE = 2;
/** Obstacles are sorted into buckets this wide (m), so a grid point is worked out only when the search gets to it. */
const BUCKET = 16;
/** Buckets each way from the middle one, and across. */
const OUT = Math.ceil((HALF * CELL) / BUCKET) + 1;
const WIDE = 2 * OUT + 1;
/** Plots are indexed only near cut-off stations, found on this coarse lattice (m). */
const BLOCK = 100;
/** A grid step (at most 5.66 m) stays clear of anything both its ends are this much further from than it must. */
const STEP_REACH = 2.9;
const SQRT2 = 1.4142135623730951;

export interface StationExit {
  railNode: number;
  /**
   * The new footpath edges laid for the station (ascending id). Not the whole way out: between them it may walk along
   * streets and footpaths that were there before, other stations' exits included, and those are not listed.
   */
  edgeIds: number[];
  /** The street node the way out leads to. */
  to: number;
}

/**
 * Something new path keeps its centre line `r` from: a segment of a building, motorway, road bridge or track, or of a
 * street or footpath already there (`way`: its edge id), which it may meet only at a junction.
 */
interface Obstacle { a: Vec2; b: Vec2; r: number; track: boolean; way: number }

function segSegDist2(a: Vec2, b: Vec2, c: Vec2, d: Vec2): number {
  if (segIntersect(a, b, c, d)) return 0;
  return Math.min(
    segDist2(a.x, a.y, c.x, c.y, d.x, d.y), segDist2(b.x, b.y, c.x, c.y, d.x, d.y),
    segDist2(c.x, c.y, a.x, a.y, b.x, b.y), segDist2(d.x, d.y, a.x, a.y, b.x, b.y),
  );
}

/** The parts of a-b further than r from c: none, one or two segments. */
function outside(a: Vec2, b: Vec2, c: Vec2, r: number): [Vec2, Vec2][] {
  const dx = b.x - a.x, dy = b.y - a.y, fx = a.x - c.x, fy = a.y - c.y;
  const A = dx * dx + dy * dy, B = fx * dx + fy * dy, C = fx * fx + fy * fy - r * r;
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

/** A street or footpath a way out may walk along (and new path may join). */
const walkedAlong = (e: GEdge): boolean => e.cls !== 'motorway' && !e.bridge;

/**
 * The ground a way out from v to one of the goals can touch: any point of it is as far from v and from that goal,
 * added, as the way is long or less, so within half of GRID_MAX of the point midway between them.
 */
function reachOf(v: Vec2, goals: { at: Vec2 }[]): BBox {
  const half = GRID_MAX / 2 + CELL;
  const mx = goals.map((g) => (v.x + g.at.x) / 2), my = goals.map((g) => (v.y + g.at.y) / 2);
  return { minX: Math.min(...mx) - half, minY: Math.min(...my) - half, maxX: Math.max(...mx) + half, maxY: Math.max(...my) + half };
}

/** The ground round one station as the path search sees it: a grid centred on the station's road node. */
export class Field {
  private readonly obstacles: Obstacle[] = [];
  /** Obstacle numbers by bucket; per grid point, on first use, those near it and whether the path may stand there. */
  private readonly buckets: (number[] | undefined)[] = new Array(WIDE * WIDE);
  private readonly lists: (number[] | undefined)[] = new Array(N * N);
  /** 0 not yet worked out, 1 open, 2 blocked. */
  private readonly state = new Uint8Array(N * N);
  /** 1 where something is close enough that a step from the grid point has to be checked against it. */
  private readonly tight = new Uint8Array(N * N);
  private readonly stamp: Int32Array;
  private epoch = 0;

  /** `box`: only what stands on this ground is looked at; a way out cannot leave it (see reachOf). */
  constructor(private readonly p: Pipeline, readonly v: Vec2, plots: SpatialGrid<Plot>, private readonly box: BBox) {
    for (const pl of plots.query(box)) {
      const f = pl.footprint;
      for (let i = 0; i < f.length; i++) this.add(f[i], f[(i + 1) % f.length], PATH_W / 2 + BUILDING_CLEAR, false, -1);
    }
    for (const id of p.g.edgesIn(box)) {
      const e = p.g.edges[id];
      const way = walkedAlong(e);
      const r = way ? (PATH_W + e.width) / 2 : e.width / 2 + ROAD_CLEAR;
      for (let i = 1; i < e.pts.length; i++) this.add(e.pts[i - 1], e.pts[i], r, false, way ? id : -1);
    }
    for (const e of p.rail.edges) {
      if (e.tunnel) continue;
      for (let i = 1; i < e.pts.length; i++) this.add(e.pts[i - 1], e.pts[i], TRACK_CLEAR, true, -1);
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

  private add(a: Vec2, b: Vec2, r: number, track: boolean, way: number): void {
    const out = r + MARGIN, v = this.v, box = this.box;
    if (Math.max(a.x, b.x) + out < box.minX || Math.min(a.x, b.x) - out > box.maxX || Math.max(a.y, b.y) + out < box.minY || Math.min(a.y, b.y) - out > box.maxY) return;
    const i0 = Math.max(-OUT, Math.floor((Math.min(a.x, b.x) - out - v.x) / BUCKET)), i1 = Math.min(OUT, Math.floor((Math.max(a.x, b.x) + out - v.x) / BUCKET));
    const j0 = Math.max(-OUT, Math.floor((Math.min(a.y, b.y) - out - v.y) / BUCKET)), j1 = Math.min(OUT, Math.floor((Math.max(a.y, b.y) + out - v.y) / BUCKET));
    if (i0 > i1 || j0 > j1) return;
    const n = this.obstacles.push({ a, b, r, track, way }) - 1;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const k = (j + OUT) * WIDE + i + OUT;
        const l = this.buckets[k];
        if (l) l.push(n); else this.buckets[k] = [n];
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
    for (const n of this.buckets[(Math.floor(dy / BUCKET) + OUT) * WIDE + Math.floor(dx / BUCKET) + OUT] ?? []) {
      const o = this.obstacles[n];
      const out = o.r + MARGIN;
      const d2 = segDist2(x, y, o.a.x, o.a.y, o.b.x, o.b.y);
      if (d2 >= out * out) continue;
      near.push(n);
      if (d2 < (o.r + STEP_REACH) * (o.r + STEP_REACH)) this.tight[k] = 1;
      if (d2 < o.r * o.r && !(o.track && dx * dx + dy * dy <= ON_STATION * ON_STATION)) state = 2;
    }
    this.lists[k] = near;
    return (this.state[k] = state);
  }

  open(k: number): boolean {
    return this.look(k) === 1;
  }

  private breaks(o: Obstacle, a: Vec2, b: Vec2, ends: Vec2[]): boolean {
    const r2 = o.r * o.r;
    if (segSegDist2(a, b, o.a, o.b) >= r2) return false;
    // track may be crossed at the station; a street or footpath may be come up to where the new path meets it
    let parts: [Vec2, Vec2][] = [[a, b]];
    if (o.track) parts = outside(a, b, this.v, ON_STATION);
    else if (o.way >= 0) for (const c of ends) parts = parts.flatMap(([q, w]) => outside(q, w, c, JUNCTION * o.r));
    else return true;
    return parts.some(([c, d]) => segSegDist2(c, d, o.a, o.b) < r2);
  }

  /** Call f for each street or footpath segment near grid point k. */
  waysNear(k: number, f: (o: Obstacle) => void): void {
    this.look(k);
    for (const n of this.lists[k]!) if (this.obstacles[n].way >= 0) f(this.obstacles[n]);
  }

  /** As clear, for a step between neighbouring open grid points u and w: quick where nothing is close to either. */
  clearStep(u: number, w: number): boolean {
    const a = this.point(u), b = this.point(w);
    return this.tight[u] || this.tight[w] ? this.clear(a, b) : !this.wet(a, b);
  }

  /** Water under any of the width of the path from a to b. */
  private wet(a: Vec2, b: Vec2): boolean {
    const len = dist(a, b);
    const sx = (-(b.y - a.y) / len) * (PATH_W / 2), sy = ((b.x - a.x) / len) * (PATH_W / 2);
    const wet = this.p.w.segmentWet;
    return wet(a, b) || wet({ x: a.x + sx, y: a.y + sy }, { x: b.x + sx, y: b.y + sy }) || wet({ x: a.x - sx, y: a.y - sy }, { x: b.x - sx, y: b.y - sy });
  }

  /**
   * New path may run straight from a to b: exact, over the whole width for water. `ends` are the points where the
   * stretch of new path it is part of meets a street or footpath.
   */
  clear(a: Vec2, b: Vec2, ends: Vec2[] = []): boolean {
    if (!this.dry(a) || !this.dry(b)) return false;
    const len = dist(a, b);
    if (len === 0) return true;
    if (this.wet(a, b)) return false;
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
        if (this.breaks(this.obstacles[n], a, b, ends)) return false;
      }
    }
    return true;
  }
}

/** A point where a way out may stand: a grid point, or a point on a street or footpath already there. */
interface Spot {
  at: Vec2;
  /** The road node it is, or -1. */
  node: number;
  /** The edge it lies inside, or -1. */
  edge: number;
  /** How far it may step off onto the grid, and along the ways to which spots (made when first asked for). */
  reach: number;
  along?: { to: number; d: number }[];
}

/** A way out: its stretches of new path (each from a street or footpath to one), what it walks along between, its end. */
interface Found { runs: Vec2[][]; reused: number; to: number }

/**
 * The shortest way from the station's node to any of the goals (road nodes): over the grid where new path may be laid,
 * and along the streets and footpaths already there, which it joins and leaves at points JOIN apart. Null when none is
 * within GRID_MAX.
 */
function search(g: RoadGraph, field: Field, start: number, goals: { id: number; at: Vec2 }[]): Found | null {
  const CELLS = N * N;
  // spots on the ways are numbered from CELLS on, as the search comes to them
  const spots: Spot[] = [];
  const atNode = new Map<number, number>();
  const inEdge = new Map<number, number[]>();
  // per grid point and, after them, per spot on the ways (grown as those are made)
  let d = new Float64Array(CELLS + 4096).fill(Infinity);
  let from = new Int32Array(d.length).fill(-1);
  let done = new Uint8Array(d.length);
  const spot = (s: Spot): number => {
    const k = CELLS + spots.push(s) - 1;
    if (k === d.length) {
      const more = 2 * d.length;
      const d2 = new Float64Array(more).fill(Infinity), from2 = new Int32Array(more).fill(-1), done2 = new Uint8Array(more);
      d2.set(d); from2.set(from); done2.set(done);
      d = d2; from = from2; done = done2;
    }
    return k;
  };
  const nodeSpot = (n: number): number => {
    let k = atNode.get(n);
    if (k === undefined) {
      const ws = g.edgesAt(n).map((id) => g.edges[id]).filter(walkedAlong).map((e) => e.width);
      k = spot({ at: g.nodes[n], node: n, edge: -1, reach: (PATH_W + Math.max(0, ...ws)) / 2 + MARGIN });
      atNode.set(n, k);
    }
    return k;
  };
  /** The spots along an edge, from end a to end b. */
  const spotsOf = (id: number): number[] => {
    let l = inEdge.get(id);
    if (l) return l;
    const e = g.edges[id];
    const len = polylineLength(e.pts);
    const steps = Math.max(1, Math.ceil(len / JOIN));
    l = [nodeSpot(e.a)];
    for (let i = 1; i < steps; i++) {
      l.push(spot({ at: pointAtChainage(e.pts, (len * i) / steps).pt, node: -1, edge: id, reach: (PATH_W + e.width) / 2 + MARGIN }));
    }
    l.push(nodeSpot(e.b));
    inEdge.set(id, l);
    return l;
  };
  const alongOf = (k: number): { to: number; d: number }[] => {
    const s = spots[k - CELLS];
    if (s.along) return s.along;
    const out: { to: number; d: number }[] = [];
    const ids = s.edge >= 0 ? [s.edge] : g.edgesAt(s.node).filter((id) => walkedAlong(g.edges[id]));
    for (const id of ids) {
      const l = spotsOf(id);
      const d = polylineLength(g.edges[id].pts) / (l.length - 1);
      const i = l.indexOf(k);
      if (i > 0) out.push({ to: l[i - 1], d });
      if (i < l.length - 1) out.push({ to: l[i + 1], d });
    }
    return (s.along = out);
  };

  // the straight distance to the nearest goal: the search heads that way, and stops where no way can be short enough
  const lefts: number[] = [];
  const left = (k: number): number => {
    let m = lefts[k];
    if (m === undefined) {
      const q = at(k);
      m = Infinity;
      for (const goal of goals) m = Math.min(m, dist(q, goal.at));
      lefts[k] = m;
    }
    return m;
  };
  const goalNodes = new Set(goals.map((q) => q.id));
  const h = new MinHeap();
  const at = (k: number): Vec2 => (k < CELLS ? field.point(k) : spots[k - CELLS].at);
  /** Step from u (at distance du) to w, `len` long, if that is the best way there yet and `ok` holds. */
  const step = (u: number, w: number, len: number, ok?: () => boolean): void => {
    const dw = d[u] + len;
    if (done[w] || dw >= d[w] || dw > GRID_MAX) return;
    const least = dw + left(w);
    if (least > GRID_MAX || (ok && !ok())) return;
    d[w] = dw;
    from[w] = u;
    h.push(least, w);
  };
  const first = nodeSpot(start);
  d[first] = 0;
  h.push(left(first), first);
  while (h.size) {
    const u = h.pop();
    if (done[u]) continue;
    done[u] = 1;
    const here = at(u);
    if (u >= CELLS) {
      const s = spots[u - CELLS];
      if (s.node >= 0 && goalNodes.has(s.node)) return foundAt(u, s.node);
      for (const n of alongOf(u)) step(u, n.to, n.d);
      // off onto the grid
      const i0 = Math.ceil((s.at.x - s.reach - field.v.x) / CELL) + HALF, i1 = Math.floor((s.at.x + s.reach - field.v.x) / CELL) + HALF;
      const j0 = Math.ceil((s.at.y - s.reach - field.v.y) / CELL) + HALF, j1 = Math.floor((s.at.y + s.reach - field.v.y) / CELL) + HALF;
      for (let j = Math.max(0, j0); j <= Math.min(N - 1, j1); j++) {
        for (let i = Math.max(0, i0); i <= Math.min(N - 1, i1); i++) {
          const w = j * N + i;
          const dx = field.v.x + (i - HALF) * CELL - s.at.x, dy = field.v.y + (j - HALF) * CELL - s.at.y;
          const len = Math.sqrt(dx * dx + dy * dy);
          // most are no better than what is known, so that is asked before anything is worked out
          if (len <= s.reach && d[u] + len < d[w] && field.open(w)) step(u, w, len, () => field.clear(s.at, field.point(w), [s.at]));
        }
      }
      continue;
    }
    // onto a street or footpath close by, at its spot nearest here
    field.waysNear(u, (o) => {
      const dx = o.b.x - o.a.x, dy = o.b.y - o.a.y, l2 = dx * dx + dy * dy;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((here.x - o.a.x) * dx + (here.y - o.a.y) * dy) / l2));
      const foot = { x: o.a.x + dx * t, y: o.a.y + dy * t };
      if (dist(here, foot) > o.r + MARGIN) return;
      const l = spotsOf(o.way);
      const e = g.edges[o.way];
      const i = Math.round((projectToPolyline(e.pts, foot).s / polylineLength(e.pts)) * (l.length - 1));
      const w = l[i];
      const q = at(w);
      step(u, w, dist(here, q), () => field.clear(here, q, [q]));
    });
    const i = u % N, j = (u - i) / N;
    for (let b = -1; b <= 1; b++) {
      for (let a = -1; a <= 1; a++) {
        const x = i + a, y = j + b;
        if ((!a && !b) || x < 0 || y < 0 || x >= N || y >= N) continue;
        const w = y * N + x;
        const len = a && b ? CELL * SQRT2 : CELL;
        if (d[u] + len < d[w] && field.open(w)) step(u, w, len, () => field.clearStep(u, w));
      }
    }
  }
  return null;

  /** The way back from the goal, cut into stretches of new path and what lies along the ways. */
  function foundAt(end: number, to: number): Found {
    const chain = [end];
    for (let k = from[end]; k >= 0; k = from[k]) chain.push(k);
    chain.reverse();
    const runs: Vec2[][] = [];
    let reused = 0;
    let run: Vec2[] | null = null;
    for (let n = 1; n < chain.length; n++) {
      const a = chain[n - 1], b = chain[n];
      if (a >= CELLS && b >= CELLS) { reused += d[b] - d[a]; continue; }
      if (!run) run = [at(a)];
      run.push(at(b));
      if (b >= CELLS) { runs.push(run); run = null; }
    }
    return { runs, reused, to };
  }
}

/** Straightened: from each point kept, straight on to the furthest later point the path may run to. */
function straighten(field: Field, pts: Vec2[]): Vec2[] {
  const ends = [pts[0], pts[pts.length - 1]];
  const out = [pts[0]];
  for (let i = 0; i < pts.length - 1;) {
    let j = pts.length - 1;
    while (j > i + 1 && !field.clear(pts[i], pts[j], ends)) j--;
    out.push(pts[j]);
    i = j;
  }
  return out;
}

/** Add one stretch to the graph: its new edges, or null unless they run unbroken from one end of it to the other. */
function addRun(g: RoadGraph, pts: Vec2[]): number[] | null {
  const ids = g.addPolyline(pts, 'footpath', PATH_W, { snap: 1.2 });
  if (!ids.length) return null;
  // addPolyline leaves out a piece that doubles an edge already there: that would break the way, so it is checked for
  const meets = (n: number, q: Vec2): boolean => dist(g.nodes[n], q) <= 1.2;
  let at = g.edges[ids[0]].a;
  if (!meets(at, pts[0])) return null;
  for (const id of ids) {
    if (g.edges[id].a !== at) return null;
    at = g.edges[id].b;
  }
  return meets(at, pts[pts.length - 1]) ? ids : null;
}

/**
 * Add a way out's new path to the road graph: the first of the candidates (each a list of stretches) that a try on a
 * copy of the ground shows to stay clear there too, since adding can bend a line by a metre or so to join nodes it
 * passes. Returns the new edge ids, or null when none does.
 */
export function lay(g: RoadGraph, field: Field, candidates: Vec2[][][]): number[] | null {
  for (const runs of candidates) {
    const xs = runs.flatMap((r) => r.map((q) => q.x)), ys = runs.flatMap((r) => r.map((q) => q.y));
    const box: BBox = { minX: Math.min(...xs) - 10, minY: Math.min(...ys) - 10, maxX: Math.max(...xs) + 10, maxY: Math.max(...ys) + 10 };
    const trial = g.excerpt(box);
    const clean = runs.every((pts) => {
      const ids = addRun(trial, pts);
      return ids !== null && ids.every((id) => {
        const q = trial.edges[id].pts;
        const ends = [q[0], q[q.length - 1]];
        return q.every((w, i) => !i || field.clear(q[i - 1], w, ends));
      });
    });
    if (clean) return runs.flatMap((pts) => addRun(g, pts)!);
  }
  return null;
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

/**
 * Tells whether a point lies across a station's own line from all the ways that led from it before second exits; null
 * where that has no answer: a terminus, a junction, or ways off to both sides already.
 */
export function acrossLine(p: Pipeline, railNode: number, roadNode: number): ((q: Vec2) => boolean) | null {
  const at = (n: number): RailEdge[] => p.rail.edges.filter((e) => e.a === n || e.b === n);
  const own = at(railNode);
  if (own.length !== 2) return null;
  // the line each way from the station, on through plain nodes until it is past any street that counts
  const [back, on] = own.map((first) => {
    const pts: Vec2[] = [p.rail.nodes[railNode]];
    let len = 0;
    for (let e: RailEdge | undefined = first, n = railNode; e;) {
      const l: Vec2[] = e.a === n ? e.pts : [...e.pts].reverse();
      pts.push(...l);
      len += polylineLength(l);
      n = e.a === n ? e.b : e.a;
      if (len > NEAR || n === railNode) break;
      const next = at(n);
      e = next.length === 2 ? next.find((x) => x !== e) : undefined;
    }
    return pts;
  });
  const line = [...back.reverse(), ...on];
  const side = (q: Vec2): number => {
    let best = Infinity, s = 0;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (a.x === b.x && a.y === b.y) continue;
      const d2 = segDist2(q.x, q.y, a.x, a.y, b.x, b.y);
      if (d2 < best) { best = d2; s = Math.sign((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)); }
    }
    return s;
  };
  const g = p.transitRoads;
  const ways = g.edgesAt(roadNode).map((id) => g.edges[id]).map((e) => side(g.nodes[e.a === roadNode ? e.b : e.a]));
  if (!ways.length || ways[0] === 0 || ways.some((s) => s !== ways[0])) return null;
  return (q) => side(q) === -ways[0];
}

/** The buildings that can matter: plots by the ground some station's way out can touch, gap sites left out. */
function buildingsOn(size: number, plots: Plot[], boxes: BBox[]): SpatialGrid<Plot> {
  const n = Math.ceil(size / BLOCK) + 1;
  const near = new Uint8Array(n * n);
  for (const b of boxes) {
    // two blocks more each way: a plot is found by its first corner, and the largest are some 150 m across
    const i0 = Math.max(0, Math.floor(b.minX / BLOCK) - 2), i1 = Math.min(n - 1, Math.floor(b.maxX / BLOCK) + 2);
    for (let j = Math.max(0, Math.floor(b.minY / BLOCK) - 2); j <= Math.min(n - 1, Math.floor(b.maxY / BLOCK) + 2); j++) near.fill(1, j * n + i0, j * n + i1 + 1);
  }
  const block = (v: number): number => Math.max(0, Math.min(n - 1, Math.floor(v / BLOCK)));
  const grid = new SpatialGrid<Plot>(size, 50);
  for (const pl of plots) {
    const f = pl.footprint[0];
    if (pl.type !== 'gap_site' && near[block(f.y) * n + block(f.x)]) grid.insert(pl, polyBox(pl.footprint));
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
  // cut off before any second path: later paths only shorten walks, and the nodes they add are no goals
  const cut = stations.map((t) => ({ t, goals: farStreetNodes(g, main, t.roadNode) })).filter((c) => c.goals.length > 0);
  const buildings = buildingsOn(p.size, p.plots, cut.map((c) => reachOf(g.nodes[c.t.roadNode], c.goals)));
  const out: StationExit[] = [];
  const before = g.edges.length;
  for (const { t } of cut) {
    const goals = farStreetNodes(g, main, t.roadNode);
    if (!goals.length) continue;
    const v = g.nodes[t.roadNode];
    const field = new Field(p, { x: v.x, y: v.y }, buildings, reachOf(v, goals));
    // to the far side of the line if it can be done, else to whatever is far on foot
    const across = acrossLine(p, t.railNode!, t.roadNode);
    const far = across ? goals.filter((q) => across(q.at)) : [];
    for (const to of far.length && far.length < goals.length ? [far, goals] : [goals]) {
      const found = search(g, field, t.roadNode, to);
      if (!found) continue;
      // straightened; if joining nodes on the way bends that into something, the grid path itself may still fit
      const fits = (runs: Vec2[][]): boolean => found.reused + runs.reduce((s, r) => s + polylineLength(r), 0) <= PATH_MAX;
      const ids = lay(g, field, [found.runs.map((r) => straighten(field, r)), found.runs].filter(fits));
      if (!ids) continue;
      out.push({ railNode: t.railNode!, edgeIds: ids, to: found.to });
      break;
    }
  }
  // a later path can cut an earlier one in two: the appended piece is the same station's
  const of = new Map<number, StationExit>();
  for (const x of out) for (const id of x.edgeIds) of.set(id, x);
  for (let id = before; id < g.edges.length; id++) {
    const x = of.get(g.originOf(id));
    if (x && !of.has(id)) { of.set(id, x); x.edgeIds.push(id); }
  }
  for (const x of out) x.edgeIds.sort((a, b) => a - b);
  relistStreets(g, p.streets);
  return out;
}
