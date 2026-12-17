import { dist, projectToPolyline } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import { datan2 } from '../../core/dmath';
import { deriveSeed, makeRng } from '../../core/rng';
import type { TransitStop } from '../../model/types';
import { MinHeap } from '../../transit/walk';
import type { Pipeline } from '../city';

/** A tram route's ends lie this far from the centre (m x k), short of the city edge. */
export const TRAM_END_MIN = 5000, TRAM_END_MAX = 6500;
/** Degrees between a route's two ends, seen from the centre. */
export const TRAM_APART = 90;
/** Degrees between the ends of different routes (so they take different radials). */
export const TRAM_SPREAD = 35;
/** The fallback band's inner edge (m x k), for a map where no pair of ends fits the band. */
const TRAM_END_FALLBACK = 3000;
/** Cost per metre: trams keep to main roads and take local streets only where they must. */
const MAIN_COST = 1, LOCAL_COST = 3;
/** An end near a rail stop or a shopping street (m x k) is preferred. */
const END_ANCHOR_R = 300;
/** Most spread ends considered for pairing. */
const PAIR_POOL = 12;

/** A tram route's path over the road graph: road node ids from end A to end B, and the edge ids joining them. */
export interface TramLine { nodes: number[]; edges: number[] }

const DEG = 180 / Math.PI;
const adiff = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

interface End { node: number; bearing: number; prio: number; direct: number }

/**
 * The tram routes' paths: ends in the outer suburbs (TRAM_END_MIN-TRAM_END_MAX m x k out), paired across the centre at
 * least TRAM_APART apart, each joined by the cheapest path over main and local roads (main roads cheaper).
 */
