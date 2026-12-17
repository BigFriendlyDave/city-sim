import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, TransitRoute } from '../model/types';
import { WALK_KMH } from '../gen/transit';
import { rasterise } from '../gen/water';
import { buildWalkGraph, MinHeap } from './walk';
import type { WalkGraph } from './walk';

export type Leg =
  | { kind: 'walk'; from: Vec2; to: Vec2; minutes: number; path: Vec2[] }
  | { kind: 'wait'; stopId: string; routeId: string; minutes: number }
  | { kind: 'ride'; routeId: string; board: string; alight: string; stops: number; minutes: number; path: Vec2[] };
export interface Journey { legs: Leg[]; minutes: number }

/** A point snaps to a road node at most this far away (m). */
const SNAP_R = 500;
/** ...choosing among this many nearest nodes the one reached crossing the fewest water outlines. */
const SNAP_CANDS = 32;
const WALK_MPM = (WALK_KMH * 1000) / 60;


/**
 * The planner's graph: road nodes 0..n-1 (walking), then one platform state per (route, direction, stop):
 * boarding from a stop's entrance costs half the headway, riding to the next stop its minutes, alighting nothing.
 */
export interface JourneyGraph {
  city: City;
  wg: WalkGraph;
  n: number;
  /** Per platform state (index p, state id n + p): route index, direction (+1 / -1), stop index, next state (or -1) and its minutes. */
  route: Int32Array;
  dir: Int8Array;
  idx: Int32Array;
  next: Int32Array;
  nextMin: Float64Array;
  /** Road node of the platform's stop entrance. */
  entrance: Int32Array;
  /** Platform states boarded from each road node. */
  board: Map<number, number[]>;
  /** Track vertex index of each route's stops. */
  stopAt: number[][];
  nodeGrid: SpatialGrid<number>;
  /** The city's water, filled as stage 1 fills it (nonzero winding on a 10 m grid). */
  water: ReturnType<typeof rasterise>;
}

export function buildJourneyGraph(city: City): JourneyGraph {
  const t = city.transit;
  if (!t) throw new Error('no transit network');
  const wg = buildWalkGraph(city.roads);
  const n = wg.n;
  const stopById = new Map(t.stops.map((s) => [s.id, s]));
  let P = 0;
  for (const r of t.routes) P += 2 * r.stopIds.length;
  const route = new Int32Array(P), dir = new Int8Array(P), idx = new Int32Array(P), next = new Int32Array(P).fill(-1);
  const nextMin = new Float64Array(P), entrance = new Int32Array(P);
  const board = new Map<number, number[]>();
  const stopAt: number[][] = [];
  let base = 0;
  t.routes.forEach((r, ri) => {
    const m = r.stopIds.length;
    for (const [d, off] of [[1, 0], [-1, m]] as const) {
      for (let i = 0; i < m; i++) {
        const p = base + off + i;
        route[p] = ri; dir[p] = d; idx[p] = i;
        entrance[p] = stopById.get(r.stopIds[i])!.entrance;
        const j = i + d;
        if (j >= 0 && j < m) { next[p] = n + base + off + j; nextMin[p] = r.minutes[d > 0 ? i : j]; }
        else if (r.loop) { const jj = (j + m) % m; next[p] = n + base + off + jj; nextMin[p] = r.minutes[d > 0 ? i : jj]; }
        if (next[p] >= 0) {
          const l = board.get(entrance[p]);
          if (l) l.push(p); else board.set(entrance[p], [p]);
        }
      }
    }
    base += 2 * m;
    // each stop's vertex on the track, in order (the stops lie on its vertices)
    const at: number[] = [];
    let from = 0;
    for (const id of r.stopIds) {
      const s = stopById.get(id)!.at;
      let best = from, bd = Infinity;
      for (let j = from; j < r.track.length; j++) { const dd = dist(r.track[j], s); if (dd < bd) { bd = dd; best = j; } if (dd === 0) break; }
      at.push(best);
      from = best;
    }
    stopAt.push(at);
  });
  const nodeGrid = new SpatialGrid<number>(city.size, 100);
  for (let i = 0; i < n; i++) {
    if (wg.adjStart[i + 1] > wg.adjStart[i]) nodeGrid.insert(i, { minX: wg.xs[i], minY: wg.ys[i], maxX: wg.xs[i], maxY: wg.ys[i] });
  }
  const water = rasterise(city.water.map((b) => b.polygon), city.size);
  return { city, wg, n, route, dir, idx, next, nextMin, entrance, board, stopAt, nodeGrid, water };
}

