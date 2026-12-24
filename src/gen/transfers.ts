import { dist, norm, perp, pointAtChainage, pointInPolygon, polylineLength, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { Plot, RailNode, Street, Transfer, WaterEdge, WaterNode } from '../model/types';
import type { RoadGraph } from './roadgraph';
import type { Water } from './water';
import { waterBarrier } from './mainroads';
import { NAME_ONLY } from './addressing';

// Transfers join travel modes: station entrances (rail <-> walking), landings (water <-> walking)
// and footbridges (walking <-> walking across the river).
//
// Every transfer's roadNode is the walking-network node at the transfer itself (the station door or
// the jetty head); a footpath edge joins it to the nearest street node. That link may be longer
// than 150 m when no street is near (free-standing stations): the footpath is then built to the
// nearest street node that can be reached over dry land. An underground station gets no building or
// footpath here: its node is provisional, the nearest street node within UNDERGROUND_ENTRANCE_R (or, where
// streets stop short of it, within the next of UNDERGROUND_WIDEN). The entrances stage gives it its building
// and moves the node to that door.

/** Longest footbridge-free stretch of river (m). */
export const MAX_BRIDGE_GAP = 1500;
/** Footpath width (m). */
const PATH_W = 3;
const SEARCH_RADII = [150, 300, 600, 1200, 2500, 5000, 10000];
/** Valid candidate street nodes weighed per link (nearest first). */
const CANDIDATES = 20;
/**
 * Stations ignore plots of their own station building: a station plot with a corner within this distance
 * of the door (m). placeStations stands the building up to 72 m from its node; stations are far further apart.
 */
export const STATION_PLOT_R = 75;
/** An underground station's street entrance: the nearest street node within this distance (m). */
export const UNDERGROUND_ENTRANCE_R = 150;
/** Wider searches for an underground station's entrance where no street node is within UNDERGROUND_ENTRANCE_R (m). */
const UNDERGROUND_WIDEN = [300, 600, 1200];
/** Footbridge approach: dry margin beyond the water edge (m) and how far to look for streets (m). */
const BANK_MARGIN = 12;
/** Footbridge approach: how far to look for streets (m). */
const FOOT_RADII = [400, 1500, 3000];
const SHIFT_STEP = 60;
const SHIFT_TRIES = 12;

type Pt = Vec2;
const UNDER_MOTORWAY = (e: { cls: string; bridge: boolean }): boolean => e.cls === 'motorway' && e.bridge;
const UNDER_ANY_MOTORWAY = (e: { cls: string }): boolean => e.cls === 'motorway';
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
function crossesProtected(roads: RoadGraph, a: Pt, b: Pt, prot?: number[], bNode = -1): boolean {
  const box = { minX: Math.min(a.x, b.x) - 1, minY: Math.min(a.y, b.y) - 1, maxX: Math.max(a.x, b.x) + 1, maxY: Math.max(a.y, b.y) + 1 };
  // a link ending at a bridge's ground-level end (bNode, where a street goes on at grade) joins it, not crosses it
  const grounded = bNode >= 0 && roads.edgesAt(bNode).some((id) => !roads.edges[id].bridge && isStreetEdge(roads.edges[id].cls));
  for (const id of prot ?? roads.edgesIn(box)) {
    const e = roads.edges[id];
    if (!prot && (e.cls === 'motorway' ? e.bridge : !e.bridge)) continue;
    if (grounded && (e.a === bNode || e.b === bNode) && e.cls !== 'motorway') {
      let other = false;
      for (let i = 1; i < e.pts.length && !other; i++) {
        const h = segIntersect(a, b, e.pts[i - 1], e.pts[i]);
        if (h && h.t < 1 - 1e-6) other = true;
      }
      if (other) return true;
      continue;
    }
    for (let i = 1; i < e.pts.length; i++) if (segIntersect(a, b, e.pts[i - 1], e.pts[i])) return true;
  }
  return false;
}

/** True if the straight link a-b would cross an existing footpath (and so split it at a new node). */
function crossesFootpath(roads: RoadGraph, a: Pt, b: Pt): boolean {
  const box = { minX: Math.min(a.x, b.x) - 1, minY: Math.min(a.y, b.y) - 1, maxX: Math.max(a.x, b.x) + 1, maxY: Math.max(a.y, b.y) + 1 };
  for (const id of roads.edgesIn(box)) {
    const e = roads.edges[id];
    if (e.cls !== 'footpath') continue;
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

/** Street nodes (not on or beside a motorway, in the centre's walking component), nearest first. */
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
    // a node beside a motorway bridge piece would pull a footpath's snap onto the bridge
    if (street && !motor && !nearMotorway(roads, roads.nodes[id], 2.5, true)) out.push(id);
  }
  return out.sort((a, b) => dist(roads.nodes[a], p) - dist(roads.nodes[b], p) || a - b);
}

/** Plots a footpath may never cross (and so never demolish): stations, schools, churches, the shopping centre. */
const isProtected = (pl: Plot): boolean => NAME_ONLY.has(pl.type);

/** Plots indexed for footpath routing; gap_site plots are open ground and never block. */
class PlotIndex {
  private readonly grid: SpatialGrid<Plot>;
  readonly used = new Set<string>();
  converted = 0;
  constructor(size: number, readonly plots: Plot[], private readonly scaleOf: (streetId: string) => number) {
    this.grid = new SpatialGrid<Plot>(size, 50);
    for (const pl of plots) {
      this.used.add(pl.id);
      const xs = pl.footprint.map((v) => v.x), ys = pl.footprint.map((v) => v.y);
      this.grid.insert(pl, { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) });
    }
  }

  /** Plots whose footprint segment a-b cuts (or whose footprint contains a). `door` exempts its own station. */
  crossed(a: Pt, b: Pt, door?: Pt): Plot[] {
    const out: Plot[] = [];
    const box = { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) };
    for (const pl of this.grid.query(box)) {
      if (pl.type === 'gap_site') continue;
      if (door && pl.type === 'station' && pl.footprint.some((v) => dist(v, door) <= STATION_PLOT_R)) continue;
      const f = pl.footprint;
      let hit = pointInPolygon(a, f);
      for (let i = 0; i < f.length && !hit; i++) if (segIntersect(a, b, f[i], f[(i + 1) % f.length])) hit = true;
      if (hit) out.push(pl);
    }
    return out;
  }

  /**
   * Turn plots into gap sites (as addressing does for unbuilt slots): number hidden, id in gap form, no units.
   * Protected plots are never passed in (chooseNode rejects links crossing them); skip them all the same.
   */
  convert(list: Iterable<Plot>): void {
    for (const pl of list) {
      if (pl.type === 'gap_site' || isProtected(pl)) continue;
      // car parks are vacant already, with an id in gap form for their number slot: keep it; failing that,
      // their positional slot on the street's real scale
      if (pl.address.number !== undefined || !pl.id.includes('|gap')) {
        const n = pl.address.number ?? (Math.floor(pl.s0 / this.scaleOf(pl.streetId)) * 2 + (pl.side === 1 ? 1 : 2));
        let id = `${pl.streetId}|gap${n}|${pl.side}`;
        for (let k = 2; this.used.has(id); k++) id = `${pl.streetId}|gap${n}|${pl.side}#${k}`;
        this.used.add(id);
        pl.id = id;
      }
      pl.type = 'gap_site';
      pl.dwellings = 0;
      pl.businessUnits = 0;
      pl.address.number = undefined;
      pl.address.numberTo = undefined;
      pl.address.name = undefined;
      pl.address.subUnits = undefined;
      this.converted++;
    }
  }
}

