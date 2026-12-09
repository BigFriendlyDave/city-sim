import { datan2, dcos, dsin } from '../../core/dmath';
import { dist, pointAtChainage, projectToPolyline, segIntersect } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import type { Rng } from '../../core/rng';
import { cumulative, pointAt, slice } from '../roadgraph';
import type { RoadGraph } from '../roadgraph';
import { routeRail, START_DRY } from './cost';
import type { CostCtx } from './cost';
import type { Network } from './network';
import { JUNCTION_GAP, JUNCTION_MIN, MAIN_RADIUS, RAIL_CLEAR, THROAT_LEN, THROAT_RADIUS, TURNOUT_LEN } from './network';
import { wetRuns } from './stations';

const PI = 3.141592653589793;

// ---- low-level lines (full size; lengths scale by k = min(1, size / 15000)) ----
/** Low-level lines (x k, rounded; at least 1 at size >= LOWLEVEL_FULL_FROM, possibly 0 below). */
export const LOWLEVEL: [number, number] = [1, 2];
const LOWLEVEL_FULL_FROM = 6000;
/**
 * Minimum curve radius of a low-level line in tunnel, within TUNNEL_EASE (m, x k) of a portal, on its turnouts
 * (TURNOUT_LEN x k from its junctions) and within THROAT_LEN x k of a terminus (m). Its other surface track is
 * mainline: MAIN_RADIUS.
 */
export const TUNNEL_RADIUS = THROAT_RADIUS;
export const TUNNEL_EASE = 600;
/** Where the surface track is re-routed at MAIN_RADIUS from: these fractions of TUNNEL_EASE past the portal. */
const EASE_TRY = [1, 0.5, 0];
/** Routed radii are checked by the circle through points RADIUS_PROBE (m) apart, with this slack. */
const RADIUS_PROBE = 50;
const RADIUS_SLACK = 0.95;
/** No tunnel crosses under track, or another tunnel, within this distance (m) inside a portal. */
export const PORTAL_CROSS_CLEAR = 150;
/**
 * Last resort below full size (k < 1), as for Task 7's small-size connector: where no line is laid under the rules
 * above but one is wanted (size >= LOWLEVEL_FULL_FROM), the lines are tried again with a surface approach kept at
 * TUNNEL_RADIUS throughout (stage 1), then also with this portal crossing clearance (m) (stage 2). Such a line is
 * marked lastResort. Full size keeps the strict rules.
 */
export const PORTAL_CROSS_RELAXED = 60;
/** Portals stand this far outside the grid (m, x k). */
export const PORTAL_DIST: [number, number] = [400, 1500];
/** The tunnel zone's reach outside the grid, tried in turn (m, x k): each lies inside PORTAL_DIST. */
const PORTAL_TRY = [600, 900, 1200];
/** The portal may move this far on along the smoothed path from where it leaves the tunnel zone (m). */
const PORTAL_SLIDE = 150;
/** A portal keeps this far from water (m) and from a road centreline (m). */
const PORTAL_DRY = 30;
export const PORTAL_ROAD_CLEAR = 30;
/** Surface track between a portal and its junction: at least this long (m), beyond the turnout. */
const SURFACE_MIN = 150;
/** A junction lies at most this far beyond the tunnel zone (m; not scaled: small cities have few trunks to join). */
const JUNCTION_REACH = 2500;
/** Junction candidates every JUNCTION_STEP metres (x k) along a piece; at most HALF_TRIES routed per half of the first line, */
const JUNCTION_STEP = 200;
const HALF_TRIES = 8;
/** ...and LATER_TRIES for a second line (one line is enough). */
const LATER_TRIES = 2;
/** ...and RELAXED_TRIES per half of a last-resort line (see PORTAL_CROSS_RELAXED). */
const RELAXED_TRIES = 24;
/** Reachability flood cell (m). */
const FLOOD_CELL = 20;
/** After a try, other junctions on that piece and side within this distance (m, x k) are not tried. */
const TRY_APART = 600;
/** Search cap for one half of a line. */
const HALF_EXPAND = 15_000;
/** The line passes under the grid this far inside its edge by its terminus (m, x k, at least STATION_INSET_MIN). */
const STATION_INSET = 100;
const STATION_INSET_MIN = 40;
/** Underground stations: this far apart (m, x k, at least UG_SPACING_MIN), within UG_REACH of the grid. */
const UG_SPACING = 650;
const UG_SPACING_MIN = 400;
export const UG_REACH = 400;
/** 2-4 underground stations per line; each at least UG_PORTAL_CLEAR (m) inside its tunnel. */
export const UG_STATIONS: [number, number] = [2, 4];
const UG_PORTAL_CLEAR = 100;
/** A turnout's far end needs this much straight open ground behind it (m). */
const APPROACH = 150;
/** A junction may lie behind V's square by up to this fraction of its distance (the line bends round to it). */
const AHEAD_SLACK = 0.3;
/** Score of a junction across the river from the portals (the surface line then bridges the river), in metres. */
const ACROSS_W = 3000;
/** Score of each step out in tunnel reach (PORTAL_TRY), in metres. */
const REACH_W = 300;
/** Turning cost of a junction candidate, per radian, in metres. */
const TURN_W = 400;