/**
 * The road node a point is walked to: the nearest of the SNAP_CANDS nearest walkable nodes within SNAP_R whose
 * straight line from the point stays dry (so the same bank). A point in the water first leaves it for the nearest dry
 * ground (counted in metres). With no dry line, the nearest node; null if there is no node at all.
 */
export function snapPoint(g: JourneyGraph, p: Vec2): { node: number; metres: number } | null {
  let from = p, extra = 0;
  if (g.water.isWater(p.x, p.y)) {
    const dry = nearestDry(g, p);
    if (dry) { from = dry; extra = dist(p, dry); }
  }
  const r = SNAP_R;
  const cands = g.nodeGrid.query({ minX: from.x - r, minY: from.y - r, maxX: from.x + r, maxY: from.y + r })
    .map((id) => ({ id, d: dist(from, { x: g.wg.xs[id], y: g.wg.ys[id] }) })).filter((c) => c.d <= r)
    .sort((a, b) => a.d - b.d || a.id - b.id).slice(0, SNAP_CANDS);
  if (!cands.length) return null;
  const pick = cands.find((c) => !g.water.segmentWet(from, { x: g.wg.xs[c.id], y: g.wg.ys[c.id] })) ?? cands[0];
  return { node: pick.id, metres: extra + pick.d };
}

/** The nearest dry point to a point in the water, searched in growing square rings of 10 m cells up to SNAP_R. */
function nearestDry(g: JourneyGraph, p: Vec2): Vec2 | null {
  const C = 10;
  const ci = Math.floor(p.x / C), cj = Math.floor(p.y / C);
  let best: Vec2 | null = null, bestD = Infinity;
  for (let ring = 1; ring * C <= SNAP_R + C; ring++) {
    // once a dry cell is found, rings further out than its distance cannot be nearer
    if (best && (ring - 1) * C > bestD) break;
    for (let dj = -ring; dj <= ring; dj++) {
      for (let di = -ring; di <= ring; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== ring) continue;
        const q = { x: (ci + di + 0.5) * C, y: (cj + dj + 0.5) * C };
        if (q.x < 0 || q.y < 0 || q.x > g.city.size || q.y > g.city.size || g.water.isWater(q.x, q.y)) continue;
        const d = dist(p, q);
        if (d < bestD) { bestD = d; best = q; }
      }
    }
  }
  return best;
}

/** The part of a route's track ridden from stop index i0 for `stops` stops in direction d. */
function ridePath(r: TransitRoute, at: number[], i0: number, stops: number, d: number): Vec2[] {
  const m = r.stopIds.length;
  // forward from a to b (stop indices), wrapping round a loop
  const forward = (a: number, b: number): Vec2[] => {
    if (at[b] >= at[a] && !(r.loop && b === a)) return r.track.slice(at[a], at[b] + 1);
    return [...r.track.slice(at[a]), ...r.track.slice(1, at[b] + 1)];
  };
  if (d > 0) return forward(i0, (i0 + stops) % m);
  return forward(((i0 - stops) % m + m) % m, i0).reverse();
}