/**
 * The street node to link p to: among the nearest valid street nodes (reachable over dry land, no
 * motorway or bridge crossing, no protected building in the way) the first whose straight link
 * crosses no plot, else the one crossing the fewest plots. Returns null when no street node qualifies.
 */
function chooseNode(
  roads: RoadGraph, comp: Uint8Array, p: Pt, water: Water, plots: PlotIndex, radii: number[], door?: Pt, underpass = false,
): { id: number; crossed: Plot[] } | null {
  const wet = waterBarrier(water.isWater);
  const seen = new Set<number>();
  let best: { id: number; crossed: Plot[] } | null = null;
  // links that would cut an existing footpath in two are used only when nothing else qualifies
  let split: { id: number; crossed: Plot[] } | null = null;
  let tried = 0;
  for (const r of radii) {
    // the protected edges within r of p, queried once per radius (each link p-q lies inside that box)
    const prot = roads.edgesIn({ minX: p.x - r - 1, minY: p.y - r - 1, maxX: p.x + r + 1, maxY: p.y + r + 1 })
      .filter((id) => roads.edges[id].cls === 'motorway' ? !roads.edges[id].bridge && !underpass : roads.edges[id].bridge);
    for (const id of streetNodesNear(roads, comp, p, r)) {
      if (seen.has(id)) continue;
      seen.add(id);
      const q = roads.nodes[id];
      if (dist(p, q) < 2 || crossesProtected(roads, p, q, prot, id) || wet(p, q)) continue;
      const crossed = plots.crossed(p, q, door);
      if (crossed.some(isProtected)) continue;
      if (crossesFootpath(roads, p, q)) {
        if (!split || crossed.length < split.crossed.length) split = { id, crossed };
        if (++tried >= CANDIDATES) return best ?? split;
        continue;
      }
      if (!best || crossed.length < best.crossed.length) best = { id, crossed };
      if (!crossed.length) return best;
      if (++tried >= CANDIDATES) return best;
    }
    if (best) return best;
  }
  return best ?? split;
}

