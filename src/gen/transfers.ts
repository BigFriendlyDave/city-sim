import { dist, norm, perp, pointAtChainage, polylineLength, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { makeRng, deriveSeed } from '../core/rng';
import type { RailNode, Transfer, WaterEdge, WaterNode } from '../model/types';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import { waterBarrier } from './mainroads';

// Transfers join travel modes: station entrances (rail <-> walking), landings (water <-> walking)
// and footbridges (walking <-> walking across the river).
//
// Every transfer's roadNode is the walking-network node at the transfer itself (the station door or
// the jetty head); a footpath edge joins it to the nearest street node. That link may be longer
// than 150 m when no street is near (free-standing stations): the footpath is then built to the
// nearest street node that can be reached over dry land.

/** Longest footbridge-free stretch of river (m). */
export const MAX_BRIDGE_GAP = 1500;
/** Footpath width (m). */
const PATH_W = 3;
const SEARCH_RADII = [150, 300, 600, 1200, 2500, 5000, 10000];
const TRY_NEAREST = 300;
/** Footbridge approach: dry margin beyond the water edge (m) and how far to look for streets (m). */
const BANK_MARGIN = 12;
const SHIFT_STEP = 60;
const SHIFT_TRIES = 12;

type Pt = Vec2;
const UNDER_MOTORWAY = (e: { cls: string; bridge: boolean }): boolean => e.cls === 'motorway' && e.bridge;
const isStreetEdge = (cls: string): boolean => cls === 'main' || cls === 'local' || cls === 'lane';

function centreOfComponent(roads: RoadGraph, from: number): Uint8Array {
  const seen = new Uint8Array(roads.nodes.length);
  const stack = [from];
  seen[from] = 1;
  while (stack.length) {
    const n = stack.pop()!;
    for (const eid of roads.edgesAt(n)) {
      const e = roads.edges[eid];
      if (e.cls === 'motorway') continue;
      const o = e.a === n ? e.b : e.a;
      if (!seen[o]) { seen[o] = 1; stack.push(o); }
    }
  }
  return seen;
}

/**
 * True if segment a-b cuts a motorway edge that is not a bridge piece, or a non-motorway bridge
 * (a footpath must not join either). Motorway bridge pieces are crossed under (passUnder).
 */
function crossesProtected(roads: RoadGraph, a: Pt, b: Pt): boolean {
  const box = { minX: Math.min(a.x, b.x) - 1, minY: Math.min(a.y, b.y) - 1, maxX: Math.max(a.x, b.x) + 1, maxY: Math.max(a.y, b.y) + 1 };
  for (const id of roads.edgesIn(box)) {
    const e = roads.edges[id];
    if (e.cls === 'motorway' ? e.bridge : !e.bridge) continue;
    for (let i = 1; i < e.pts.length; i++) if (segIntersect(a, b, e.pts[i - 1], e.pts[i])) return true;
  }
  return false;
}

function nearMotorway(roads: RoadGraph, p: Pt, r: number, bridges = false): boolean {
  for (const id of roads.edgesIn({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
    const e = roads.edges[id];
    if (e.cls !== 'motorway' || (e.bridge && !bridges)) continue;
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      if (dist(p, { x: a.x + dx * t, y: a.y + dy * t }) < r) return true;
    }
  }
  return false;
}

/** Street nodes (not on a motorway, in the centre's walking component), nearest first. */
function streetNodesNear(roads: RoadGraph, comp: Uint8Array, p: Pt, radius: number): number[] {
  const out: number[] = [];
  for (const id of roads.nodesNear(p, radius)) {
    if (!comp[id]) continue;
    let street = false, motor = false;
    for (const eid of roads.edgesAt(id)) {
      const c = roads.edges[eid].cls;
      if (c === 'motorway') motor = true;
      else if (isStreetEdge(c)) street = true;
    }
    if (street && !motor) out.push(id);
  }
  return out.sort((a, b) => dist(roads.nodes[a], p) - dist(roads.nodes[b], p) || a - b);
}

/**
 * Footpath from p to the nearest street node reachable over dry land without touching a motorway or
 * bridge. Returns the node at p, or -1 when no street node qualifies.
 */
function linkToStreet(roads: RoadGraph, comp: Uint8Array, p0: Pt, water: Water, into: { len: number }): number {
  // A door under a motorway bridge piece must not snap onto it: nudge it clear.
  let p = p0;
  for (let r = 4; r <= 12 && nearMotorway(roads, p, 2.5, true); r += 4) {
    for (let k = 0; k < 16; k++) {
      const q = { x: p0.x + DIRS[k].x * r, y: p0.y + DIRS[k].y * r };
      if (!nearMotorway(roads, q, 2.5, true) && !water.isWater(q.x, q.y)) { p = q; break; }
    }
  }
  const wet = waterBarrier(water.isWater);
  for (const r of SEARCH_RADII) {
    const cands = streetNodesNear(roads, comp, p, r).slice(0, TRY_NEAREST);
    for (const id of cands) {
      const q = roads.nodes[id];
      if (dist(p, q) < 2) continue;
      if (crossesProtected(roads, p, q) || wet(p, q) || nearMotorway(roads, p, 2)) continue;
      const ids = roads.addPolyline([p, { x: q.x, y: q.y }], 'footpath', PATH_W, { snap: 1.2, passUnder: UNDER_MOTORWAY });
      if (!ids.length) continue;
      into.len = polylineLength(roads.edges[ids[0]].pts);
      const first = roads.edges[ids[0]];
      return dist(roads.nodes[first.a], p) <= dist(roads.nodes[first.b], p) ? first.a : first.b;
    }
  }
  return -1;
}

/** Nearest point on the river bank (dry) to a landing, searching outwards from the water node. */
function bankPoint(water: Water, from: Pt): Pt | null {
  for (let r = 6; r <= 400; r += 6) {
    for (let k = 0; k < 16; k++) {
      // 16 fixed unit directions without trig (rotating by 22.5 degrees via precomputed table)
      const d = DIRS[k];
      const q = { x: from.x + d.x * r, y: from.y + d.y * r };
      if (!water.isWater(q.x, q.y) && !water.isWater(q.x + d.x * 8, q.y + d.y * 8)) return q;
    }
  }
  return null;
}
const DIRS: Vec2[] = [
  [1, 0], [0.9238795325112867, 0.3826834323650898], [0.7071067811865476, 0.7071067811865476], [0.3826834323650898, 0.9238795325112867],
  [0, 1], [-0.3826834323650898, 0.9238795325112867], [-0.7071067811865476, 0.7071067811865476], [-0.9238795325112867, 0.3826834323650898],
  [-1, 0], [-0.9238795325112867, -0.3826834323650898], [-0.7071067811865476, -0.7071067811865476], [-0.3826834323650898, -0.9238795325112867],
  [0, -1], [0.3826834323650898, -0.9238795325112867], [0.7071067811865476, -0.7071067811865476], [0.9238795325112867, -0.3826834323650898],
].map(([x, y]) => ({ x, y }));

/** Chainage along the polyline of the point nearest to p. */
function chainageOf(pts: Vec2[], p: Pt): number {
  let best = 0, bd = Infinity, acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const l = Math.sqrt(l2);
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    const d = dist(p, { x: a.x + dx * t, y: a.y + dy * t });
    if (d < bd) { bd = d; best = acc + l * t; }
    acc += l;
  }
  return best;
}

/**
 * Add transfers. Footpath edges are added to `roads` (never joined to a motorway, never over
 * water except as footbridge pieces flagged bridge = true). Order: footbridges first (so walking
 * reaches both banks), then station entrances, then landings.
 */
export function buildTransfers(
  seed: number, roads: RoadGraph, rail: { nodes: RailNode[] }, waterGraph: { nodes: WaterNode[]; edges: WaterEdge[] }, water: Water,
  centrePt: Vec2 = { x: roads.size / 2, y: roads.size / 2 },
): Transfer[] {
  const rng = makeRng(deriveSeed(seed, 'transfers'));
  void rng;
  const transfers: Transfer[] = [];
  const centre = roads.nearestNode(centrePt, roads.size);
  const wet = waterBarrier(water.isWater);
  const river = water.bodies.find((b) => b.kind === 'river');

  // ---- Footbridges: no 1.5 km stretch of river without a road bridge or footbridge.
  if (river && centre >= 0) {
    const cl = river.centreline;
    const total = polylineLength(cl);
    const crossings: number[] = [];
    const noteCrossings = (): void => {
      crossings.length = 0;
      for (const e of roads.edges) {
        if (!e.bridge || roads.isRemoved(e.id)) continue;
        const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
        const s = chainageOf(cl, m);
        const c = pointAtChainage(cl, s).pt;
        // a bridge over the river: its middle is wet and within the river's reach
        if (water.isWater(m.x, m.y) && dist(m, c) <= 400) crossings.push(s);
      }
      crossings.sort((a, b) => a - b);
    };
    noteCrossings();
    const comp = centreOfComponent(roads, centre);
    let added = 0;
    for (let guard = 0; guard < 60; guard++) {
      // largest gap between consecutive crossings (map ends count as crossings)
      const pts = [0, ...crossings, total];
      let gi = -1, gap = MAX_BRIDGE_GAP;
      for (let i = 1; i < pts.length; i++) if (pts[i] - pts[i - 1] > gap) { gap = pts[i] - pts[i - 1]; gi = i; }
      if (gi < 0) break;
      const lo = pts[gi - 1], hi = pts[gi];
      // One bridge must leave both remaining stretches within the limit when the gap allows it.
      const sMax = Math.min(hi - 100, lo + MAX_BRIDGE_GAP);
      const sMin = hi - lo <= 2 * MAX_BRIDGE_GAP ? Math.max(lo + 100, hi - MAX_BRIDGE_GAP) : lo + 100;
      const mid = hi - lo <= 2 * MAX_BRIDGE_GAP ? (lo + hi) / 2 : lo + MAX_BRIDGE_GAP - 100;
      let done = false;
      for (let k = 0; k < SHIFT_TRIES * 2 && !done; k++) {
        const shift = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * SHIFT_STEP;
        const s = mid + shift;
        if (s < sMin || s > sMax) continue;
        const { pt, dir } = pointAtChainage(cl, s);
        const n = norm(perp(dir));
        const wid = river.width[Math.min(river.width.length - 1, Math.round(s / (total / (river.width.length - 1))))] ?? 150;
        const ends: Pt[] = [];
        for (const sg of [1, -1]) {
          let off = wid / 2;
          while (off < wid / 2 + 300 && water.isWater(pt.x + n.x * sg * off, pt.y + n.y * sg * off)) off += 4;
          off += BANK_MARGIN;
          ends.push({ x: pt.x + n.x * sg * off, y: pt.y + n.y * sg * off });
        }
        const nodesFor = (e: Pt): number | -1 => {
          for (const r of [400, 1500, 3000]) {
            for (const id of streetNodesNear(roads, comp, e, r).slice(0, TRY_NEAREST)) {
              const q = roads.nodes[id];
              if (dist(q, e) < 8) continue;
              if (crossesProtected(roads, e, q) || wet(e, q) || nearMotorway(roads, e, 2)) continue;
              return id;
            }
          }
          return -1;
        };
        const a = nodesFor(ends[0]), b = nodesFor(ends[1]);
        if (a < 0 || b < 0) continue;
        const qa = roads.nodes[a], qb = roads.nodes[b];
        if (crossesProtected(roads, ends[0], ends[1]) || nearMotorway(roads, ends[0], 2) || nearMotorway(roads, ends[1], 2)) continue;
        const path = [{ x: qa.x, y: qa.y }, ends[0], ends[1], { x: qb.x, y: qb.y }];
        const n0 = roads.edges.length;
        const ids = roads.addPolyline(path, 'footpath', PATH_W, { snap: 1.2, passUnder: UNDER_MOTORWAY });
        if (!ids.length) continue;
        roads.markCrossings(wet, (e) => e.id >= n0 && e.cls === 'footpath');
        const first = roads.edges[ids[0]];
        added++;
        transfers.push({ id: `footbridge-${added}`, kind: 'footbridge', roadNode: first.a });
        crossings.push(s);
        crossings.sort((x, y) => x - y);
        done = true;
      }
      if (!done) break;
    }
  }

  // ---- Station entrances.
  const comp = centre >= 0 ? centreOfComponent(roads, centre) : new Uint8Array(roads.nodes.length);
  for (const n of rail.nodes) {
    if (!n.station) continue;
    const len = { len: 0 };
    const door = linkToStreet(roads, comp, { x: n.x, y: n.y }, water, len);
    if (door >= 0) transfers.push({ id: `station-${n.id}`, kind: 'station_entrance', roadNode: door, railNode: n.id });
  }

  // ---- Landings.
  for (const w of waterGraph.nodes) {
    if (w.kind !== 'landing') continue;
    const bank = bankPoint(water, { x: w.x, y: w.y });
    if (!bank) continue;
    const len = { len: 0 };
    const head = linkToStreet(roads, comp, bank, water, len);
    if (head >= 0) transfers.push({ id: `landing-${w.id}`, kind: 'landing', roadNode: head, waterNode: w.id });
  }
  return transfers;
}
