import { SpatialGrid } from '../core/spatial';
import { dist, polylineLength, projectToPolyline, pointAtChainage } from '../core/geom';
import type { Vec2, BBox } from '../core/geom';
import type { Graph, GNode, GEdge, RoadClass } from '../model/types';

/** Points closer than this (metres) are the same junction; edges are never split closer to an end. */
const JOIN = 0.5;
/** Tolerance (metres) for segment intersection, so crossings at polyline vertices are not missed. */
const EPS = 1e-3;
/** markCrossings walk step (metres). */
const CROSS_STEP = 10;
/** markCrossings never cuts closer than this to an edge end (metres). */
const CROSS_MIN = 1;

interface EdgePoint { eid: number; s: number; d: number }

/** Intersection of segments a-b and c-d with an absolute tolerance; parallel segments give null. */
function intersectEps(a: Vec2, b: Vec2, c: Vec2, d: Vec2): { t: number; pt: Vec2 } | null {
  const rx = b.x - a.x, ry = b.y - a.y;
  const sx = d.x - c.x, sy = d.y - c.y;
  const lr = Math.sqrt(rx * rx + ry * ry), ls = Math.sqrt(sx * sx + sy * sy);
  if (lr === 0 || ls === 0) return null;
  const den = rx * sy - ry * sx;
  if (Math.abs(den) <= 1e-12 * lr * ls) return null;
  const qx = c.x - a.x, qy = c.y - a.y;
  let t = (qx * sy - qy * sx) / den;
  const u = (qx * ry - qy * rx) / den;
  const et = EPS / lr, eu = EPS / ls;
  if (t < -et || t > 1 + et || u < -eu || u > 1 + eu) return null;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  return { t, pt: { x: a.x + rx * t, y: a.y + ry * t } };
}

function segBox(a: Vec2, b: Vec2, pad: number): BBox {
  return {
    minX: Math.min(a.x, b.x) - pad, minY: Math.min(a.y, b.y) - pad,
    maxX: Math.max(a.x, b.x) + pad, maxY: Math.max(a.y, b.y) + pad,
  };
}

function cumulative(pts: Vec2[]): number[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  return cum;
}

