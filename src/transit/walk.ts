import { polylineLength } from '../core/geom';
import type { Graph } from '../model/types';

/** Walkable roads (every class but motorway) as a compressed adjacency list over road node ids, both ways. */
export interface WalkGraph {
  n: number;
  xs: Float64Array;
  ys: Float64Array;
  /** Neighbours of node i are adj[adjStart[i] .. adjStart[i + 1]). */
  adjStart: Int32Array;
  adj: Int32Array;
  /** Metres along the edge. */
  adjLen: Float64Array;
  /** Road edge id. */
  adjEdge: Int32Array;
}

/** Binary min-heap of int values keyed by number; ties pop the lower value first (deterministic in every engine). */
export class MinHeap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size(): number { return this.keys.length; }
  /** Key of the next pop (heap must be non-empty). */
  peekKey(): number { return this.keys[0]; }
  private less(i: number, j: number): boolean {
    return this.keys[i] < this.keys[j] || (this.keys[i] === this.keys[j] && this.vals[i] < this.vals[j]);
  }
  private swap(i: number, j: number): void {
    const k = this.keys[i]; this.keys[i] = this.keys[j]; this.keys[j] = k;
    const v = this.vals[i]; this.vals[i] = this.vals[j]; this.vals[j] = v;
  }
  push(key: number, v: number): void {
    this.keys.push(key); this.vals.push(v);
    let i = this.keys.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p); i = p;
    }
  }
  pop(): number {
    const top = this.vals[0];
    const lk = this.keys.pop()!, lv = this.vals.pop()!;
    if (this.keys.length) {
      this.keys[0] = lk; this.vals[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < this.keys.length && this.less(l, m)) m = l;
        if (r < this.keys.length && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m); i = m;
      }
    }
    return top;
  }
}

export function buildWalkGraph(roads: Graph): WalkGraph {
  const n = roads.nodes.length;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  for (const nd of roads.nodes) { xs[nd.id] = nd.x; ys[nd.id] = nd.y; }
  const deg = new Int32Array(n + 1);
  const walk = roads.edges.filter((e) => e.cls !== 'motorway' && e.a !== e.b);
  for (const e of walk) { deg[e.a]++; deg[e.b]++; }
  const adjStart = new Int32Array(n + 1);
  for (let i = 0; i < n; i++) adjStart[i + 1] = adjStart[i] + deg[i];
  const m = adjStart[n];
  const adj = new Int32Array(m), adjLen = new Float64Array(m), adjEdge = new Int32Array(m);
  const fill = adjStart.slice(0, n);
  for (const e of walk) {
    const len = polylineLength(e.pts);
    for (const [u, v] of [[e.a, e.b], [e.b, e.a]]) {
      const k = fill[u]++;
      adj[k] = v; adjLen[k] = len; adjEdge[k] = e.id;
    }
  }
  return { n, xs, ys, adjStart, adj, adjLen, adjEdge };
}

/** Dijkstra from src, popping by (metres, node id); returns the nodes within maxMetres and their distances. */
function search(g: WalkGraph, src: number, maxMetres: number, dst = -1): { dist: Map<number, number>; pred: Map<number, number> } {
  const dist = new Map<number, number>([[src, 0]]);
  const pred = new Map<number, number>();
  const done = new Set<number>();
  const h = new MinHeap();
  h.push(0, src);
  while (h.size) {
    const d = h.peekKey();
    const u = h.pop();
    if (done.has(u) || d > dist.get(u)!) continue;
    done.add(u);
    if (u === dst) break;
    for (let k = g.adjStart[u]; k < g.adjStart[u + 1]; k++) {
      const v = g.adj[k], nd = d + g.adjLen[k];
      if (nd > maxMetres) continue;
      const old = dist.get(v);
      if (old === undefined || nd < old) { dist.set(v, nd); pred.set(v, u); h.push(nd, v); }
    }
  }
  for (const v of [...dist.keys()]) if (!done.has(v) && dst < 0) dist.delete(v);
  return { dist, pred };
}

/** Walking distance (m) from src to every node within maxMetres. */
export function walkFrom(g: WalkGraph, src: number, maxMetres: number): Map<number, number> {
  return search(g, src, maxMetres).dist;
}

/** The shortest walk from src to dst within maxMetres, as road nodes from src to dst; null if none. */
export function walkPath(g: WalkGraph, src: number, dst: number, maxMetres: number): { metres: number; nodes: number[] } | null {
  const { dist, pred } = search(g, src, maxMetres, dst);
  const metres = dist.get(dst);
  if (metres === undefined) return null;
  const nodes = [dst];
  while (nodes[nodes.length - 1] !== src) nodes.push(pred.get(nodes[nodes.length - 1])!);
  return { metres, nodes: nodes.reverse() };
}