/** The fastest journey from `from` to `to` over walking and the transit routes; null if either point cannot be reached. */
export function planJourney(g: JourneyGraph, from: Vec2, to: Vec2): Journey | null {
  if (from.x === to.x && from.y === to.y) return { legs: [], minutes: 0 };
  const sa = snapPoint(g, from), sb = snapPoint(g, to);
  if (!sa || !sb) return null;
  const { wg, n } = g;
  const total = n + g.route.length;
  const best = new Float64Array(total).fill(Infinity);
  const pred = new Int32Array(total).fill(-1);
  /** How a state was reached: 0 walk (predEdge = adjacency index), 1 board, 2 ride, 3 alight. */
  const how = new Int8Array(total);
  const predEdge = new Int32Array(total).fill(-1);
  const done = new Uint8Array(total);
  const h = new MinHeap();
  best[sa.node] = sa.metres / WALK_MPM;
  h.push(best[sa.node], sa.node);
  const relax = (v: number, c: number, u: number, k: number, e: number): void => {
    if (c < best[v]) { best[v] = c; pred[v] = u; how[v] = k; predEdge[v] = e; h.push(c, v); }
  };
  while (h.size) {
    const c = h.peekKey();
    const u = h.pop();
    if (done[u] || c > best[u]) continue;
    done[u] = 1;
    if (u === sb.node) break;
    if (u < n) {
      for (let k = wg.adjStart[u]; k < wg.adjStart[u + 1]; k++) relax(wg.adj[k], c + wg.adjLen[k] / WALK_MPM, u, 0, k);
      const bs = g.board.get(u);
      if (bs) for (const p of bs) relax(n + p, c + g.city.transit!.routes[g.route[p]].headway / 2, u, 1, -1);
    } else {
      const p = u - n;
      if (g.next[p] >= 0) relax(g.next[p], c + g.nextMin[p], u, 2, -1);
      relax(g.entrance[p], c, u, 3, -1);
    }
  }
  if (!done[sb.node]) return null;

  // the chain of states from the start
  const chain: number[] = [];
  for (let v = sb.node; v >= 0; v = pred[v]) chain.push(v);
  chain.reverse();
  const t = g.city.transit!;
  const legs: Leg[] = [];
  let walk: Vec2[] = [from], walkMin = sa.metres / WALK_MPM;
  const endWalk = (): void => {
    if (walk.length > 1 && walkMin > 0) legs.push({ kind: 'walk', from: walk[0], to: walk[walk.length - 1], minutes: walkMin, path: walk });
  };
  walk.push({ x: wg.xs[sa.node], y: wg.ys[sa.node] });
  let ride: { p: number; stops: number; minutes: number } | null = null;
  for (let i = 1; i < chain.length; i++) {
    const v = chain[i], u = chain[i - 1];
    if (how[v] === 0) {
      const e = g.city.roads.edges[wg.adjEdge[predEdge[v]]];
      const pts = e.a === u ? e.pts : [...e.pts].reverse();
      for (let j = 1; j < pts.length; j++) walk.push(pts[j]);
      walkMin += wg.adjLen[predEdge[v]] / WALK_MPM;
    } else if (how[v] === 1) {
      endWalk();
      const p = v - n, r = t.routes[g.route[p]];
      legs.push({ kind: 'wait', stopId: r.stopIds[g.idx[p]], routeId: r.id, minutes: r.headway / 2 });
      ride = { p, stops: 0, minutes: 0 };
    } else if (how[v] === 2) {
      ride!.stops++;
      ride!.minutes += g.nextMin[u - n];
    } else {
      const p0 = ride!.p, ri = g.route[p0], r = t.routes[ri], d = g.dir[p0];
      const i0 = g.idx[p0], m = r.stopIds.length;
      const i1 = d > 0 ? (i0 + ride!.stops) % m : ((i0 - ride!.stops) % m + m) % m;
      legs.push({
        kind: 'ride', routeId: r.id, board: r.stopIds[i0], alight: r.stopIds[i1], stops: ride!.stops, minutes: ride!.minutes,
        path: ridePath(r, g.stopAt[ri], i0, ride!.stops, d),
      });
      ride = null;
      walk = [{ x: wg.xs[v], y: wg.ys[v] }];
      walkMin = 0;
    }
  }
  walk.push(to);
  walkMin += sb.metres / WALK_MPM;
  endWalk();
  let minutes = 0;
  for (const l of legs) minutes += l.minutes;
  return { legs, minutes };
}