/** A planned low-level line: one polyline junction to junction, portals and stations by chainage. */
export interface LowLevelPlan {
  pts: Vec2[];
  /** Chainages of the two portals (tunnel between them). */
  portals: [number, number];
  /** Chainages of the underground stations, ascending. */
  stations: number[];
  /** The junctions at its two ends, in line order. */
  ends: [LineEnd, LineEnd];
  /** Laid under the k < 1 last resort (PORTAL_CROSS_RELAXED). */
  lastResort: boolean;
}

/** One half of a line: from the via point under the grid, out through a portal to a junction. */
interface Half { pts: Vec2[]; portal: number; end: LineEnd }

/** A low-level line's end: a junction at chainage s of a piece (trunk or branch) of the network. */
export interface LineEnd { piece: number; s: number }

/**
 * Low-level lines: each dives under the centre grid (passing within 200 m of a terminus, where it has an
 * underground station) and comes up through a portal on the north bank either side of the centre, then joins
 * a trunk or branch (a different one each side) on a turnout facing out of town, so trains run through. Each
 * half is routed from the station by the terminus outwards: junction candidates whose approach the surface can
 * reach from a valid portal (a flood fill) are tried best first. Junctions are added to `net.junctions` and
 * surface track is stamped into the rail mask. Lines that cannot be laid are left out.
 */