/** Point at chainage s using precomputed cumulative lengths. */
function pointAt(pts: Vec2[], cum: number[], s: number): Vec2 {
  for (let i = 1; i < pts.length; i++) {
    if (s <= cum[i] || i === pts.length - 1) {
      const l = cum[i] - cum[i - 1];
      const t = l === 0 ? 0 : Math.min(1, Math.max(0, (s - cum[i - 1]) / l));
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
  }
  return { x: pts[0].x, y: pts[0].y };
}

/** Sub-polyline between chainages s0 < s1, with the given exact end points. */
function slice(pts: Vec2[], cum: number[], s0: number, s1: number, p0: Vec2, p1: Vec2): Vec2[] {
  const out: Vec2[] = [{ x: p0.x, y: p0.y }];
  for (let i = 0; i < pts.length; i++) {
    if (cum[i] > s0 + 1e-6 && cum[i] < s1 - 1e-6) {
      const q = pts[i];
      if (dist(q, out[out.length - 1]) > 1e-6) out.push({ x: q.x, y: q.y });
    }
  }
  if (out.length > 1 && dist(out[out.length - 1], p1) <= 1e-6) out.pop();
  out.push({ x: p1.x, y: p1.y });
  return out;
}

/**
 * Planar-ish road network. Node and edge ids equal their array index and are never reused or
 * removed: splitting an edge keeps the original id for the first piece and appends the rest.
 */
export class RoadGraph implements Graph {
  readonly nodes: GNode[] = [];
  readonly edges: GEdge[] = [];
  /** Edge ids indexed per polyline segment. Query results are candidates (may repeat or be stale-wide). */
  readonly edgeIndex: SpatialGrid<number>;
  private readonly nodeIndex: SpatialGrid<number>;
  private readonly adj: number[][] = [];
  /** Edge this one was split from, or -1. */
  private readonly origin: number[] = [];
  private stamp = new Int32Array(256);
  private epoch = 0;

  constructor(readonly size: number, cell = 100) {
    this.edgeIndex = new SpatialGrid<number>(size, cell);
    this.nodeIndex = new SpatialGrid<number>(size, cell);
  }

  degree(nodeId: number): number {
    return this.adj[nodeId].length;
  }

  /** Incident edge ids (a self-loop appears twice). */
  edgesAt(nodeId: number): readonly number[] {
    return this.adj[nodeId];
  }

  componentOf(nodeId: number): Set<number> {
    const seen = new Set<number>([nodeId]);
    const stack = [nodeId];
    while (stack.length) {
      const n = stack.pop()!;
      for (const eid of this.adj[n]) {
        const e = this.edges[eid];
        const o = e.a === n ? e.b : e.a;
        if (!seen.has(o)) { seen.add(o); stack.push(o); }
      }
    }
    return seen;
  }

  nearestNode(p: Vec2, maxDist: number): number {
    let best = -1, bd = maxDist;
    for (const id of this.nodeIndex.query(segBox(p, p, maxDist))) {
      const d = dist(this.nodes[id], p);
      if (d < bd || (d === bd && (best < 0 || id < best))) { bd = d; best = id; }
    }
    return best;
  }

  /** All edges derived (by splitting) from any of ids, including ids themselves, ascending. */
  lineage(ids: number[]): number[] {
    const want = new Set(ids);
    const out: number[] = [];
    for (let i = 0; i < this.edges.length; i++) {
      for (let k = i; k >= 0; k = this.origin[k]) {
        if (want.has(k)) { out.push(i); break; }
      }
    }
    return out;
  }

  /** Unique candidate edge ids whose indexed segments overlap box, ascending. */
  private candidates(box: BBox): number[] {
    if (this.stamp.length < this.edges.length) {
      const s = new Int32Array(Math.max(this.edges.length, this.stamp.length * 2));
      s.set(this.stamp);
      this.stamp = s;
    }
    this.epoch++;
    const out: number[] = [];
    for (const id of this.edgeIndex.query(box)) {
      if (this.stamp[id] !== this.epoch) { this.stamp[id] = this.epoch; out.push(id); }
    }
    return out.sort((a, b) => a - b);
  }

  private addNode(p: Vec2): number {
    const id = this.nodes.length;
    this.nodes.push({ id, x: p.x, y: p.y });
    this.adj.push([]);
    this.nodeIndex.insert(id, segBox(p, p, 0));
    return id;
  }

  private addEdge(a: number, b: number, pts: Vec2[], cls: RoadClass, width: number, bridge: boolean, from: number, streetId?: string): number {
    const id = this.edges.length;
    const e: GEdge = { id, a, b, pts, cls, width, bridge };
    if (streetId !== undefined) e.streetId = streetId;
    this.edges.push(e);
    this.origin.push(from);
    this.adj[a].push(id);
    this.adj[b].push(id);
    for (let i = 1; i < pts.length; i++) this.edgeIndex.insert(id, segBox(pts[i - 1], pts[i], 0));
    return id;
  }

  private nearestEdgePoint(p: Vec2, maxDist: number): EdgePoint | null {
    let best: EdgePoint | null = null;
    for (const eid of this.candidates(segBox(p, p, maxDist))) {
      const pr = projectToPolyline(this.edges[eid].pts, p);
      if (pr.dist <= maxDist && (!best || pr.dist < best.d)) best = { eid, s: pr.s, d: pr.dist };
    }
    return best;
  }

  /**
   * Split edge eid at chainage s. Returns the junction node and the appended edge id
   * (-1 when s is within JOIN of an end, in which case that end node is returned).
   */
  private splitEdge(eid: number, s: number): { node: number; edge: number } {
    const e = this.edges[eid];
    const cum = cumulative(e.pts);
    const L = cum[cum.length - 1];
    if (s <= JOIN) return { node: e.a, edge: -1 };
    if (s >= L - JOIN) return { node: e.b, edge: -1 };
    const p = pointAt(e.pts, cum, s);
    const node = this.addNode(p);
    const first = slice(e.pts, cum, 0, s, e.pts[0], p);
    const second = slice(e.pts, cum, s, L, p, e.pts[e.pts.length - 1]);
    const oldB = e.b;
    e.pts = first;
    e.b = node;
    this.adj[node].push(eid);
    const ob = this.adj[oldB];
    ob.splice(ob.lastIndexOf(eid), 1);
    const edge = this.addEdge(node, oldB, second, e.cls, e.width, e.bridge, eid, e.streetId);
    return { node, edge };
  }

  /** Node for an endpoint: an existing node within snap, else a split of an edge within snap, else new. */
  private attach(p: Vec2, snap: number): number {
    const n = this.nearestNode(p, snap);
    if (n >= 0) return n;
    const ep = this.nearestEdgePoint(p, snap);
    if (ep) return this.splitEdge(ep.eid, ep.s).node;
    return this.addNode(p);
  }

  private hasTwin(a: number, b: number, pts: Vec2[], L: number): boolean {
    const mid = pointAtChainage(pts, L / 2).pt;
    for (const eid of this.adj[a]) {
      const e = this.edges[eid];
      if (!((e.a === a && e.b === b) || (e.a === b && e.b === a))) continue;
      const el = polylineLength(e.pts);
      if (Math.abs(el - L) < 1 && dist(pointAtChainage(e.pts, el / 2).pt, mid) < 1) return true;
    }
    return false;
  }

  /**
   * Add a road polyline. Endpoints snap to nodes (or edge interiors) within opts.snap (default 12 m);
   * every crossing with an existing edge splits both at a shared node. Returns the new edge ids
   * in order along the polyline. Identical duplicates of existing edges are not added.
   */
  addPolyline(ptsIn: Vec2[], cls: RoadClass, width: number, opts?: { snap?: number }): number[] {
    const snap = opts?.snap ?? 12;
    const pts: Vec2[] = [];
    for (const p of ptsIn) {
      if (!pts.length || dist(pts[pts.length - 1], p) > 1e-6) pts.push({ x: p.x, y: p.y });
    }
    if (pts.length < 2 || polylineLength(pts) <= 2 * JOIN) return [];

    const sNode = this.attach(pts[0], snap);
    pts[0] = { x: this.nodes[sNode].x, y: this.nodes[sNode].y };
    const eNode = this.attach(pts[pts.length - 1], snap);
    pts[pts.length - 1] = { x: this.nodes[eNode].x, y: this.nodes[eNode].y };
    const cum = cumulative(pts);
    const total = cum[cum.length - 1];
    if (total <= 2 * JOIN) return [];

    // Crossings with existing edges, by chainage along the new polyline.
    const events: { s: number; pt: Vec2 }[] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const li = cum[i] - cum[i - 1];
      if (li === 0) continue;
      const box = segBox(a, b, EPS);
      for (const eid of this.candidates(box)) {
        const ep = this.edges[eid].pts;
        for (let j = 1; j < ep.length; j++) {
          const c = ep[j - 1], d = ep[j];
          if (Math.max(c.x, d.x) < box.minX || Math.min(c.x, d.x) > box.maxX ||
              Math.max(c.y, d.y) < box.minY || Math.min(c.y, d.y) > box.maxY) continue;
          const r = intersectEps(a, b, c, d);
          if (!r) continue;
          const s = cum[i - 1] + r.t * li;
          if (s < JOIN || s > total - JOIN) continue;
          events.push({ s, pt: r.pt });
        }
      }
    }
    events.sort((p, q) => p.s - q.s || p.pt.x - q.pt.x || p.pt.y - q.pt.y);

    const stops: { s: number; node: number }[] = [{ s: 0, node: sNode }];
    for (const ev of events) {
      if (ev.s - stops[stops.length - 1].s < JOIN) continue;
      let node = this.nearestNode(ev.pt, JOIN);
      if (node < 0) {
        const ep = this.nearestEdgePoint(ev.pt, JOIN);
        if (!ep) continue;
        node = this.splitEdge(ep.eid, ep.s).node;
      }
      if (node === stops[stops.length - 1].node) continue;
      stops.push({ s: ev.s, node });
    }
    if (total - stops[stops.length - 1].s < JOIN && stops.length > 1) stops.pop();
    stops.push({ s: total, node: eNode });

    const out: number[] = [];
    for (let k = 1; k < stops.length; k++) {
      const A = stops[k - 1], B = stops[k];
      const piece = slice(pts, cum, A.s, B.s, this.nodes[A.node], this.nodes[B.node]);
      const L = polylineLength(piece);
      if (A.node === B.node && L <= 2 * JOIN) continue;
      if (this.hasTwin(A.node, B.node, piece, L)) continue;
      out.push(this.addEdge(A.node, B.node, piece, cls, width, false, -1));
    }
    return out;
  }

  /**
   * Walk every non-bridge edge at <= 10 m steps; contiguous runs of steps for which
   * isBarrier(stepStart, stepEnd) holds become separate edges with bridge = true. Every polyline
   * vertex is a step boundary. Dry gaps under 10 m between barrier runs are bridged over, and
   * pieces under 1 m are absorbed into a neighbour. Edges already marked as bridges are skipped.
   */
  markCrossings(isBarrier: (a: Vec2, b: Vec2) => boolean): void {
    const n0 = this.edges.length;
    for (let eid = 0; eid < n0; eid++) {
      const e = this.edges[eid];
      if (e.bridge) continue;
      const cum = cumulative(e.pts);
      const L = cum[cum.length - 1];
      if (L === 0) continue;
      // Steps of <= CROSS_STEP that follow the polyline (every vertex is a step boundary).
      const ss: number[] = [0];
      const sp: Vec2[] = [e.pts[0]];
      for (let i = 1; i < e.pts.length; i++) {
        const l = cum[i] - cum[i - 1];
        if (l === 0) continue;
        const m = Math.ceil(l / CROSS_STEP);
        for (let k = 1; k <= m; k++) {
          const f = k / m;
          ss.push(cum[i - 1] + l * f);
          sp.push(k === m ? e.pts[i] : {
            x: e.pts[i - 1].x + (e.pts[i].x - e.pts[i - 1].x) * f,
            y: e.pts[i - 1].y + (e.pts[i].y - e.pts[i - 1].y) * f,
          });
        }
      }
      // Runs of equal barrier state as pieces [s0, s1].
      const pieces: { s0: number; s1: number; wet: boolean }[] = [];
      for (let k = 0; k + 1 < sp.length; k++) {
        const wet = isBarrier(sp[k], sp[k + 1]);
        const last = pieces[pieces.length - 1];
        if (last && last.wet === wet) last.s1 = ss[k + 1];
        else pieces.push({ s0: ss[k], s1: ss[k + 1], wet });
      }
      if (!pieces.some((p) => p.wet)) continue;
      // Bridge over short dry gaps between barrier runs; absorb slivers near the edge ends.
      for (let k = 1; k + 1 < pieces.length; k++) {
        const p = pieces[k];
        if (!p.wet && p.s1 - p.s0 < CROSS_STEP) p.wet = true;
      }
      const merged: { s0: number; s1: number; wet: boolean }[] = [];
      for (const p of pieces) {
        const last = merged[merged.length - 1];
        if (last && (last.wet === p.wet || p.s1 - p.s0 < CROSS_MIN)) last.s1 = p.s1;
        else if (last && last.s1 - last.s0 < CROSS_MIN) { last.s1 = p.s1; last.wet = p.wet; }
        else merged.push({ ...p });
      }
      for (let c = merged.length - 1; c >= 1; c--) {
        const r = this.splitEdge(eid, merged[c].s0);
        if (r.edge >= 0) this.edges[r.edge].bridge = merged[c].wet;
      }
      e.bridge = merged[0].wet;
    }
  }
}