/**
 * Footpath from p to a nearby street node (see chooseNode), converting any plots it must cross to
 * gap sites. Returns the node at p, or -1 when no street node qualifies. `underpass`: the footpath may also pass
 * under a motorway on the ground, which is bridged over it (a station hemmed in by a motorway).
 */
function linkToStreet(
  roads: RoadGraph, comp: Uint8Array, p0: Pt, water: Water, plots: PlotIndex, radii: number[] = SEARCH_RADII, underpass = false,
): number {
  // A door under a motorway bridge piece must not snap onto it: nudge it clear.
  let p = p0;
  for (let r = 4; r <= 12 && nearMotorway(roads, p, 2.5, true); r += 4) {
    for (let k = 0; k < 16; k++) {
      const q = { x: p0.x + DIRS[k].x * r, y: p0.y + DIRS[k].y * r };
      if (!nearMotorway(roads, q, 2.5, true) && !water.isWater(q.x, q.y)) { p = q; break; }
    }
  }
  if (nearMotorway(roads, p, 2)) return -1;
  const c = chooseNode(roads, comp, p, water, plots, radii, p0, underpass);
  if (!c) return -1;
  const q = roads.nodes[c.id];
  const ids = roads.addPolyline([p, { x: q.x, y: q.y }], 'footpath', PATH_W, { snap: 1.2, passUnder: underpass ? UNDER_ANY_MOTORWAY : UNDER_MOTORWAY });
  if (!ids.length) return -1;
  plots.convert(c.crossed);
  const first = roads.edges[ids[0]];
  return dist(roads.nodes[first.a], p) <= dist(roads.nodes[first.b], p) ? first.a : first.b;
}

/** Search radii for the extra attempts after a first link has failed (the first attempt searches the full range). */
const RETRY_RADII = [150, 300, 600];

/** Largest sideways step of a station door when the station itself cannot be linked, metres (test limit 13). */
const STATION_DOOR_NUDGE = 12;

/** Bank points tried per landing before giving up. */
const LANDING_BANK_TRIES = 12;