export function tramLines(seed: number, p: Pipeline, railStops: TransitStop[]): TramLine[] {
  const g = p.g;
  const size = g.size;
  const k = size / 15000;
  const c = p.centre;
  const usable = (eid: number): boolean => {
    const e = g.edges[eid];
    return !!e && !g.isRemoved(eid) && (e.cls === 'main' || e.cls === 'local');
  };
  const n = g.nodes.length;
  const len = new Float64Array(g.edges.length);
  g.edges.forEach((e, i) => { let s = 0; for (let j = 1; j < e.pts.length; j++) s += dist(e.pts[j - 1], e.pts[j]); len[i] = s; });
  const touches = (id: number, cls: 'main' | null): boolean => g.edgesAt(id).some((eid) => usable(eid) && (cls === null || g.edges[eid].cls === cls));

  // the root: the usable node nearest the centre
  let root = -1, rd = Infinity;
  for (let i = 0; i < n; i++) {
    if (g.isNodeRemoved(i) || !touches(i, null)) continue;
    const d = dist(g.nodes[i], c);
    if (d < rd) { rd = d; root = i; }
  }
  if (root < 0) return [];

  // one Dijkstra from the root: every node's cheapest path in, as a parent edge
  const cost = new Float64Array(n).fill(Infinity), metres = new Float64Array(n), parent = new Int32Array(n).fill(-1);
  cost[root] = 0;
  const heap = new MinHeap();
  heap.push(0, root);
  while (heap.size) {
    const key = heap.peekKey();
    const u = heap.pop();
    if (key > cost[u]) continue;
    for (const eid of g.edgesAt(u)) {
      if (!usable(eid)) continue;
      const e = g.edges[eid];
      const v = e.a === u ? e.b : e.a;
      const nc = cost[u] + len[eid] * (e.cls === 'main' ? MAIN_COST : LOCAL_COST);
      if (nc < cost[v] || (nc === cost[v] && parent[v] >= 0 && eid < parent[v])) {
        if (nc < cost[v]) heap.push(nc, v);
        cost[v] = nc; metres[v] = metres[u] + len[eid]; parent[v] = eid;
      }
    }
  }

  const bearingOf = (q: Vec2): number => datan2(q.y - c.y, q.x - c.x) * DEG;
  const shopLines = p.streets.filter((s) => p.shopping.some((a) => a.streetIds.includes(s.id)) && s.line.length >= 2).map((s) => s.line);
  const anchorR = END_ANCHOR_R * k;
  const prioOf = (q: Vec2): number => {
    if (railStops.some((s) => dist(s.at, q) <= anchorR)) return 0;
    for (const line of shopLines) {
      if (projectToPolyline(line, q).dist <= anchorR) return 1;
    }
    return 2;
  };
  const candidates = (lo: number, hi: number): End[] => {
    const out: End[] = [];
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(cost[i]) || i === root || !touches(i, 'main')) continue;
      const d = dist(g.nodes[i], c);
      if (d < lo || d > hi) continue;
      out.push({ node: i, bearing: bearingOf(g.nodes[i]), prio: prioOf(g.nodes[i]), direct: metres[i] / d });
    }
    return out.sort((a, b) => a.prio - b.prio || a.direct - b.direct || a.node - b.node);
  };

  const rng = makeRng(deriveSeed(seed, 'trams'));
  const want = k >= 1 ? 3 + rng.int(0, 1) : 1 + rng.int(0, 1);

  /**
   * Up to `want` pairs of ends from the candidates, at least TRAM_APART apart. The ends are spread TRAM_SPREAD apart
   * (best first, up to PAIR_POOL). The pairing is searched exactly: the most pairs, then the best-ranked ends, then the
   * most nearly opposite pairs.
   */
  const pairsFrom = (cands: End[]): [End, End][] => {
    const chosen: End[] = [];
    for (const e of cands) {
      if (chosen.length >= PAIR_POOL) break;
      if (chosen.some((x) => adiff(x.bearing, e.bearing) < TRAM_SPREAD)) continue;
      chosen.push(e);
    }
    const m = chosen.length;
    let best: [number, number][] = [], bestRank = Infinity, bestOpp = -1;
    const cur: [number, number][] = [];
    const used = new Array<boolean>(m).fill(false);
    const better = (rank: number, opp: number): boolean =>
      cur.length > best.length || (cur.length === best.length && (rank < bestRank || (rank === bestRank && opp > bestOpp)));
    const search = (i: number, rank: number, opp: number): void => {
      if (better(rank, opp)) { best = cur.slice(); bestRank = rank; bestOpp = opp; }
      if (cur.length >= want) return;
      for (let a = i; a < m; a++) {
        if (used[a]) continue;
        used[a] = true;
        for (let b = a + 1; b < m; b++) {
          if (used[b]) continue;
          const d = adiff(chosen[a].bearing, chosen[b].bearing);
          if (d < TRAM_APART) continue;
          used[b] = true; cur.push([a, b]);
          search(a + 1, rank + a + b, opp + d);
          cur.pop(); used[b] = false;
        }
        used[a] = false;
      }
    };
    search(0, 0, 0);
    return best.map(([a, b]) => [chosen[a], chosen[b]] as [End, End]);
  };

  let pairs = pairsFrom(candidates(TRAM_END_MIN * k, TRAM_END_MAX * k));
  if (!pairs.length) pairs = pairsFrom(candidates(TRAM_END_FALLBACK * k, TRAM_END_MAX * k));
  if (!pairs.length) {
    // last resort: the two most distant reachable main-road nodes at least TRAM_APART apart
    const all = candidates(0, Infinity).sort((a, b) => dist(g.nodes[b.node], c) - dist(g.nodes[a.node], c) || a.node - b.node);
    for (let i = 0; i < all.length && !pairs.length; i++) {
      const j = all.findIndex((x) => adiff(x.bearing, all[i].bearing) >= TRAM_APART);
      if (j >= 0) pairs = [[all[i], all[j]]];
    }
  }

  /** The path from a node in to the root: [nodes, edges]. */
  const inward = (v: number): [number[], number[]] => {
    const nodes = [v], edges: number[] = [];
    while (v !== root) {
      const eid = parent[v];
      const e = g.edges[eid];
      v = e.a === v ? e.b : e.a;
      edges.push(eid); nodes.push(v);
    }
    return [nodes, edges];
  };
  return pairs.map(([A, B]) => {
    const [an, ae] = inward(A.node), [bn, be] = inward(B.node);
    // join where the two paths in meet, so the route never runs in and out along the same street
    const onB = new Map(bn.map((v, i) => [v, i]));
    const ia = an.findIndex((v) => onB.has(v)), ib = onB.get(an[ia])!;
    return {
      nodes: [...an.slice(0, ia + 1), ...bn.slice(0, ib).reverse()],
      edges: [...ae.slice(0, ia), ...be.slice(0, ib).reverse()],
    };
  });
}
