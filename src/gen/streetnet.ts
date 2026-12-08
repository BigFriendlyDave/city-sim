import { dist, polylineLength, pointAtChainage } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { GEdge, RoadClass, Street } from '../model/types';
import type { RoadGraph } from './roadgraph';

/** A single vertex turning more than this (degrees) cuts an edge into two streets. */
const BEND_DEG = 50;
const COS_BEND = 0.6427876096865394; // cos 50 degrees
/** Chains continue through a junction when the turn is under this (degrees). */
const COS_CONTINUE = -0.8660254037844386; // dot of outgoing directions for a 30 degree turn
/** Window (m) either side of a vertex used to measure its turn, and lookahead for junction directions. */
const WINDOW = 6;
const LOOK = 10;
/** Bends this close (m) to an edge end are left alone. */
const BEND_MARGIN = 3;
const MAIN_MAX = 4000;
export const DEFAULT_SCALE = 5;

/** Cut edges at sharp interior bends (> 50 degrees over +-6 m) so each street is a set of whole edges. */
function splitSharpBends(roads: RoadGraph): void {
  for (let i = 0; i < roads.edges.length; i++) {
    if (roads.isRemoved(i)) continue;
    for (;;) {
      const e = roads.edges[i];
      if (e.cls === 'footpath' || e.pts.length < 3) break;
      const cum: number[] = [0];
      for (let k = 1; k < e.pts.length; k++) cum.push(cum[k - 1] + dist(e.pts[k - 1], e.pts[k]));
      const L = cum[cum.length - 1];
      let best = -1, bestDot = COS_BEND;
      for (let k = 1; k < e.pts.length - 1; k++) {
        if (cum[k] < BEND_MARGIN || L - cum[k] < BEND_MARGIN) continue;
        const a = pointAtChainage(e.pts, Math.max(0, cum[k] - WINDOW)).pt;
        const b = pointAtChainage(e.pts, Math.min(L, cum[k] + WINDOW)).pt;
        const p = e.pts[k];
        const ux = p.x - a.x, uy = p.y - a.y, vx = b.x - p.x, vy = b.y - p.y;
        const lu = Math.sqrt(ux * ux + uy * uy), lv = Math.sqrt(vx * vx + vy * vy);
        if (lu === 0 || lv === 0) continue;
        const d = (ux * vx + uy * vy) / (lu * lv);
        if (d < bestDot) { bestDot = d; best = k; }
      }
      if (best < 0) break;
      roads.splitAtVertex(i, best);
    }
  }
}

/** Unit direction leaving the node at the given end of an edge (end 0 = a, 1 = b), over LOOK metres. */
function leaving(e: GEdge, end: 0 | 1, node: Vec2): Vec2 {
  const L = polylineLength(e.pts);
  const s = Math.min(LOOK, L);
  const q = pointAtChainage(e.pts, end === 0 ? s : L - s).pt;
  const dx = q.x - node.x, dy = q.y - node.y;
  const l = Math.sqrt(dx * dx + dy * dy);
  return l === 0 ? { x: 1, y: 0 } : { x: dx / l, y: dy / l };
}

/** Polyline of an edge in travel direction. */
const oriented = (e: GEdge, fwd: boolean): Vec2[] => (fwd ? e.pts : e.pts.slice().reverse());

/**
 * Turn the road graph's non-footpath edges into Street chains, oriented outward from the centre.
 *
 * Edges are first cut (via RoadGraph.splitAtVertex, appending edges) at interior bends over 50
 * degrees. Then at every node, pairs of edges of equal class that turn less than 30 degrees are
 * linked, straightest first (each edge end links at most once), and linked edges form a chain.
 * Main chains over 4 km are cut at edge boundaries into near-equal sections; a motorway chain
 * stays whole (one street, one motorway number).
 *
 * Sets edge.streetId to a temporary id ("#<n>"); nameStreets returns the old->new id map, which
 * relabelEdges applies. Street fields: name/word empty, scale 5, skip13 false, districtId from the
 * district at the street's midpoint. line[0] is the end nearer the centre.
 */