/** Up to `max` dry points near a landing, nearest first, searching outwards from the water node. */
function bankPoints(water: Water, from: Pt, max: number): Pt[] {
  const out: Pt[] = [];
  for (let r = 6; r <= 400; r += 6) {
    for (let k = 0; k < 16; k++) {
      // 16 fixed unit directions without trig (rotating by 22.5 degrees via precomputed table)
      const d = DIRS[k];
      const q = { x: from.x + d.x * r, y: from.y + d.y * r };
      if (!water.isWater(q.x, q.y) && !water.isWater(q.x + d.x * 8, q.y + d.y * 8)) {
        out.push(q);
        if (out.length >= max) return out;
      }
    }
  }
  return out;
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

/** A bridge midpoint that is wet and within the river's own channel (not a tributary or the canal). */
export function isRiverCrossing(river: { centreline: Vec2[]; width: number[] }, m: Pt, isWater?: (x: number, y: number) => boolean): boolean {
  const cl = river.centreline;
  const s = chainageOf(cl, m);
  const c = pointAtChainage(cl, s).pt;
  const i = Math.min(river.width.length - 1, Math.round((s / polylineLength(cl)) * (river.width.length - 1)));
  return dist(m, c) <= river.width[i] / 2 + 15 && (!isWater || isWater(m.x, m.y));
}

/**
 * Add transfers. Footpath edges are added to `roads` (never joined to a motorway, never over
 * water except as footbridge pieces flagged bridge = true). Order: footbridges first (so walking
 * reaches both banks), then station entrances, then landings.
 */
export function buildTransfers(
  _seed: number, roads: RoadGraph, rail: { nodes: RailNode[] }, waterGraph: { nodes: WaterNode[]; edges: WaterEdge[] }, water: Water,
  centrePt: Vec2, plots: Plot[], streets: Street[], out?: { converted: number },
): Transfer[] {
  const scale = new Map<string, number>();
  for (const st of streets) scale.set(st.id, st.scale);
  const pi = new PlotIndex(roads.size, plots, (id) => scale.get(id) ?? 5);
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
        if (!e.bridge || e.cls === 'motorway' || roads.isRemoved(e.id)) continue;
        const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
        if (isRiverCrossing(river, m, water.isWater)) crossings.push(chainageOf(cl, m));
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
      const tryAt = (s: number): boolean => {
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
        const ca = chooseNode(roads, comp, ends[0], water, pi, FOOT_RADII);
        const cb = chooseNode(roads, comp, ends[1], water, pi, FOOT_RADII);
        if (!ca || !cb || nearMotorway(roads, ends[0], 2) || nearMotorway(roads, ends[1], 2)) return false;
        const a = ca.id, b = cb.id;
        const qa = roads.nodes[a], qb = roads.nodes[b];
        if (crossesProtected(roads, ends[0], ends[1])) return false;
        // the bridge piece is the wet run between the ends: it must count as a river crossing (its middle over the
        // river's own channel), not a long span over a dock basin or other water beside the river
        let w0 = -1, w1 = -1;
        const len = dist(ends[0], ends[1]), nS = Math.max(1, Math.ceil(len / 2));
        for (let i = 0; i <= nS; i++) {
          const q = { x: ends[0].x + ((ends[1].x - ends[0].x) * i) / nS, y: ends[0].y + ((ends[1].y - ends[0].y) * i) / nS };
          if (water.isWater(q.x, q.y)) { if (w0 < 0) w0 = i; w1 = i; }
        }
        const wm = (w0 + w1) / 2 / nS;
        if (w0 < 0 || !isRiverCrossing(river, { x: ends[0].x + (ends[1].x - ends[0].x) * wm, y: ends[0].y + (ends[1].y - ends[0].y) * wm }, water.isWater)) return false;
        const span = pi.crossed(ends[0], ends[1]);
        if (span.some(isProtected)) return false;
        const path = [{ x: qa.x, y: qa.y }, ends[0], ends[1], { x: qb.x, y: qb.y }];
        const n0 = roads.edges.length;
        const ids = roads.addPolyline(path, 'footpath', PATH_W, { snap: 1.2, passUnder: UNDER_MOTORWAY });
        if (!ids.length) return false;
        pi.convert([...ca.crossed, ...cb.crossed, ...span]);
        roads.markCrossings(wet, (e) => e.id >= n0 && e.cls === 'footpath');
        const first = roads.edges[ids[0]];
        added++;
        transfers.push({ id: `footbridge-${added}`, kind: 'footbridge', roadNode: first.a });
        crossings.push(s);
        crossings.sort((x, y) => x - y);
        return true;
      };
      let done = false;
      for (let k = 0; k < SHIFT_TRIES * 2 && !done; k++) {
        const s = mid + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * SHIFT_STEP;
        if (s >= sMin && s <= sMax) done = tryAt(s);
      }
      // No single bridge fits (a meander loop can leave one bank unreachable there): bridge the first
      // MAX_BRIDGE_GAP of the stretch, furthest point first, and let the next pass take the rest.
      for (let s = Math.min(hi - 100, lo + MAX_BRIDGE_GAP); !done && s >= lo + 100; s -= SHIFT_STEP) {
        if (s < sMin || s > sMax) done = tryAt(s);
      }
      if (!done) break;
    }
  }

  // ---- Station entrances.
  const comp = centre >= 0 ? centreOfComponent(roads, centre) : new Uint8Array(roads.nodes.length);
  for (const n of rail.nodes) {
    if (!n.station) continue;
    if (n.station.underground) {
      // no building yet (the entrances stage): the provisional node is the nearest street node within reach (on the walking network from the centre);
      // a station just outside the grid can lie past the last street, so the search widens there
      let near: number[] = [];
      for (const r of [UNDERGROUND_ENTRANCE_R, ...UNDERGROUND_WIDEN]) if (!near.length) near = streetNodesNear(roads, comp, n, r);
      if (near.length) transfers.push({ id: `station-${n.id}`, kind: 'station_entrance', roadNode: near[0], railNode: n.id });
      continue;
    }
    let door = linkToStreet(roads, comp, { x: n.x, y: n.y }, water, pi);
    // a road bridge can run right over the station: step the door aside (still within the plot) and retry
    for (let r = 6; door < 0 && r <= STATION_DOOR_NUDGE; r += 3) {
      for (let k = 0; door < 0 && k < 16; k++) {
        const q = { x: n.x + DIRS[k].x * r, y: n.y + DIRS[k].y * r };
        if (!water.isWater(q.x, q.y)) door = linkToStreet(roads, comp, q, water, pi, RETRY_RADII);
      }
    }
    // last resort: a station between a motorway and the river or the map edge is reached by an underpass
    if (door < 0) door = linkToStreet(roads, comp, { x: n.x, y: n.y }, water, pi, SEARCH_RADII, true);
    if (door >= 0) transfers.push({ id: `station-${n.id}`, kind: 'station_entrance', roadNode: door, railNode: n.id });
  }

  // ---- Landings.
  for (const w of waterGraph.nodes) {
    if (w.kind !== 'landing') continue;
    // the nearest bank point can sit under a motorway bridge or among protected plots: try a few more
    // cheap attempts first; the nearest bank point alone gets the full-range search as a last resort
    const banks = bankPoints(water, { x: w.x, y: w.y }, LANDING_BANK_TRIES);
    let head = -1;
    for (let bi = 0; bi < banks.length && head < 0; bi++) head = linkToStreet(roads, comp, banks[bi], water, pi, RETRY_RADII);
    if (head < 0 && banks.length) head = linkToStreet(roads, comp, banks[0], water, pi);
    if (head >= 0) transfers.push({ id: `landing-${w.id}`, kind: 'landing', roadNode: head, waterNode: w.id });
  }
  if (out) out.converted = pi.converted;
  return transfers;
}
