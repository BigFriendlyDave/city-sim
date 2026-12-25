import { SpatialGrid } from '../core/spatial';
import { dist, polylineLength, projectToPolyline, pointAtChainage } from '../core/geom';
import type { Vec2, BBox } from '../core/geom';
import type { Graph, GNode, GEdge, RoadClass } from '../model/types';

/**
 * Junction cluster radius (metres): crossings and nodes closer than this become one node, so no two
 * nodes are closer and no edge made by addPolyline is shorter.
 */
const CLUSTER = 1.2;
/** Tolerance (metres) for segment intersection, so crossings at polyline vertices are not missed. */
const EPS = 1e-3;
/** markCrossings walk step (metres). */
const CROSS_STEP = 10;
/** markCrossings never cuts closer than this to an edge end (metres). */
const CROSS_MIN = CLUSTER;
/** Grade-separated adds: an event within this of a chosen junction point joins it (metres). */
const JUNC_TOL = 2;
/** Grade-separated crossings: bridge half-span floor, abutment beyond the crossed road, and full-span cap (m). */
const GS_HALF_MIN = 20;
const GS_ABUT = 10;
const GS_MAX = 80;

interface EdgePoint { eid: number; s: number; d: number }
/** A crossing found while adding a polyline: chainage along it, point, crossed edge (as found). */
interface Ev { s: number; pt: Vec2; eid: number; sin: number }
/** Crossings sharing one junction node; s/pt are the anchor (first crossing, or the endpoint). */
interface Group { s: number; pt: Vec2; evs: Ev[]; node: number }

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

export function cumulative(pts: Vec2[]): number[] {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  return cum;
}