export function assembleStreets(roads: RoadGraph, centre: Vec2, districtAt: (x: number, y: number) => number): Street[] {
  splitSharpBends(roads);
  const E = roads.edges.length;
  const live = (e: GEdge): boolean => e.cls !== 'footpath' && !roads.isRemoved(e.id);
  // slot = edge * 2 + end; link[slot] = the slot it continues into at the same node.
  const link = new Int32Array(2 * E).fill(-1);
  for (const n of roads.nodes) {
    if (roads.isNodeRemoved(n.id)) continue;
    const slots: { slot: number; dir: Vec2; cls: RoadClass }[] = [];
    for (const eid of roads.edgesAt(n.id)) {
      const e = roads.edges[eid];
      if (!live(e)) continue;
      if (e.a === n.id) slots.push({ slot: eid * 2, dir: leaving(e, 0, n), cls: e.cls });
      if (e.b === n.id) slots.push({ slot: eid * 2 + 1, dir: leaving(e, 1, n), cls: e.cls });
    }
    if (slots.length < 2) continue;
    const cand: { dot: number; i: number; j: number }[] = [];
    for (let i = 0; i < slots.length; i++) {
      for (let j = i + 1; j < slots.length; j++) {
        if (slots[i].cls !== slots[j].cls || (slots[i].slot >> 1) === (slots[j].slot >> 1)) continue;
        const dot = slots[i].dir.x * slots[j].dir.x + slots[i].dir.y * slots[j].dir.y;
        if (dot < COS_CONTINUE) cand.push({ dot, i: slots[i].slot, j: slots[j].slot });
      }
    }
    cand.sort((p, q) => p.dot - q.dot || p.i - q.i || p.j - q.j);
    for (const c of cand) {
      if (link[c.i] >= 0 || link[c.j] >= 0) continue;
      link[c.i] = c.j;
      link[c.j] = c.i;
    }
  }

  const seen = new Uint8Array(E);
  const streets: Street[] = [];
  const centreD = (p: Vec2): number => dist(p, centre);
  for (let e0 = 0; e0 < E; e0++) {
    if (seen[e0] || !live(roads.edges[e0])) continue;
    // walk back to the start of the chain (or round a cycle back to e0)
    let cur = e0, inSlot = e0 * 2;
    for (;;) {
      const prev = link[inSlot];
      if (prev < 0) break;
      cur = prev >> 1;
      inSlot = prev ^ 1;
      if (cur === e0) break;
    }
    const chain: { eid: number; fwd: boolean }[] = [];
    for (;;) {
      seen[cur] = 1;
      chain.push({ eid: cur, fwd: (inSlot & 1) === 0 });
      const next = link[inSlot ^ 1];
      if (next < 0 || seen[next >> 1]) break;
      cur = next >> 1;
      inSlot = next;
    }
    const cls = roads.edges[e0].cls;
    const lens = chain.map((c) => polylineLength(roads.edges[c.eid].pts));
    let parts: [number, number][] = [[0, chain.length]];
    if (cls === 'main') {
      const total = lens.reduce((a, b) => a + b, 0);
      const n = Math.min(chain.length, Math.ceil(total / MAIN_MAX));
      if (n > 1) {
        parts = [];
        const cum: number[] = [0];
        for (const l of lens) cum.push(cum[cum.length - 1] + l);
        let from = 0;
        for (let k = 1; k < n; k++) {
          const target = (total * k) / n;
          // edge boundary closest to the target, leaving at least one edge per remaining section
          let bi = from + 1;
          for (let i = from + 1; i <= chain.length - (n - k); i++) {
            if (Math.abs(cum[i] - target) < Math.abs(cum[bi] - target)) bi = i;
          }
          parts.push([from, bi]);
          from = bi;
        }
        parts.push([from, chain.length]);
      }
    }
    for (const [i0, i1] of parts) {
      let items = chain.slice(i0, i1);
      let line: Vec2[] = [];
      for (const it of items) {
        const pts = oriented(roads.edges[it.eid], it.fwd);
        line = line.length ? line.concat(pts.slice(1)) : pts.slice();
      }
      if (centreD(line[0]) > centreD(line[line.length - 1])) {
        line = line.reverse();
        items = items.slice().reverse();
      }
      const length = polylineLength(line);
      const mid = pointAtChainage(line, length / 2).pt;
      const id = `#${streets.length}`;
      for (const it of items) roads.edges[it.eid].streetId = id;
      streets.push({
        id, name: '', word: '', edgeIds: items.map((it) => it.eid), line, length, cls,
        districtId: districtAt(mid.x, mid.y), scale: DEFAULT_SCALE, skip13: false,
      });
    }
  }
  return streets;
}

/** Rewrite edge.streetId through an old->new street id map (as returned by nameStreets). */
export function relabelEdges(roads: RoadGraph, map: ReadonlyMap<string, string>): void {
  for (const e of roads.edges) {
    if (e.streetId === undefined) continue;
    const n = map.get(e.streetId);
    if (n !== undefined) e.streetId = n;
  }
}