export function planLowLevel(ctx: CostCtx, rng: Rng, net: Network, roads: RoadGraph): LowLevelPlan[] {
  const { size, k, water, grid, railMask } = ctx;
  const isWater = water.isWater;
  const roll = rng.int(LOWLEVEL[0], LOWLEVEL[1]);
  const want = size >= LOWLEVEL_FULL_FROM ? Math.max(1, Math.round(roll * k)) : Math.round(roll * k);
  if (want === 0) return [];
  const gridDist = (p: Vec2): number => {
    const q = grid.local(p);
    const dx = Math.max(0, Math.abs(q.x) - grid.hu), dy = Math.max(0, Math.abs(q.y) - grid.hv);
    return Math.sqrt(dx * dx + dy * dy);
  };
  const inMap = (p: Vec2): boolean => p.x >= 0 && p.y >= 0 && p.x <= size && p.y <= size;
  const roadNear = (p: Vec2): boolean => {
    const r = PORTAL_ROAD_CLEAR;
    for (const id of roads.edgesIn({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
      if (projectToPolyline(roads.edges[id].pts, p).dist < r) return true;
    }
    return false;
  };
  const portalOk = (p: Vec2): boolean => {
    if (p.x < PORTAL_DRY || p.y < PORTAL_DRY || p.x > size - PORTAL_DRY || p.y > size - PORTAL_DRY) return false;
    if (water.side(p) !== 1 || railMask.at(p.x, p.y)) return false;
    for (let i = 0; i < 9; i++) {
      const r = i === 8 ? 0 : PORTAL_DRY;
      if (isWater(p.x + r * dcos((i * PI) / 4), p.y + r * dsin((i * PI) / 4))) return false;
    }
    return !roadNear(p);
  };
  const pieceAt = net.pieces.map((pc) => {
    const cum = cumulative(pc.pts);
    return { cum, L: cum[cum.length - 1], runs: wetRuns(pc.pts, cum, isWater) };
  });
  /**
   * A junction whose turnout faces back towards the terminus may stand at chainage s of piece pi: no bridge from
   * START_DRY ahead of it to TURNOUT_LEN behind it, no other junction within JUNCTION_GAP.
   */
  const junctionFree = (pi: number, s: number): boolean =>
    !pieceAt[pi].runs.some(([a, c]) => s >= a - START_DRY && s <= c + TURNOUT_LEN * k) &&
    !net.junctions[pi].some((sj) => Math.abs(sj - s) < JUNCTION_GAP * k);
  /** Polylines of all track laid so far, with their boxes, for crossing tests. */
  const laid = net.pieces.map((pc) => pc.pts).concat(net.connector ? [net.connector.pts] : []).map((pts) => ({ pts, box: boxOf(pts) }));
  /** The polyline crosses laid track away from its own two ends. */
  const crossesRail = (pts: Vec2[]): boolean => {
    const ends = [pts[0], pts[pts.length - 1]];
    const bx = boxOf(pts);
    for (const t of laid) {
      if (t.box.minX > bx.maxX || bx.minX > t.box.maxX || t.box.minY > bx.maxY || bx.minY > t.box.maxY) continue;
      const hit = firstCrossing(pts, t.pts);
      if (hit && !ends.some((e) => dist(e, hit) < 1)) return true;
    }
    return false;
  };
  const spacing = Math.max(UG_SPACING_MIN, UG_SPACING * k);

  /** Chainage where pts first leaves the tunnel zone of reach D, or -1. */
  const exitAt = (pts: Vec2[], cum: number[], D: number): number => {
    const L = cum[cum.length - 1];
    for (let s = 0; s <= L; s += 2) if (gridDist(pointAt(pts, cum, s)) >= D) return s;
    return -1;
  };

  /** The straight approach to a turnout's far end A (arriving on heading h) is open ground, dry next to A; A dry all round. */
  const approachClear = (A: Vec2, h: number): boolean => {
    for (let i = 0; i < 8; i++) if (isWater(A.x + START_DRY * dcos((i * PI) / 4), A.y + START_DRY * dsin((i * PI) / 4))) return false;
    for (let d = 0; d <= APPROACH; d += 10) {
      const q = { x: A.x - dcos(h) * d, y: A.y - dsin(h) * d };
      if (!inMap(q) || (d <= START_DRY + 10 && isWater(q.x, q.y)) || railMask.at(q.x, q.y) || grid.near(q.x, q.y)) return false;
    }
    return true;
  };

  /**
   * Surface ground the line can reach after coming up at a portal of tunnel reach D: a flood over FLOOD_CELL
   * cells outside the zone, free of track and within reach of the junctions, from every cell where a portal may
   * stand. Water does not stop it (bridged). Cached per D until track is added.
   */
  const floods = new Map<number, Uint8Array>();
  const fn = Math.ceil(size / FLOOD_CELL);
  const dMax = PORTAL_TRY[PORTAL_TRY.length - 1] * k + JUNCTION_REACH;
  const flood = (D: number): Uint8Array => {
    const hit = floods.get(D);
    if (hit) return hit;
    const seen = new Uint8Array(fn * fn);
    const cellPt = (c: number): Vec2 => ({ x: ((c % fn) + 0.5) * FLOOD_CELL, y: (Math.floor(c / fn) + 0.5) * FLOOD_CELL });
    const open = (c: number): boolean => {
      const p = cellPt(c);
      const gd = gridDist(p);
      return gd >= D && gd <= dMax + APPROACH && !railMask.at(p.x, p.y);
    };
    const queue: number[] = [];
    // sources: the cells just outside the zone where a portal may stand
    const R = Math.ceil((Math.max(grid.hu, grid.hv) * 1.5 + D + FLOOD_CELL) / FLOOD_CELL);
    const ci = Math.floor(grid.c.x / FLOOD_CELL), cj = Math.floor(grid.c.y / FLOOD_CELL);
    for (let j = Math.max(0, cj - R); j <= Math.min(fn - 1, cj + R); j++) {
      for (let i = Math.max(0, ci - R); i <= Math.min(fn - 1, ci + R); i++) {
        const c = j * fn + i, p = cellPt(c), gd = gridDist(p);
        if (gd >= D && gd < D + FLOOD_CELL && open(c) && portalOk(p)) { seen[c] = 1; queue.push(c); }
      }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const c = queue[qi], i = c % fn;
      for (const d of [i > 0 ? c - 1 : -1, i < fn - 1 ? c + 1 : -1, c - fn, c + fn]) {
        if (d < 0 || d >= fn * fn || seen[d]) continue;
        seen[d] = 1;
        if (open(d)) queue.push(d); else seen[d] = 2;
      }
    }
    floods.set(D, seen);
    return seen;
  };
  const reached = (D: number, p: Vec2): boolean => {
    const i = Math.floor(p.x / FLOOD_CELL), j = Math.floor(p.y / FLOOD_CELL);
    return i >= 0 && j >= 0 && i < fn && j < fn && flood(D)[j * fn + i] === 1;
  };

  /** Last-resort stage (see PORTAL_CROSS_RELAXED): 0 strict, 1 surface at TUNNEL_RADIUS, 2 also the relaxed clearance. */
  let relax = 0;
  const crossClear = (): number => (relax >= 2 ? PORTAL_CROSS_RELAXED : PORTAL_CROSS_CLEAR);
  /**
   * The surface track of a half (pts from V, portal at chainage `portal`, junction at the end) curves at
   * MAIN_RADIUS or wider beyond TUNNEL_EASE x k of the portal, outside its turnout and a terminus throat.
   */
  const surfaceRadiusOk = (pts: Vec2[], cum: number[], portal: number): boolean => {
    if (relax >= 1) return true;
    const L = cum[cum.length - 1];
    for (let s = portal + TUNNEL_EASE * k + RADIUS_PROBE; s <= L - TURNOUT_LEN * k - RADIUS_PROBE; s += RADIUS_PROBE / 5) {
      const b = pointAt(pts, cum, s);
      if (net.termini.some((t) => dist(t, b) <= THROAT_LEN * k)) continue;
      if (circumradius(pointAt(pts, cum, s - RADIUS_PROBE), b, pointAt(pts, cum, s + RADIUS_PROBE)) < MAIN_RADIUS * RADIUS_SLACK) return false;
    }
    return true;
  };
  /** Tunnels of lines laid so far, and their stretches within PORTAL_CROSS_CLEAR of a portal. */
  const tunnels: Vec2[][] = [];
  const portalStretches: Vec2[][] = [];
  const crossesAny = (pts: Vec2[], others: Vec2[][]): boolean => others.some((o) => firstCrossing(pts, o) !== null);

  /** The half, if its surface track (from the portal) stays out of the zone and crosses no track, and no tunnel crossing lies near a portal. */
  const finish = (end: LineEnd, D: number, pts: Vec2[], cum: number[], portal: number): Half | null => {
    const L = cum[cum.length - 1];
    for (let s = portal + 10; s <= L; s += 10) if (gridDist(pointAt(pts, cum, s)) < D - 10) return null;
    const surf = pts.slice(pts.findIndex((_, i) => cum[i] >= portal));
    if (crossesRail(surf) || selfCrosses(surf)) return null;
    // no tunnel crossing near a portal (shallow there): this one's by its portal under any track (its own
    // surface track included) or earlier tunnel, nor this tunnel under an earlier line's portal stretch
    const tunnel = slice(pts, cum, 0, portal, pts[0], pointAt(pts, cum, portal));
    const s0 = Math.max(0, portal - crossClear());
    const stretch = slice(pts, cum, s0, portal, pointAt(pts, cum, s0), pointAt(pts, cum, portal));
    const ownSurf = surf.filter((p) => dist(p, stretch[stretch.length - 1]) > 1);
    if (crossesRail(stretch) || crossesAny(stretch, tunnels) || crossesAny(tunnel, portalStretches)) return null;
    if (firstCrossing(stretch.slice(0, -1), ownSurf) !== null) return null;
    return { pts, portal, end };
  };

  /**
   * The half leaving V on heading h0 (into tunnel) to a junction, not on the piece of `not`, that `accept` takes
   * (the second half must not cross the first); null if none routes.
   */
  const routeHalf = (V: Vec2, h0: number, not: LineEnd | null, maxTries: number, accept: (h: Half) => boolean = () => true): Half | null => {
    interface Cand { pi: number; s: number; sg: number; P: Vec2; h: number; arc: Vec2[]; D: number; score: number }
    const cands: Cand[] = [];
    net.pieces.forEach((pc, pi) => {
      if (not && not.piece === pi) return;
      const { L } = pieceAt[pi];
      // a branch's own start is a junction; a trunk's is its terminus
      const s0 = pc.parent < 0 ? (JUNCTION_MIN * k) / 2 : JUNCTION_GAP * k;
      for (let s = s0; s < L - THROAT_LEN * k; s += JUNCTION_STEP * k) {
        const { pt: P, dir } = pointAtChainage(pc.pts, s);
        const gd = gridDist(P);
        if (gd < PORTAL_TRY[0] * k + SURFACE_MIN || gd > dMax || !junctionFree(pi, s)) continue;
        // ahead of V on its heading, or not far off square to it
        if ((P.x - V.x) * dcos(h0) + (P.y - V.y) * dsin(h0) <= -AHEAD_SLACK * dist(P, V)) continue;
        const h = datan2(dir.y, dir.x);
        for (const sg of [1, -1]) {
          // the turnout leaves the piece facing the centre; the line arrives along it the other way
          const arc = net.turnout(P, h + PI, sg);
          if (!arc) continue;
          const A = arc[arc.length - 1];
          const endH = h + sg * (PI / 4);
          if (!approachClear(A, endH)) continue;
          const B = { x: A.x - dcos(endH) * APPROACH, y: A.y - dsin(endH) * APPROACH };
          const reach = PORTAL_TRY.filter((r) => gridDist(A) >= r * k + SURFACE_MIN / 2 && reached(r * k, B));
          if (!reach.length || crossesRail(arc)) continue;
          const bear = datan2(A.y - V.y, A.x - V.x);
          const turn = Math.abs(radDiff(bear, h0)) + Math.abs(radDiff(endH, bear));
          const across = water.side(P) === 1 ? 0 : ACROSS_W;
          // each tunnel reach is a candidate; a longer tunnel costs a little more
          reach.forEach((r, i) => cands.push({ pi, s, sg, P, h, arc, D: r * k, score: dist(V, A) + TURN_W * turn + across + REACH_W * i }));
        }
      }
    });
    cands.sort((p, q) => p.score - q.score || p.pi - q.pi || p.s - q.s || p.sg - q.sg || p.D - q.D);
    const tried: Cand[] = [];
    for (const c of cands) {
      // one try per stretch of each piece and side (neighbours fail alike)
      if (tried.length >= maxTries) break;
      if (tried.some((t) => t.pi === c.pi && t.sg === c.sg && t.D === c.D && Math.abs(t.s - c.s) < TRY_APART * k)) continue;
      tried.push(c);
      const { arc, D } = c;
      const A = arc[arc.length - 1];
      const inside = (p: Vec2): boolean => gridDist(p) < D && inMap(p);
      // at the tunnel radius first; if the surface stretch then can't be made mainline, the whole half at MAIN_RADIUS
      let tight = false;
      for (const radius of [TUNNEL_RADIUS, MAIN_RADIUS]) {
        if (radius === MAIN_RADIUS && !tight) break;
        const mid = routeRail(ctx, V, A, {
          radius, startHeading: h0, endHeading: c.h + c.sg * (PI / 4), gridFree: 0, railFree: 0, dryGoal: true,
          maxExpand: HALF_EXPAND, tunnel: { inside, portalOk },
        });
        if (!mid) continue;
        const pts = mid.concat(arc.slice(0, -1).reverse());
        const cum = cumulative(pts);
        const exit = exitAt(pts, cum, D);
        if (exit < 0) continue;
        const L = cum[cum.length - 1];
        // the smoothed path leaves the zone a little off the routed chords: the portal is the first acceptable
        // point from there (the tunnel runs on under it)
        let portal = -1;
        for (let s = exit; s <= Math.min(L, exit + PORTAL_SLIDE) && portal < 0; s += 5) {
          const q = pointAt(pts, cum, s);
          if (gridDist(q) <= PORTAL_DIST[1] * k && portalOk(q)) portal = s;
        }
        if (portal < 0) continue;
        // the smoothed path: portal acceptable, never back into the zone, enough surface track
        if (L - portal < SURFACE_MIN + (THROAT_RADIUS * PI) / 4) continue;
        // beyond the portal's easement the surface track is mainline: where it curves tighter, route it again at
        // MAIN_RADIUS from the end of the easement, or from nearer the portal
        if (surfaceRadiusOk(pts, cum, portal)) {
          const half = finish({ piece: c.pi, s: c.s }, D, pts, cum, portal);
          if (half && accept(half)) return half;
          continue;
        }
        tight = true;
        for (const f of EASE_TRY) {
          const sQ = portal + f * TUNNEL_EASE * k;
          if (sQ >= L - TURNOUT_LEN * k) continue;
          const { pt: Q, dir } = pointAtChainage(pts, sQ);
          const rest = routeRail(ctx, Q, A, {
            radius: MAIN_RADIUS, startHeading: datan2(dir.y, dir.x), endHeading: c.h + c.sg * (PI / 4), gridFree: 0, railFree: 0,
            dryGoal: true, maxExpand: HALF_EXPAND,
          });
          if (!rest) continue;
          const pts2 = pts.filter((_, i) => cum[i] < sQ).concat(rest, arc.slice(0, -1).reverse());
          const cum2 = cumulative(pts2);
          if (!surfaceRadiusOk(pts2, cum2, portal)) continue;
          const half = finish({ piece: c.pi, s: c.s }, D, pts2, cum2, portal);
          if (half && accept(half)) return half;
        }
      }
    }
    return null;
  };

  const plans: LowLevelPlan[] = [];
  const termini = net.termini;
  const stages = k < 1 && size >= LOWLEVEL_FULL_FROM ? [0, 1, 2] : [0];
  for (const stage of stages) {
    if (plans.length) break;
    relax = stage;
    for (const term of [0, 1]) {
      if (plans.length >= want) break;
      // the via point: inside the grid by the terminus
      const T = grid.local(termini[term]);
      const inset = Math.max(STATION_INSET_MIN, STATION_INSET * k);
      const lv = { x: Math.max(-grid.hu + inset, Math.min(grid.hu - inset, T.x)), y: Math.max(-grid.hv + inset, Math.min(grid.hv - inset, T.y)) };
      const V = { x: grid.c.x + grid.u.x * lv.x + grid.v.x * lv.y, y: grid.c.y + grid.u.y * lv.x + grid.v.y * lv.y };
      if (isWater(V.x, V.y) || water.side(V) !== 1) continue;
      const hu = datan2(grid.u.y, grid.u.x);
      const maxTries = plans.length ? LATER_TRIES : relax > 0 ? RELAXED_TRIES : HALF_TRIES;
      const east = routeHalf(V, hu, null, maxTries);
      if (!east) continue;
      const west = routeHalf(V, hu + PI, east.end, maxTries, (h) => !crosses(east.pts, h.pts));
      if (!west) continue;
      // one polyline, west junction to east junction
      const wPts = west.pts.slice().reverse();
      const sV = cumulative(west.pts)[west.pts.length - 1];
      const pts = wPts.concat(east.pts.slice(1));
      const portals: [number, number] = [sV - west.portal, sV + east.portal];
      const cum = cumulative(pts);
      const okStation = (s: number): boolean => {
        const q = pointAt(pts, cum, s);
        return s > portals[0] + UG_PORTAL_CLEAR && s < portals[1] - UG_PORTAL_CLEAR && gridDist(q) <= UG_REACH &&
          !isWater(q.x, q.y) && water.side(q) === 1;
      };
      const stations = [sV];
      for (let j = 1; stations.length < UG_STATIONS[1]; j++) {
        const before = stations.length;
        for (const s of [sV + j * spacing, sV - j * spacing]) if (stations.length < UG_STATIONS[1] && okStation(s)) stations.push(s);
        if (stations.length === before) break;
      }
      // last resort: a second station anywhere further along the tunnel than the spacing
      for (let d = spacing; relax > 0 && stations.length < UG_STATIONS[0] && d < portals[1] - portals[0]; d += 10) {
        for (const s of [sV + d, sV - d]) if (stations.length < UG_STATIONS[0] && okStation(s)) stations.push(s);
      }
      if (stations.length < UG_STATIONS[0]) continue;
      stations.sort((a, b) => a - b);
      floods.clear();
      for (const h of [west, east]) {
        net.junctions[h.end.piece].push(h.end.s);
        const hc = cumulative(h.pts);
        const surf = h.pts.slice(h.pts.findIndex((_, i) => hc[i] >= h.portal));
        railMask.stamp(surf, RAIL_CLEAR);
        laid.push({ pts: surf, box: boxOf(surf) });
        // later track keeps off the tunnel by its portal too
        const tun = h.pts.filter((_, i) => hc[i] <= h.portal);
        const stretch = h.pts.filter((_, i) => hc[i] <= h.portal && hc[i] >= h.portal - crossClear());
        railMask.stamp(stretch, RAIL_CLEAR);
        tunnels.push(tun);
        portalStretches.push(stretch);
      }
      plans.push({ pts, portals, stations, ends: [west.end, east.end], lastResort: relax > 0 });
    }
  }
  return plans;
}

/** Signed smallest difference a - b in radians, in (-PI, PI]. */
function radDiff(a: number, b: number): number {
  let d = (a - b) % (2 * PI);
  if (d > PI) d -= 2 * PI;
  else if (d <= -PI) d += 2 * PI;
  return d;
}

/** The polyline crosses itself (away from neighbouring segments). */
function selfCrosses(pts: Vec2[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i - 1], q = pts[i];
    for (let j = i + 2; j < pts.length; j++) {
      const r = pts[j - 1], t = pts[j];
      if (Math.max(p.x, q.x) < Math.min(r.x, t.x) || Math.max(r.x, t.x) < Math.min(p.x, q.x) ||
        Math.max(p.y, q.y) < Math.min(r.y, t.y) || Math.max(r.y, t.y) < Math.min(p.y, q.y)) continue;
      if (segIntersect(p, q, r, t)) return true;
    }
  }
  return false;
}

/** Radius of the circle through three points (Infinity when collinear). */
function circumradius(a: Vec2, b: Vec2, c: Vec2): number {
  const cr = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
  return cr < 1e-9 ? Infinity : (dist(a, b) * dist(b, c) * dist(a, c)) / (2 * cr);
}

/** Bounding box of a polyline. */
function boxOf(pts: Vec2[]): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p.x); minY = Math.min(minY, p.y); maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
  }
  return { minX, minY, maxX, maxY };
}

/** The first point where polylines a and b cross (in a's order), or null. */
function firstCrossing(a: Vec2[], b: Vec2[]): Vec2 | null {
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1], q = a[i];
    for (let j = 1; j < b.length; j++) {
      const r = b[j - 1], t = b[j];
      if (Math.max(p.x, q.x) < Math.min(r.x, t.x) || Math.max(r.x, t.x) < Math.min(p.x, q.x) ||
        Math.max(p.y, q.y) < Math.min(r.y, t.y) || Math.max(r.y, t.y) < Math.min(p.y, q.y)) continue;
      const hit = segIntersect(p, q, r, t);
      if (hit) return hit.pt;
    }
  }
  return null;
}

/** The two halves (both starting at the same via point) cross away from it. */
const crosses = (a: Vec2[], b: Vec2[]): boolean => firstCrossing(a.slice(1), b.slice(1)) !== null;