/** Point at chainage s using precomputed cumulative lengths. */
export function pointAt(pts: Vec2[], cum: number[], s: number): Vec2 {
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
export function slice(pts: Vec2[], cum: number[], s0: number, s1: number, p0: Vec2, p1: Vec2): Vec2[] {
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
 * Planar road network. Node and edge ids equal their array index and are never reused: splitting
 * an edge keeps the original id for the first piece and appends the rest (see lineage()).
 *
 * Guarantees from addPolyline: proper crossings become shared nodes; nodes stay >= 1.2 m apart and
 * new edges >= 1.2 m long (junction clustering may bend edges by up to about that much).
 *
 * Grade-separated adds (addPolyline opts.gradeSeparated, used for motorways) are the exception: the
 * new line shares nodes only at its ends and at the chosen junction points; every other crossing
 * stays a crossing without a node, and the new line's piece over it is a bridge edge. Such a
 * bridge/other-edge crossing is a legal grade-separated crossing, not a planarity violation.
 * Later normal adds must not cross those lines (they would join them at a node) unless they pass
 * under them (opts.passUnder, which bridges the crossed edge instead).
 *
 * Preconditions / limitations (callers must avoid or handle):
 * - collinear overlaps are not merged: a polyline running along an existing edge is only joined
 *   where its ends attach (an exact duplicate edge is skipped);
 * - a polyline's self-intersections are not split;
 * - deletion is two-phase: removeEdges/dissolveNode tombstone edges (and nodes left without
 *   edges) so ids stay equal to array indices; removed items stay in nodes/edges (isRemoved /
 *   isNodeRemoved tell) but are ignored by every query and by later additions. compact() then
 *   drops them and RENUMBERS all nodes and edges (ids again equal indices) and rebuilds the
 *   indices; it returns old->new maps (-1 = removed). Edge ids held outside the graph (e.g. the
 *   route lists returned by buildMainRoads) are invalid after compact() unless mapped through
 *   edgeMap, and lineage() restarts (pieces of merged/removed edges lose their origin);
 * - markCrossings snaps cuts to nodes within 1.2 m but otherwise does not re-check planarity.
 */
export class RoadGraph implements Graph {
  readonly nodes: GNode[] = [];
  readonly edges: GEdge[] = [];
  /** Edge ids indexed per polyline segment. Query results are candidates (may repeat or be stale-wide). */
  edgeIndex: SpatialGrid<number>;
  private nodeIndex: SpatialGrid<number>;
  private adj: number[][] = [];
  /** Edge this one was split from, or -1. */
  private origin: number[] = [];
  /** Tombstones (1 = removed) until compact(). */
  private deadEdge: number[] = [];
  private deadNode: number[] = [];
  private stamp = new Int32Array(256);
  private epoch = 0;

  constructor(readonly size: number, private readonly cell = 100) {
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
      if (this.deadNode[id]) continue;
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
      if (this.deadEdge[i]) continue;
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
      if (this.stamp[id] !== this.epoch) { this.stamp[id] = this.epoch; if (!this.deadEdge[id]) out.push(id); }
    }
    return out.sort((a, b) => a - b);
  }

  private addNode(p: Vec2): number {
    const id = this.nodes.length;
    this.nodes.push({ id, x: p.x, y: p.y });
    this.adj.push([]);
    this.deadNode.push(0);
    this.nodeIndex.insert(id, segBox(p, p, 0));
    return id;
  }

  private addEdge(a: number, b: number, pts: Vec2[], cls: RoadClass, width: number, bridge: boolean, from: number, streetId?: string): number {
    const id = this.edges.length;
    const e: GEdge = { id, a, b, pts, cls, width, bridge };
    if (streetId !== undefined) e.streetId = streetId;
    this.edges.push(e);
    this.origin.push(from);
    this.deadEdge.push(0);
    this.adj[a].push(id);
    this.adj[b].push(id);
    for (let i = 1; i < pts.length; i++) this.edgeIndex.insert(id, segBox(pts[i - 1], pts[i], 0));
    return id;
  }

  private nearestEdgePoint(p: Vec2, maxDist: number, accept?: (eid: number) => boolean): EdgePoint | null {
    let best: EdgePoint | null = null;
    for (const eid of this.candidates(segBox(p, p, maxDist))) {
      if (accept && !accept(eid)) continue;
      const pr = projectToPolyline(this.edges[eid].pts, p);
      if (pr.dist <= maxDist && (!best || pr.dist < best.d)) best = { eid, s: pr.s, d: pr.dist };
    }
    return best;
  }

  /** True if edge id is root or was split (possibly repeatedly) from root. */
  private descends(id: number, root: number): boolean {
    for (let k = id; k >= 0; k = this.origin[k]) if (k === root) return true;
    return false;
  }

  /**
   * Split edge eid at chainage s and join both pieces at node `onto` (the pieces are bent to end
   * exactly on it). Returns the appended edge id, or -1 when onto is already an end of the edge.
   */
  private splitEdge(eid: number, s: number, onto: number): { node: number; edge: number } {
    const e = this.edges[eid];
    if (onto === e.a || onto === e.b) return { node: onto, edge: -1 };
    const cum = cumulative(e.pts);
    const L = cum[cum.length - 1];
    const sc = s < 0 ? 0 : s > L ? L : s;
    const np = this.nodes[onto];
    const first = slice(e.pts, cum, 0, sc, e.pts[0], np);
    const second = slice(e.pts, cum, sc, L, np, e.pts[e.pts.length - 1]);
    const oldB = e.b;
    e.pts = first;
    e.b = onto;
    this.adj[onto].push(eid);
    const ob = this.adj[oldB];
    ob.splice(ob.lastIndexOf(eid), 1);
    // first piece: its old index entries still cover it except near a bent end
    this.edgeIndex.insert(eid, segBox(first[first.length - 2], first[first.length - 1], 0));
    const edge = this.addEdge(onto, oldB, second, e.cls, e.width, e.bridge, eid, e.streetId);
    return { node: onto, edge };
  }

  /**
   * Split edge eid exactly at its interior vertex vi (0 < vi < pts.length - 1) with a new node there
   * (no snapping, so topology is unchanged). The first piece keeps the id; returns the appended id.
   */
  splitAtVertex(eid: number, vi: number): number {
    const e = this.edges[eid];
    if (vi <= 0 || vi >= e.pts.length - 1) return -1;
    const at = e.pts[vi];
    const node = this.addNode(at);
    const first = e.pts.slice(0, vi + 1);
    const second = e.pts.slice(vi);
    const oldB = e.b;
    e.pts = first;
    e.b = node;
    this.adj[node].push(eid);
    const ob = this.adj[oldB];
    ob.splice(ob.lastIndexOf(eid), 1);
    return this.addEdge(node, oldB, second, e.cls, e.width, e.bridge, eid, e.streetId);
  }

  /** Split edge eid at chainage s onto the node within CLUSTER of that point (or a new node there). */
  private splitNear(eid: number, s: number): { node: number; edge: number } {
    const e = this.edges[eid];
    const q = pointAt(e.pts, cumulative(e.pts), s);
    let node = this.nearestNode(q, CLUSTER);
    if (node < 0) node = this.addNode(q);
    return this.splitEdge(eid, s, node);
  }

  /** Node for an endpoint: an existing node within snap, else a split of an edge within snap, else new. */
  private attach(p: Vec2, snap: number): number {
    const n = this.nearestNode(p, snap);
    if (n >= 0) return n;
    const ep = this.nearestEdgePoint(p, snap);
    if (ep) return this.splitNear(ep.eid, ep.s).node;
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
   * every crossing with an existing edge splits both at a shared node. Crossings closer than
   * CLUSTER (1.2 m) to each other, to an endpoint or to an existing node share one junction node:
   * the crossed edges and the new line are bent by at most about CLUSTER to meet there, which keeps
   * nodes >= CLUSTER apart and edges >= CLUSTER long. Returns the new edge ids in order along the
   * polyline. Identical duplicates of existing edges are not added.
   *
   * opts.gradeSeparated: only crossings within 2 m of one of `junctions` (or within CLUSTER of the
   * ends) become shared nodes. Every other crossing is left without a node and the new line is
   * cut there into a bridge piece spanning crossing +- max(20 m, crossed width / sin(angle) / 2 +
   * 10 m), full span capped at 80 m. Returned ids then include those bridge pieces, in order.
   *
   * opts.passUnder: crossings (away from the ends) with edges it accepts get no node either; the
   * crossed edge is instead cut there into a bridge piece (same span rule, with this line's
   * width), so the new line passes under it. Crossed edges that already are bridges stay as they are.
   */
  addPolyline(
    ptsIn: Vec2[], cls: RoadClass, width: number,
    opts?: { snap?: number; gradeSeparated?: { junctions: Vec2[] }; passUnder?: (e: GEdge) => boolean },
  ): number[] {
    const snap = Math.max(CLUSTER, opts?.snap ?? 12);
    const pts: Vec2[] = [];
    for (const p of ptsIn) {
      if (!pts.length || dist(pts[pts.length - 1], p) > 1e-6) pts.push({ x: p.x, y: p.y });
    }
    if (pts.length < 2 || polylineLength(pts) < CLUSTER) return [];

    const sNode = this.attach(pts[0], snap);
    pts[0] = { x: this.nodes[sNode].x, y: this.nodes[sNode].y };
    const eNode = this.attach(pts[pts.length - 1], snap);
    pts[pts.length - 1] = { x: this.nodes[eNode].x, y: this.nodes[eNode].y };
    const cum = cumulative(pts);
    const total = cum[cum.length - 1];
    if (total < CLUSTER) return [];

    // Crossings with existing edges, by chainage along the new polyline.
    const events: Ev[] = [];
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
          const lc = dist(c, d);
          const sin = lc === 0 ? 1 : Math.abs((b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)) / (li * lc);
          events.push({ s: cum[i - 1] + r.t * li, pt: r.pt, eid, sin });
        }
      }
    }
    events.sort((p, q) => p.s - q.s || p.pt.x - q.pt.x || p.pt.y - q.pt.y || p.eid - q.eid);

    // Grade separation: crossings away from the chosen junctions and the ends become bridge spans
    // on this line (gradeSeparated) or on the crossed edge (passUnder).
    const spans: [number, number][] = [];
    const under: Ev[] = [];
    const halfSpan = (w: number, sin: number): number => Math.min(GS_MAX / 2, Math.max(GS_HALF_MIN, w / Math.max(sin, 0.05) / 2 + GS_ABUT));
    if (opts?.gradeSeparated || opts?.passUnder) {
      const junc = opts.gradeSeparated?.junctions;
      const endPt = pts[pts.length - 1];
      let k = 0;
      for (const ev of events) {
        const atEnd = ev.s < 2 * CLUSTER || total - ev.s < 2 * CLUSTER ||
          dist(ev.pt, pts[0]) < 2 * CLUSTER || dist(ev.pt, endPt) < 2 * CLUSTER;
        if (!atEnd && opts.passUnder?.(this.edges[ev.eid])) { under.push(ev); continue; }
        if (atEnd || !junc || junc.some((j) => dist(j, ev.pt) <= JUNC_TOL)) { events[k++] = ev; continue; }
        const half = halfSpan(this.edges[ev.eid].width, ev.sin);
        spans.push([ev.s - half, ev.s + half]);
      }
      events.length = k;
    }

    // Cluster crossings into junctions.
    const ePos = this.nodes[eNode];
    const start: Group = { s: 0, pt: pts[0], evs: [], node: sNode };
    const end: Group = { s: total, pt: ePos, evs: [], node: eNode };
    const mids: Group[] = [];
    for (const ev of events) {
      if (total - ev.s < CLUSTER || dist(ev.pt, ePos) < CLUSTER) { end.evs.push(ev); continue; }
      const last = mids.length ? mids[mids.length - 1] : start;
      if (ev.s - last.s < CLUSTER || dist(ev.pt, last.pt) < CLUSTER) last.evs.push(ev);
      else mids.push({ s: ev.s, pt: ev.pt, evs: [ev], node: -1 });
    }
    while (mids.length) {
      const m = mids[mids.length - 1];
      if (total - m.s >= CLUSTER && dist(m.pt, ePos) >= CLUSTER) break;
      end.evs.push(...m.evs);
      mids.pop();
    }
    const groups = [start, ...mids, end];
    for (const gr of groups) {
      if (gr.node < 0) {
        let bd = CLUSTER;
        for (const ev of gr.evs) {
          const n = this.nearestNode(ev.pt, CLUSTER);
          if (n >= 0) {
            const d = dist(this.nodes[n], ev.pt);
            if (d < bd || (d === bd && n < gr.node)) { bd = d; gr.node = n; }
          }
        }
        if (gr.node < 0) gr.node = this.addNode(gr.pt);
      }
      for (const ev of gr.evs) {
        const ep = this.nearestEdgePoint(ev.pt, 3 * CLUSTER, (id) => this.descends(id, ev.eid));
        if (ep) this.splitEdge(ep.eid, ep.s, gr.node);
      }
    }

    const out: number[] = [];
    for (let k = 1; k < groups.length; k++) {
      const A = groups[k - 1], B = groups[k];
      if (A.node === B.node && B.s - A.s <= 4 * CLUSTER) continue;
      const piece = slice(pts, cum, A.s, B.s, this.nodes[A.node], this.nodes[B.node]);
      const L = polylineLength(piece);
      if (A.node === B.node && L <= 4 * CLUSTER) continue;
      if (this.hasTwin(A.node, B.node, piece, L)) continue;
      const eid = this.addEdge(A.node, B.node, piece, cls, width, false, -1);
      out.push(eid);
      if (!spans.length) continue;
      // Bridge pieces: spans clipped to this piece, rescaled to its (possibly bent) length.
      const f = B.s > A.s ? L / (B.s - A.s) : 1;
      const local = spans
        .map(([a, b]): [number, number] => [Math.max(0, (a - A.s) * f), Math.min(L, (b - A.s) * f)])
        .filter(([a, b]) => b > a)
        .sort((x, y) => x[0] - y[0] || x[1] - y[1]);
      if (!local.length) continue;
      const n0 = this.edges.length;
      this.bridgeSpans(eid, local, L);
      for (let id = this.edges.length - 1; id >= n0; id--) out.push(id);
    }
    // Passing under: bridge the crossed edges (grouped per edge, ascending id).
    under.sort((p, q) => p.eid - q.eid || p.s - q.s);
    for (let i = 0; i < under.length;) {
      const eid = under[i].eid;
      const e = this.edges[eid];
      const local: [number, number][] = [];
      for (; i < under.length && under[i].eid === eid; i++) {
        const sc = projectToPolyline(e.pts, under[i].pt).s;
        const half = halfSpan(width, under[i].sin);
        local.push([sc - half, sc + half]);
      }
      if (e.bridge || this.deadEdge[eid]) continue;
      const L = polylineLength(e.pts);
      this.bridgeSpans(eid, local.map(([a, b]): [number, number] => [Math.max(0, a), Math.min(L, b)]).sort((x, y) => x[0] - y[0] || x[1] - y[1]), L);
    }
    return out;
  }

  /**
   * Walk every non-bridge edge at <= 10 m steps; contiguous runs of steps for which
   * isBarrier(stepStart, stepEnd) holds become separate edges with bridge = true. Every polyline
   * vertex is a step boundary. Dry gaps under 10 m between barrier runs are bridged over, and
   * pieces under 1 m are absorbed into a neighbour. Edges already marked as bridges are skipped,
   * and so are edges rejected by `only` (when given).
   */
  markCrossings(isBarrier: (a: Vec2, b: Vec2) => boolean, only?: (e: GEdge) => boolean): void {
    const n0 = this.edges.length;
    for (let eid = 0; eid < n0; eid++) {
      const e = this.edges[eid];
      if (e.bridge || this.deadEdge[eid] || (only && !only(e))) continue;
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
      // Bridge over short dry gaps between barrier runs.
      for (let k = 1; k + 1 < pieces.length; k++) {
        const p = pieces[k];
        if (!p.wet && p.s1 - p.s0 < CROSS_STEP) p.wet = true;
      }
      this.splitPieces(eid, pieces);
    }
  }

  /** Split edge eid (length L) into bridge pieces over the sorted, clipped spans and plain pieces between. */
  private bridgeSpans(eid: number, spans: [number, number][], L: number): void {
    const pieces: { s0: number; s1: number; wet: boolean }[] = [];
    let at = 0;
    for (const [a, b] of spans) {
      if (b <= at) continue;
      if (a > at) pieces.push({ s0: at, s1: a, wet: false });
      pieces.push({ s0: Math.max(a, at), s1: b, wet: true });
      at = b;
    }
    if (at < L) pieces.push({ s0: at, s1: L, wet: false });
    if (pieces.length) this.splitPieces(eid, pieces);
  }

  /** Merge slivers under 1.2 m into neighbours, then split edge eid at piece starts, flagging bridge pieces. */
  private splitPieces(eid: number, pieces: { s0: number; s1: number; wet: boolean }[]): void {
    const merged: { s0: number; s1: number; wet: boolean }[] = [];
    for (const p of pieces) {
      const last = merged[merged.length - 1];
      if (last && (last.wet === p.wet || p.s1 - p.s0 < CROSS_MIN)) last.s1 = p.s1;
      else if (last && last.s1 - last.s0 < CROSS_MIN) { last.s1 = p.s1; last.wet = p.wet; }
      else merged.push({ ...p });
    }
    for (let c = merged.length - 1; c >= 1; c--) {
      const r = this.splitNear(eid, merged[c].s0);
      if (r.edge >= 0) this.edges[r.edge].bridge = merged[c].wet;
    }
    this.edges[eid].bridge = merged[0].wet;
  }

  /**
   * Bridge exactly the given chainage spans. spansOf(pts, cum) returns [s0, s1] spans (any order,
   * may overlap) for one non-bridge edge; each merged span becomes its own bridge edge. Edges
   * already marked as bridges are skipped.
   */
  markSpans(spansOf: (pts: Vec2[], cum: number[]) => [number, number][]): void {
    const n0 = this.edges.length;
    for (let eid = 0; eid < n0; eid++) {
      const e = this.edges[eid];
      if (e.bridge || this.deadEdge[eid]) continue;
      const cum = cumulative(e.pts);
      const L = cum[cum.length - 1];
      const spans = spansOf(e.pts, cum)
        .map(([a, b]): [number, number] => [Math.max(0, a), Math.min(L, b)])
        .filter(([a, b]) => b > a)
        .sort((x, y) => x[0] - y[0]);
      if (!spans.length) continue;
      this.bridgeSpans(eid, spans, L);
    }
  }

  /** The edge this one was split from, or -1. */
  originOf(edgeId: number): number {
    return this.origin[edgeId];
  }

  isRemoved(edgeId: number): boolean {
    return this.deadEdge[edgeId] === 1;
  }

  isNodeRemoved(nodeId: number): boolean {
    return this.deadNode[nodeId] === 1;
  }

  /** Live node ids within r of p, ascending. */
  nodesNear(p: Vec2, r: number): number[] {
    const out: number[] = [];
    for (const id of this.nodeIndex.query(segBox(p, p, r))) {
      if (!this.deadNode[id] && dist(this.nodes[id], p) <= r) out.push(id);
    }
    return out;
  }

  /** Unique live edge ids whose indexed segments overlap box, ascending (candidates: refine). */
  edgesIn(box: BBox): number[] {
    return this.candidates(box);
  }

  /** A copy with the same ids, which later additions to this graph leave alone. */
  clone(): RoadGraph {
    const out = new RoadGraph(this.size, this.cell);
    for (const n of this.nodes) out.addNode(n);
    for (const e of this.edges) out.addEdge(e.a, e.b, e.pts.slice(), e.cls, e.width, e.bridge, -1, e.streetId);
    out.adj = this.adj.map((l) => l.slice());
    out.origin = this.origin.slice();
    out.deadNode = this.deadNode.slice();
    out.deadEdge = this.deadEdge.slice();
    return out;
  }

  /**
   * A separate graph of the live edges touching box, with their nodes, both in their present order: a polyline added
   * inside the box comes out there as it would here, so a caller can look before adding it.
   */
  excerpt(box: BBox): RoadGraph {
    const out = new RoadGraph(this.size, this.cell);
    const ids = this.candidates(box);
    const nodes = new Set<number>();
    for (const id of ids) nodes.add(this.edges[id].a).add(this.edges[id].b);
    const map = new Map<number, number>();
    for (const n of [...nodes].sort((a, b) => a - b)) map.set(n, out.addNode(this.nodes[n]));
    for (const id of ids) {
      const e = this.edges[id];
      out.addEdge(map.get(e.a)!, map.get(e.b)!, e.pts.slice(), e.cls, e.width, e.bridge, -1, e.streetId);
    }
    return out;
  }

  /** Tombstone edges (see class doc); nodes left with no edges are tombstoned too. */
  removeEdges(ids: readonly number[]): void {
    for (const eid of ids) {
      if (this.deadEdge[eid]) continue;
      this.deadEdge[eid] = 1;
      const e = this.edges[eid];
      for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) {
        const l = this.adj[n];
        for (let k = l.length - 1; k >= 0; k--) if (l[k] === eid) l.splice(k, 1);
        if (!l.length) this.deadNode[n] = 1;
      }
    }
  }

  /**
   * Merge the two edges at a degree-2 node into one (the lower id survives with the joined
   * polyline; the other edge and the node are tombstoned). Only when both edges have the same
   * class, width, bridge flag and streetId, and the merge would not make a self-loop.
   */
  dissolveNode(nodeId: number): boolean {
    const l = this.adj[nodeId];
    if (this.deadNode[nodeId] || l.length !== 2 || l[0] === l[1]) return false;
    const [i1, i2] = l[0] < l[1] ? [l[0], l[1]] : [l[1], l[0]];
    const e1 = this.edges[i1], e2 = this.edges[i2];
    if (e1.cls !== e2.cls || e1.width !== e2.width || e1.bridge !== e2.bridge || e1.streetId !== e2.streetId) return false;
    const a = e1.a === nodeId ? e1.b : e1.a;
    const b = e2.a === nodeId ? e2.b : e2.a;
    if (a === b) return false;
    const p1 = e1.a === nodeId ? e1.pts.slice().reverse() : e1.pts.slice();
    const p2 = e2.a === nodeId ? e2.pts.slice(1) : e2.pts.slice(0, -1).reverse();
    e1.pts = p1.concat(p2);
    e1.a = a;
    e1.b = b;
    for (let k = p1.length; k < e1.pts.length; k++) this.edgeIndex.insert(i1, segBox(e1.pts[k - 1], e1.pts[k], 0));
    this.deadEdge[i2] = 1;
    const lb = this.adj[b];
    lb[lb.indexOf(i2)] = i1;
    this.adj[nodeId] = [];
    this.deadNode[nodeId] = 1;
    return true;
  }

  /**
   * Drop tombstoned nodes and edges (and nodes with no edges), renumber the rest in their current order (ids = indices
   * again), and rebuild adjacency and spatial indices. Returns old->new id maps (-1 = removed).
   */
  compact(): { nodeMap: Int32Array; edgeMap: Int32Array } {
    const nodeMap = new Int32Array(this.nodes.length).fill(-1);
    const edgeMap = new Int32Array(this.edges.length).fill(-1);
    const oldNodes = this.nodes.slice(), oldEdges = this.edges.slice(), oldOrigin = this.origin;
    const oldDeadNode = this.deadNode, oldDeadEdge = this.deadEdge, oldAdj = this.adj;
    this.nodes.length = 0;
    this.edges.length = 0;
    this.adj = [];
    this.origin = [];
    this.deadNode = [];
    this.deadEdge = [];
    this.nodeIndex = new SpatialGrid<number>(this.size, this.cell);
    this.edgeIndex = new SpatialGrid<number>(this.size, this.cell);
    for (let i = 0; i < oldNodes.length; i++) {
      if (oldDeadNode[i] || !oldAdj[i].length) continue;
      nodeMap[i] = this.addNode(oldNodes[i]);
    }
    for (let i = 0; i < oldEdges.length; i++) {
      if (oldDeadEdge[i]) continue;
      const e = oldEdges[i];
      edgeMap[i] = this.addEdge(nodeMap[e.a], nodeMap[e.b], e.pts, e.cls, e.width, e.bridge, -1, e.streetId);
    }
    for (let i = 0; i < oldEdges.length; i++) {
      if (edgeMap[i] >= 0 && oldOrigin[i] >= 0) this.origin[edgeMap[i]] = edgeMap[oldOrigin[i]];
    }
    return { nodeMap, edgeMap };
  }
}
