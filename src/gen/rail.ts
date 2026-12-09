import { makeRng, deriveSeed } from '../core/rng';
import { datan2, dcos, dsin } from '../core/dmath';
import { dist, norm, pointAtChainage, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { dryBoundaryPoint, rayExitSquare } from './mainroads';
import { SpatialGrid } from '../core/spatial';
import { cumulative, pointAt, slice } from './roadgraph';
import type { RoadGraph } from './roadgraph';
import { heightAt } from './terrain';
import { routeCurved } from './router';
import type { Water } from './water';
import type { RailEdge, RailLine, RailNode, Terrain } from '../model/types';

const PI = 3.141592653589793;
const DEG = PI / 180;

// ---- network shape (full size; counts scale by k = min(1, size / 15000)) ----
/** Trunks from the termini to the map edge (x k, at least 2). */
export const TRUNKS: [number, number] = [4, 6];
/** Branches leaving a trunk at a junction (x k). */
export const BRANCHES: [number, number] = [2, 4];
/** Line ends at the map edge, trunks plus branches (x k, at least 2). */
export const LINE_ENDS: [number, number] = [6, 9];
/** Trunk outward bearings (from the centre to the line end) differ by at least this (degrees). */
export const MIN_TRUNK_GAP = 30;
/** Jitter of a trunk's nominal bearing (degrees). */
const TRUNK_JITTER = 10;
/** Lines leave a terminus within FAN degrees of its outward normal, at least FAN_SEP apart. */
const FAN = 65;
const FAN_SEP = 20;
/** A trunk that cannot be routed is retried with its bearing nudged by these (degrees). */
const NUDGES = [0, 15, -15];
/** At most this many routing attempts per trunk. */
const TRUNK_TRIES = 5;
/** Mainline minimum curve radius (m). */
export const MAIN_RADIUS = 400;
/** Minimum radius near a terminus and on a branch turnout (m). */
export const THROAT_RADIUS = 200;
/** The throat radius is allowed within this distance of a terminus (m, x k). */
export const THROAT_LEN = 1500;
/** ...and within this distance either side of a junction (m, x k). */
export const TURNOUT_LEN = 600;
/** A branch turnout: an arc of THROAT_RADIUS turning this far off the trunk, then mainline. */
const TURNOUT_ANGLE = 45 * DEG;
/** Junctions sit at least this far along the trunk from its terminus (m, x k). */
export const JUNCTION_MIN = 2000;
/** Junction candidates are tried every JUNCTION_STEP metres (x k), at most JUNCTION_TRIES per parent trunk. */
const JUNCTION_STEP = 400;
const JUNCTION_TRIES = 4;
/** The bearing from a junction to its branch's end must be this far off the trunk's heading (degrees). */
const BRANCH_ANGLE: [number, number] = [20, 110];
/** Junctions on one trunk keep this far apart (m, x k). */
const JUNCTION_GAP = 800;

// ---- stations ----
/** Station spacing along a line outside the grid (m, x k, never below STATION_FLOOR). */
export const STATION_SPACING: [number, number] = [1000, 1500];
const STATION_FLOOR = 600;
/** Preferred spacing: the line track length over this many stations (x k^0, a full-size target), kept within STATION_SPACING. */
const STATION_TARGET = 62;
/** Stations keep this far from a junction (m). */
export const JUNCTION_CLEAR = 200;
/** Stations keep this far from a motorway (m). */
const STATION_MOTORWAY_CLEAR = 150;
/** Stations keep this far from a bridge (m). */
const STATION_CLEAR = 15;
/** Candidate station positions every STATION_GRAIN metres. */
const STATION_GRAIN = 10;

// ---- routing cost ----
/** Cost per metre of track is 1 + GRADE_W x gradient (rise over run). */
const GRADE_W = 30;
/** Extra cost per metre over water: long, oblique crossings cost more than short square ones. */
const WET_W = 5;
/** Extra cost of a routing segment that is part wet, part dry: each bank once, so one crossing beats running along a bank. */
const BANK_W = 150;
/** Extra cost per metre within ROAD_NEAR of a main road or motorway (existing land use). */
const ROAD_W = 1.5;
const ROAD_NEAR = 25;
/** Track keeps this far outside the grid outline (m), except within START_FREE of a terminus. */
const GRID_CLEAR = 50;
const START_FREE = 100;
/** Earlier track is not avoided within RAIL_FREE of a route's start (lines fan out of a shared terminus). */
const RAIL_FREE = 200;
/** The link between the termini sweeps round the grid: cost per metre within LINK_SWEEP x k of it grows by LINK_SWEEP_W. */
const LINK_SWEEP = 200;
const LINK_SWEEP_W = 1;
/** ...and stays on its own side of the termini, at most this far behind them (m, x k). */
const LINK_BACK = 100;
/** Search cap for the link (it is short; an impossible link should fail fast). */
const LINK_MAX_EXPAND = 60_000;
/** The link's heuristic weight on the distance round the grid (its cost per metre is higher near the grid). */
const LINK_HEURISTIC_W = 2;
/** No water within this distance of a route's start (m): termini and junctions stand dry. */
const START_DRY = 30;
/** A new route keeps this far from earlier track (m), except at its own start. */
const RAIL_CLEAR = 35;
/** Trunk 1 is pulled into the valley: cost per metre grows by (river distance - VALLEY_BAND x k) / VALLEY_SCALE. */
const VALLEY_BAND = 400;
const VALLEY_SCALE = 300;
/** Trunk 1 ends this far (x k) north of the river's mouth. */
const VALLEY_END_OFFSET = 700;
/** Weighted A*: the straight-line heuristic is scaled by this (faster, slightly sub-optimal). */
const HEURISTIC_W = 1.6;
/** Routing cost samples a segment every SAMPLE metres; masks are rasters of MASK_CELL metres. */
const SAMPLE = 15;
const MASK_CELL = 10;

// ---- formation, termini, bridges ----
/** Formation half-width (m), and the wider throats at termini and stations. */
const CORRIDOR_R = 12;
const TERMINUS_R = 24;
const STATION_R = 18;
/** Wet-terminus fallback: step along the ring (m) and dry margin either side of the station (m). */
const TERM_STEP = 10;
const TERM_DRY = 30;
/** Terminus spots are tried along this middle part of its grid side, every TERM_SPAN_STEP of it. */
const TERM_SPAN: [number, number] = [0.2, 0.8];
const TERM_SPAN_STEP = 0.025;
/** Room outwards to water counts up to TERM_ROOM x k metres; each side-length of offset from the middle costs TERM_MID_W metres of room. */
const TERM_ROOM = 300;
const TERM_MID_W = 0.5;
/** Road bridge over rail: abutment each side beyond the formation, and the overall cap (m). */
const ABUTMENT = 10;
const BRIDGE_MAX = 80;
const CELL = 5;
/** Raster cells are tested by centre, so inflate by the half cell diagonal. */
const CELL_SLACK = 3.6;
/** Termini sit this far outside the grid outline (m). */
const RING_OFFSET = 30;
const RING_CUT = 80;
const WET_STEP = 2;
/** Wet probes also look this far either side of the line (m). */
const WET_SIDE = 1.5;
/** Bridge abutments: wet runs grow by this many samples each side; dry gaps shorter than MERGE_GAP join. */
const WET_GROW = 6;
const MERGE_GAP = 40;
const MIN_PIECE = 2;

type IsWater = (x: number, y: number) => boolean;

/** Wet runs along a polyline as chainage intervals, grown for abutments and with short dry gaps merged. */
function wetRuns(pts: Vec2[], cum: number[], isWater: IsWater): [number, number][] {
  const L = cum[cum.length - 1];
  const n = Math.max(1, Math.ceil(L / WET_STEP));
  const wet: boolean[] = [];
  let seg = 1;
  for (let i = 0; i <= n; i++) {
    const s = (L * i) / n;
    while (seg < pts.length - 1 && cum[seg] < s) seg++;
    const l = cum[seg] - cum[seg - 1], f = l > 0 ? Math.min(1, Math.max(0, (s - cum[seg - 1]) / l)) : 0;
    const a = pts[seg - 1], b = pts[seg];
    const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
    // also either side, so a line clipping the corner of a water cell between samples is not missed
    const nx = l > 0 ? (-(b.y - a.y) / l) * WET_SIDE : 0, ny = l > 0 ? ((b.x - a.x) / l) * WET_SIDE : 0;
    wet.push(isWater(x, y) || isWater(x + nx, y + ny) || isWater(x - nx, y - ny));
  }
  const grown = wet.map((_, i) => {
    for (let k = Math.max(0, i - WET_GROW); k <= Math.min(n, i + WET_GROW); k++) if (wet[k]) return true;
    return false;
  });
  const runs: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    if (!grown[i]) continue;
    const s = (L * i) / n;
    const last = runs[runs.length - 1];
    if (last && s - last[1] <= (L / n) * 1.5 + MERGE_GAP) last[1] = s;
    else runs.push([s, s]);
  }
  return runs;
}

interface Spacing { min: number; max: number; ideal: number }

/**
 * Station chainages along a piece of line of length L whose last station before it is at `prev`
 * (<= 0; the piece starts at 0). Positions inside a `banned` interval are never used. A dynamic
 * programme over positions every STATION_GRAIN metres picks the stations whose gaps stay closest
 * to the ideal spacing, heavily penalising gaps outside min..max; the piece's far end is a station
 * unless it is banned.
 */
function stationChainages(L: number, prev: number, banned: [number, number][], sp: Spacing): number[] {
  const ok = (c: number): boolean => !banned.some(([a, b]) => c >= a && c <= b);
  const pos: number[] = [prev];
  for (let c = STATION_GRAIN; c < L - STATION_GRAIN / 2; c += STATION_GRAIN) if (ok(c)) pos.push(c);
  const endOk = ok(L);
  if (endOk) pos.push(L);
  const gapCost = (g: number): number => {
    const d = (g - sp.ideal) / sp.ideal;
    const lo = Math.max(0, sp.min - g) / 100, hi = Math.max(0, g - sp.max) / 100;
    return d * d + 10 * (lo * lo + hi * hi);
  };
  const lo = 0.3 * sp.min, hi = 2.5 * sp.max;
  const best = new Float64Array(pos.length).fill(Infinity);
  const from = new Int32Array(pos.length).fill(-1);
  best[0] = 0;
  let j0 = 0;
  for (let i = 1; i < pos.length; i++) {
    while (pos[i] - pos[j0] > hi) j0++;
    for (let j = j0; j < i; j++) {
      const g = pos[i] - pos[j];
      if (g < lo) break;
      if (best[j] === Infinity) continue;
      const c = best[j] + gapCost(g);
      if (c < best[i]) { best[i] = c; from[i] = j; }
    }
  }
  // the end: the far-end station, or (end banned) the best last station within reach of the end
  let last = -1;
  if (endOk && best[pos.length - 1] < Infinity) last = pos.length - 1;
  else {
    let bc = Infinity;
    for (let i = 0; i < pos.length; i++) {
      if (best[i] === Infinity) continue;
      const tail = L - pos[i];
      const c = best[i] + (tail > sp.max ? gapCost(tail) : 0);
      if (c < bc) { bc = c; last = i; }
    }
  }
  const out: number[] = [];
  for (let i = last; i > 0; i = from[i]) out.push(pos[i]);
  return out.reverse();
}

/** The closed ring just outside the grid: outline offset outwards, corners chamfered (termini sit on it). */
interface Ring { pts: Vec2[]; cum: number[]; total: number }

function makeRing(gridPolygon: Vec2[], k: number): Ring {
  const u = norm({ x: gridPolygon[1].x - gridPolygon[0].x, y: gridPolygon[1].y - gridPolygon[0].y });
  const v = norm({ x: gridPolygon[3].x - gridPolygon[0].x, y: gridPolygon[3].y - gridPolygon[0].y });
  // outline corners: p0 (-u,-v), p1 (+u,-v), p2 (+u,+v), p3 (-u,+v)
  const sx = [-1, 1, 1, -1], sy = [-1, -1, 1, 1];
  const r = gridPolygon.map((p, i) => ({
    x: p.x + (u.x * sx[i] + v.x * sy[i]) * RING_OFFSET, y: p.y + (u.y * sx[i] + v.y * sy[i]) * RING_OFFSET,
  }));
  const pts: Vec2[] = [];
  for (let i = 0; i < 4; i++) {
    const a = r[i], b = r[(i + 1) % 4];
    const d = norm({ x: b.x - a.x, y: b.y - a.y });
    const cut = Math.min(RING_CUT * k, dist(a, b) * 0.15);
    pts.push({ x: a.x + d.x * cut, y: a.y + d.y * cut }, { x: b.x - d.x * cut, y: b.y - d.y * cut });
  }
  const closed = pts.concat([pts[0]]);
  const cum = cumulative(closed);
  return { pts: closed, cum, total: cum[cum.length - 1] };
}

const ringAt = (ring: Ring, s: number): Vec2 => pointAt(ring.pts, ring.cum, ((s % ring.total) + ring.total) % ring.total);

/** Signed smallest difference a - b in degrees, in (-180, 180]. */
function degDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  else if (d <= -180) d += 360;
  return d;
}

/** A routed piece of track: a trunk from its terminus, or a branch from its junction, out to the map edge. */
interface Piece {
  pts: Vec2[];
  /** Terminus node (trunk) or the parent trunk's index (branch). */
  terminus: number;
  parent: number;
  /** Chainage of the junction on the parent trunk (branch only). */
  sJ: number;
  /** Outward bearing from the centre to the end (degrees). */
  bearing: number;
  line: string;
}

/**
 * Railways: two termini just outside the centre grid (north edge, and the river-facing south edge),
 * 4-6 curved trunks laid with the hybrid-A* router out to the map edge (grade-averse, square river
 * crossings, clear of the grid, main roads and earlier track; trunk 1 hugs the river valley), 2-4
 * branches leaving a trunk at a junction on a tight turnout, stations 1-1.5 km apart along every line
 * (shared track carries one set), lines with ids L1.. from terminus to edge, and road bridges where a
 * road crosses the track.
 */
export function buildRail(
  seed: number, t: Terrain, water: Water, centre: Vec2, gridPolygon: Vec2[], roads: RoadGraph,
): { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[]; corridor(x: number, y: number): boolean } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'rail'));
  const isWater = water.isWater;
  const ring = makeRing(gridPolygon, k);

  // Grid frame: centre, axes and half sizes, for the grid-clearance test.
  const gc = { x: (gridPolygon[0].x + gridPolygon[2].x) / 2, y: (gridPolygon[0].y + gridPolygon[2].y) / 2 };
  const gu = norm({ x: gridPolygon[1].x - gridPolygon[0].x, y: gridPolygon[1].y - gridPolygon[0].y });
  const gv = norm({ x: gridPolygon[3].x - gridPolygon[0].x, y: gridPolygon[3].y - gridPolygon[0].y });
  const hu = dist(gridPolygon[0], gridPolygon[1]) / 2;
  const hv = dist(gridPolygon[0], gridPolygon[3]) / 2;
  /** Within `clear` metres of the grid's rectangle (or inside it). */
  const nearGrid = (x: number, y: number, clear = GRID_CLEAR): boolean => {
    const dx = x - gc.x, dy = y - gc.y;
    return Math.abs(dx * gu.x + dy * gu.y) <= hu + clear && Math.abs(dx * gv.x + dy * gv.y) <= hv + clear;
  };

  /** Grid-local coordinates (along u, along v) of p. */
  const local = (p: Vec2): Vec2 => ({ x: (p.x - gc.x) * gu.x + (p.y - gc.y) * gu.y, y: (p.x - gc.x) * gv.x + (p.y - gc.y) * gv.y });
  /** True when the segment a-b (grid-local) passes through the inside of the grid rectangle. */
  const throughGrid = (a: Vec2, b: Vec2): boolean => {
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    for (const [q, r] of [[-dx, a.x + hu], [dx, hu - a.x], [-dy, a.y + hv], [dy, hv - a.y]]) {
      if (q === 0) { if (r < 0) return false; continue; }
      const t = r / q;
      if (q < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
    const m = (t0 + t1) / 2, mx = a.x + dx * m, my = a.y + dy * m;
    return t1 - t0 > 1e-9 && Math.abs(mx) < hu - 1e-6 && Math.abs(my) < hv - 1e-6;
  };
  /** Shortest distance to goal going round the grid rectangle (a lower bound for routes that may not cross it). */
  const aroundGrid = (goal: Vec2): ((p: Vec2) => number) => {
    const g = local(goal);
    const cs = [{ x: -hu, y: -hv }, { x: hu, y: -hv }, { x: hu, y: hv }, { x: -hu, y: hv }];
    const dc = cs.map((c) => (throughGrid(c, g) ? Infinity : dist(c, g)));
    for (let it = 0; it < 4; it++) {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (!throughGrid(cs[i], cs[j])) dc[i] = Math.min(dc[i], dist(cs[i], cs[j]) + dc[j]);
    }
    return (p: Vec2): number => {
      const q = local(p);
      if (!throughGrid(q, g)) return dist(q, g);
      let best = Infinity;
      for (let i = 0; i < 4; i++) if (!throughGrid(q, cs[i])) best = Math.min(best, dist(q, cs[i]) + dc[i]);
      return best;
    };
  };

  // Termini on a ring side (ring pts 2i..2i+1): the dry spot in its middle part with the most room
  // outwards before water (so lines can leave), mildly preferring the middle.
  const termAt = (side: number): Vec2 => {
    const s0 = ring.cum[2 * side], len = ring.cum[2 * side + 1] - s0;
    const out = side === 0 ? { x: -gv.x, y: -gv.y } : gv;
    const reach = TERM_ROOM * k;
    let pt = ringAt(ring, s0 + len / 2);
    let best = -Infinity;
    for (let f = TERM_SPAN[0]; f <= TERM_SPAN[1] + 1e-9; f += TERM_SPAN_STEP) {
      const q = ringAt(ring, s0 + len * f);
      if (isWater(q.x, q.y)) continue;
      let room = 0;
      while (room < reach && !isWater(q.x + out.x * (room + TERM_STEP), q.y + out.y * (room + TERM_STEP))) room += TERM_STEP;
      const score = room - TERM_MID_W * Math.abs(f - 0.5) * len;
      if (score > best) { best = score; pt = q; }
    }
    if (best > -Infinity) return pt;
    // Still wet (small cities, where the river fills a whole ring side): the nearest dry point
    // anywhere on the ring, with a margin either side so the station is not on the bank's lip.
    const mid = s0 + len / 2;
    const dry = (c: number): boolean => {
      for (const o of [-TERM_DRY, 0, TERM_DRY]) { const q = ringAt(ring, c + o); if (isWater(q.x, q.y)) return false; }
      return true;
    };
    for (let o = TERM_STEP; o <= ring.total / 2; o += TERM_STEP) {
      for (const c of [mid + o, mid - o]) if (dry(c)) return ringAt(ring, c);
    }
    return pt;
  };
  const termini = [termAt(0), termAt(2)]; // north, south (river-facing)

  // Masks (MASK_CELL raster): near a main road or motorway; near earlier track.
  const nm = Math.ceil(size / MASK_CELL);
  const roadMask = new Uint8Array(nm * nm);
  const railMask = new Uint8Array(nm * nm);
  const stampLine = (mask: Uint8Array, pts: Vec2[], r: number): void => {
    const rc = Math.ceil(r / MASK_CELL), r2 = r * r;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const n = Math.max(1, Math.ceil(dist(a, b) / (MASK_CELL / 2)));
      for (let s = 0; s <= n; s++) {
        const x = a.x + ((b.x - a.x) * s) / n, y = a.y + ((b.y - a.y) * s) / n;
        const ci = Math.floor(x / MASK_CELL), cj = Math.floor(y / MASK_CELL);
        for (let j = Math.max(0, cj - rc); j <= Math.min(nm - 1, cj + rc); j++) {
          for (let ii = Math.max(0, ci - rc); ii <= Math.min(nm - 1, ci + rc); ii++) {
            const dx = (ii + 0.5) * MASK_CELL - x, dy = (j + 0.5) * MASK_CELL - y;
            if (dx * dx + dy * dy <= r2) mask[j * nm + ii] = 1;
          }
        }
      }
    }
  };
  const motorMask = new Uint8Array(nm * nm);
  for (const e of roads.edges) {
    if (e.cls === 'main' || e.cls === 'motorway') stampLine(roadMask, e.pts, ROAD_NEAR);
    if (e.cls === 'motorway') stampLine(motorMask, e.pts, STATION_MOTORWAY_CLEAR);
  }
  const maskAt = (mask: Uint8Array, x: number, y: number): boolean => {
    const i = Math.floor(x / MASK_CELL), j = Math.floor(y / MASK_CELL);
    return i >= 0 && j >= 0 && i < nm && j < nm && mask[j * nm + i] === 1;
  };

  /** Curved route from start to goal: grade, water, roads and the valley costed; grid and earlier track forbidden. */
  const route = (
    start: Vec2, goal: Vec2,
    o: { radius: number; startHeading?: number; valley?: boolean; link?: boolean; free: number; maxExpand?: number },
  ): Vec2[] | null => {
    const band = VALLEY_BAND * k, sweep = LINK_SWEEP * k;
    const f2 = o.free * o.free, rf = Math.min(o.free * 2, RAIL_FREE), r2 = rf * rf;
    const cost = (a: Vec2, b: Vec2): number => {
      const l = dist(a, b);
      if (l === 0) return 0;
      const n = Math.max(1, Math.ceil(l / SAMPLE));
      let wet = 0, near = 0, hug = 0;
      for (let i = 0; i <= n; i++) {
        const x = a.x + ((b.x - a.x) * i) / n, y = a.y + ((b.y - a.y) * i) / n;
        if (x < 0 || y < 0 || x > size || y > size) return Infinity;
        const ds = (x - start.x) * (x - start.x) + (y - start.y) * (y - start.y);
        const dg = (x - goal.x) * (x - goal.x) + (y - goal.y) * (y - goal.y);
        const w = isWater(x, y);
        if (w) {
          if (ds < START_DRY * START_DRY || (o.link && dg < START_DRY * START_DRY)) return Infinity;
          wet++;
        }
        if (ds >= f2 && (!o.link || dg >= f2) && nearGrid(x, y)) return Infinity;
        if (ds >= r2 && (!o.link || dg >= r2) && maskAt(railMask, x, y)) return Infinity;
        if (maskAt(roadMask, x, y)) near++;
        if (o.link) {
          if (nearGrid(x, y, sweep)) hug++;
          if (((x - gc.x) * gu.x + (y - gc.y) * gu.y) * linkSide < linkBack) return Infinity;
        }
      }
      const grade = Math.abs(heightAt(t, b.x, b.y) - heightAt(t, a.x, a.y)) / l;
      let c = l * (1 + GRADE_W * grade) + (l * (WET_W * wet + ROAD_W * near + LINK_SWEEP_W * hug)) / (n + 1) + (wet > 0 && wet <= n ? BANK_W : 0);
      if (o.valley) {
        const rd = water.riverDist({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
        if (rd > band) c += (l * (rd - band)) / VALLEY_SCALE;
      }
      return c;
    };
    const goalSide = water.side(goal);
    const around = o.link ? aroundGrid(goal) : null;
    return routeCurved(start, goal, {
      minRadius: o.radius, startHeading: o.startHeading, maxExpand: o.maxExpand, cost,
      heuristic: (p) => (around ? LINK_HEURISTIC_W * around(p) : HEURISTIC_W * dist(p, goal)) + (water.side(p) !== goalSide ? crossMin : 0),
    });
  };
  /** The least a river crossing can cost: the narrowest river width, all of it wet. */
  const river = water.bodies.find((b) => b.kind === 'river')!;
  const crossMin = WET_W * Math.min(...river.width) + 2 * BANK_W;
  const edgeTarget = (bearing: number): Vec2 =>
    dryBoundaryPoint(rayExitSquare(centre, { x: dcos(bearing * DEG), y: dsin(bearing * DEG) }, size), size, isWater);
  const bearingOf = (p: Vec2): number => datan2(p.y - centre.y, p.x - centre.x) / DEG;

  // ---- trunks ----
  const nT = Math.max(2, Math.round(rng.int(TRUNKS[0], TRUNKS[1]) * k));
  const endsLo = Math.max(2, Math.round(LINE_ENDS[0] * k)), endsHi = Math.max(2, Math.round(LINE_ENDS[1] * k));
  let nB = Math.round(rng.int(BRANCHES[0], BRANCHES[1]) * k);
  nB = Math.max(Math.min(nB, endsHi - nT), endsLo - nT, 0);

  // Trunk 1 runs down the valley: from the south terminus to the map edge just north of the river mouth.
  const cl = river.centreline;
  const mouth = cl[0].x <= cl[cl.length - 1].x ? cl[0] : cl[cl.length - 1];
  const valleyEnd = dryBoundaryPoint(
    rayExitSquare({ x: mouth.x + 1, y: Math.max(0, mouth.y - VALLEY_END_OFFSET * k) }, { x: -1, y: 0 }, size), size, isWater,
  );
  const b1 = bearingOf(valleyEnd);
  const trunks: Piece[] = [];
  const pieces: Piece[] = [];
  const stampPiece = (p: Piece): void => stampLine(railMask, p.pts, RAIL_CLEAR);
  const northOf = (bearing: number): boolean => {
    const d = { x: dcos(bearing * DEG), y: dsin(bearing * DEG) };
    return d.x * -gv.x + d.y * -gv.y > 0;
  };

  // Departure fans. At each terminus, headings are measured from its outward normal, positive towards the
  // link's side of the grid (away from trunk 1's valley); lines leave in bearing order so none is boxed in.
  const linkSide = (valleyEnd.x - centre.x) * gu.x + (valleyEnd.y - centre.y) * gu.y < 0 ? 1 : -1;
  const normals = [{ x: -gv.x, y: -gv.y }, gv];
  const turnSign = normals.map((nv) => (nv.x * gu.y * linkSide - nv.y * gu.x * linkSide > 0 ? 1 : -1));
  const normalDeg = normals.map((nv) => datan2(nv.y, nv.x) / DEG);
  const relOf = (term: number, deg: number): number => turnSign[term] * degDiff(deg, normalDeg[term]);
  const headingOf = (term: number, rel: number): number => (normalDeg[term] + turnSign[term] * rel) * DEG;

  // ---- the link between the termini: round the grid on the far side from the valley line, leaving the
  // north terminus on the outermost fan heading (no line runs it) ----
  /** The link keeps to its side: never further back (along u, towards the valley side) than the termini less LINK_BACK. */
  const linkBack = Math.min(...termini.map((p) => ((p.x - gc.x) * gu.x + (p.y - gc.y) * gu.y) * linkSide)) - LINK_BACK * k;
  const link = route(termini[0], termini[1], { radius: THROAT_RADIUS, startHeading: headingOf(0, FAN), link: true, free: START_FREE, maxExpand: LINK_MAX_EXPAND });
  const fanHi = [FAN, FAN];
  if (link) {
    stampLine(railMask, link, RAIL_CLEAR);
    const m = link.length;
    fanHi[0] = FAN - FAN_SEP;
    fanHi[1] = Math.min(FAN, relOf(1, datan2(link[m - 2].y - link[m - 1].y, link[m - 2].x - link[m - 1].x) / DEG) - FAN_SEP);
  }

  // Trunk bearings: trunk 1 down the valley, the rest spread round from it; each terminus serves its half.
  const specs: { goal: Vec2; bearing: number; term: number; nominal: number; slot: number }[] = [];
  for (let i = 0; i < nT; i++) {
    const nominal = i === 0 ? b1 : b1 + (i * 360) / nT + rng.range(-TRUNK_JITTER, TRUNK_JITTER);
    for (const nudge of i === 0 ? [0] : NUDGES) {
      const goal = i === 0 ? valleyEnd : edgeTarget(nominal + nudge);
      const bearing = bearingOf(goal);
      if (specs.some((p) => Math.abs(degDiff(p.bearing, bearing)) < MIN_TRUNK_GAP)) continue;
      specs.push({ goal, bearing, term: i === 0 || !northOf(bearing) ? 1 : 0, nominal: nominal + nudge, slot: 0 });
      break;
    }
  }
  for (const term of [0, 1]) {
    const mine = specs.filter((sp) => sp.term === term)
      .map((sp) => ({ sp, want: relOf(term, datan2(sp.goal.y - termini[term].y, sp.goal.x - termini[term].x) / DEG) }))
      .sort((a, b) => a.want - b.want || a.sp.bearing - b.sp.bearing);
    let prev = -Infinity;
    for (const m of mine) {
      m.sp.slot = Math.min(fanHi[term], Math.max(-FAN, m.want, prev + FAN_SEP));
      prev = m.sp.slot;
    }
    for (let i = mine.length - 2; i >= 0; i--) mine[i].sp.slot = Math.max(-FAN, Math.min(mine[i].sp.slot, mine[i + 1].sp.slot - FAN_SEP));
  }
  // Each trunk: on its fan heading; failing that (small maps, a terminus hard by the river) with a free
  // heading, then from the other terminus; each with the bearing nudged; at most TRUNK_TRIES routes.
  specs.forEach((sp, i) => {
    const tries: { term: number; heading?: number }[] = [
      { term: sp.term, heading: headingOf(sp.term, sp.slot) }, { term: sp.term }, { term: 1 - sp.term },
    ];
    let left = TRUNK_TRIES;
    for (const tr of tries) {
      for (const nudge of i === 0 ? [0] : NUDGES) {
        const goal = nudge === 0 ? sp.goal : edgeTarget(sp.nominal + nudge);
        const bearing = bearingOf(goal);
        if (left <= 0 || trunks.some((p) => Math.abs(degDiff(p.bearing, bearing)) < MIN_TRUNK_GAP)) continue;
        left--;
        const pts = route(termini[tr.term], goal, { radius: MAIN_RADIUS, startHeading: tr.heading, valley: i === 0, free: START_FREE });
        if (!pts) continue;
        const p: Piece = { pts, terminus: tr.term, parent: -1, sJ: 0, bearing, line: '' };
        trunks.push(p);
        pieces.push(p);
        stampPiece(p);
        return;
      }
    }
  });

  // ---- branches: each into the widest gap between line ends, off a trunk bounding it ----
  const trunkCum = trunks.map((p) => cumulative(p.pts));
  const junctionsOn: number[][] = trunks.map(() => []);
  for (let b = 0; b < nB; b++) {
    const bs = pieces.map((p) => p.bearing).sort((x, y) => x - y);
    let gapAt = 0, gapW = -1;
    for (let i = 0; i < bs.length; i++) {
      const w = i + 1 < bs.length ? bs[i + 1] - bs[i] : bs[0] + 360 - bs[i];
      if (w > gapW) { gapW = w; gapAt = i; }
    }
    if (gapW < 2 * MIN_TRUNK_GAP) break;
    const goal = edgeTarget(bs[gapAt] + gapW / 2);
    const bearing = bearingOf(goal);
    if (pieces.some((p) => Math.abs(degDiff(p.bearing, bearing)) < MIN_TRUNK_GAP / 2)) break;
    // parents: trunks ending on the goal's bank of the river first (no crossing to find), then nearest in bearing
    const goalSide = water.side(goal);
    const across = (i: number): number => (water.side(trunks[i].pts[trunks[i].pts.length - 1]) === goalSide ? 0 : 1);
    const parents = trunks.map((_, i) => i)
      .sort((x, y) => across(x) - across(y) ||
        Math.abs(degDiff(trunks[x].bearing, bearing)) - Math.abs(degDiff(trunks[y].bearing, bearing)) || x - y)
      .slice(0, 2);
    let made: Piece | null = null;
    for (const ti of parents) {
      const tp = trunks[ti], cum = trunkCum[ti], L = cum[cum.length - 1];
      const runs = wetRuns(tp.pts, cum, isWater);
      let tries = 0;
      for (let s = JUNCTION_MIN * k; s < L - THROAT_LEN * k && tries < JUNCTION_TRIES && !made; s += JUNCTION_STEP * k) {
        if (runs.some(([a, c]) => s >= a - TURNOUT_LEN * k && s <= c + START_DRY)) continue;
        if (junctionsOn[ti].some((sj) => Math.abs(sj - s) < JUNCTION_GAP * k)) continue;
        const { pt: P, dir } = pointAtChainage(tp.pts, s);
        const h0 = datan2(dir.y, dir.x);
        const off = degDiff(datan2(goal.y - P.y, goal.x - P.x) / DEG, h0 / DEG);
        if (Math.abs(off) < BRANCH_ANGLE[0] || Math.abs(off) > BRANCH_ANGLE[1]) continue;
        tries++;
        // the turnout: a THROAT_RADIUS arc turning TURNOUT_ANGLE towards the goal
        const sg = off > 0 ? 1 : -1;
        const cx = P.x - dir.y * THROAT_RADIUS * sg, cy = P.y + dir.x * THROAT_RADIUS * sg;
        const a0 = datan2(P.y - cy, P.x - cx);
        const arc: Vec2[] = [];
        const na = Math.ceil((TURNOUT_ANGLE * THROAT_RADIUS) / 5);
        for (let j = 0; j <= na; j++) {
          const a = a0 + (sg * TURNOUT_ANGLE * j) / na;
          arc.push(j === 0 ? { x: P.x, y: P.y } : { x: cx + THROAT_RADIUS * dcos(a), y: cy + THROAT_RADIUS * dsin(a) });
        }
        if (arc.some((q) => isWater(q.x, q.y) || nearGrid(q.x, q.y) || q.x < 0 || q.y < 0 || q.x > size || q.y > size)) continue;
        const A = arc[arc.length - 1];
        if (maskAt(railMask, A.x, A.y)) continue;
        const rest = route(A, goal, { radius: MAIN_RADIUS, startHeading: h0 + sg * TURNOUT_ANGLE, free: 0 });
        if (!rest) continue;
        made = { pts: arc.concat(rest.slice(1)), terminus: tp.terminus, parent: ti, sJ: s, bearing, line: '' };
        junctionsOn[ti].push(s);
      }
      if (made) break;
    }
    if (!made) break;
    pieces.push(made);
    stampPiece(made);
  }
  pieces.forEach((p, i) => { p.line = `L${i + 1}`; });

  // ---- graph: termini first, then each piece cut at stations, junctions and bridge ends ----
  const nodes: RailNode[] = [];
  const edges: RailEdge[] = [];
  const lines: RailLine[] = pieces.map((p) => ({ id: p.line, kind: 'mainline', nodeIds: [] }));
  termini.forEach((pt, i) => {
    nodes.push({ id: i, x: pt.x, y: pt.y, station: { name: `Station ${i + 1}`, terminus: true, underground: false } });
  });
  let nStation = termini.length;
  const stMin = Math.max(STATION_FLOOR, STATION_SPACING[0] * k);
  const stMax = Math.max(STATION_FLOOR * 1.5, STATION_SPACING[1] * k);
  let lineTrack = 0;
  for (const pc of pieces) lineTrack += cumulative(pc.pts)[pc.pts.length - 1];
  const spacing: Spacing = { min: stMin, max: stMax, ideal: Math.min(stMax, Math.max(stMin, lineTrack / (STATION_TARGET * k))) };
  /** Per trunk: its stations' chainages; per junction chainage, the junction node id. */
  const trunkStations: number[][] = [];
  const junctionNode = new Map<string, number>();
  pieces.forEach((pc, pi) => {
    const cum = cumulative(pc.pts);
    const L = cum[cum.length - 1];
    const runs = wetRuns(pc.pts, cum, isWater);
    const banned: [number, number][] = runs.map(([a, b]) => [a - STATION_CLEAR, b + STATION_CLEAR]);
    const isTrunk = pc.parent < 0;
    const branchesHere = pieces.filter((q) => q.parent >= 0 && trunks[q.parent] === pc);
    const jAt = isTrunk ? branchesHere.map((q) => q.sJ).sort((x, y) => x - y) : [];
    for (const s of jAt) banned.push([s - JUNCTION_CLEAR, s + JUNCTION_CLEAR]);
    // no station hard by a motorway (on foot it is a wall)
    let from = -1;
    for (let c = 0; c <= L + STATION_GRAIN; c += STATION_GRAIN) {
      const q = pointAt(pc.pts, cum, Math.min(c, L));
      const hit = c <= L && maskAt(motorMask, q.x, q.y);
      if (hit && from < 0) from = c;
      if (!hit && from >= 0) { banned.push([from - STATION_GRAIN, c]); from = -1; }
    }
    let prev = 0;
    if (!isTrunk) {
      banned.push([-Infinity, JUNCTION_CLEAR]);
      const before = trunkStations[pc.parent].filter((s) => s < pc.sJ);
      prev = (before.length ? before[before.length - 1] : 0) - pc.sJ;
    }
    const stn = stationChainages(L, prev, banned, spacing);
    if (isTrunk) trunkStations[trunks.indexOf(pc)] = stn;
    const cuts: { s: number; kind: 'station' | 'junction' | 'cut' }[] = [];
    for (const s of stn) cuts.push({ s, kind: 'station' });
    for (const s of jAt) cuts.push({ s, kind: 'junction' });
    for (const [a, b] of runs) {
      if (a > 0) cuts.push({ s: a, kind: 'cut' });
      if (b < L) cuts.push({ s: b, kind: 'cut' });
    }
    const rank = { station: 0, junction: 1, cut: 2 };
    cuts.sort((p, q) => p.s - q.s || rank[p.kind] - rank[q.kind]);
    const brk: { s: number; kind: 'start' | 'station' | 'junction' | 'cut' }[] = [{ s: 0, kind: 'start' }];
    for (const c of cuts) {
      const last = brk[brk.length - 1];
      if (c.s - last.s < MIN_PIECE || (c.kind === 'cut' && L - c.s < MIN_PIECE)) continue;
      if (c.s > L) continue;
      brk.push(c);
    }
    if (brk[brk.length - 1].s < L - MIN_PIECE / 2) brk.push({ s: L, kind: 'cut' });
    else if (brk.length > 1) brk[brk.length - 1].s = L;
    const line = lines[pi];
    if (!isTrunk) {
      const tl = lines[pieces.indexOf(trunks[pc.parent])];
      const jn = junctionNode.get(`${pc.parent}:${pc.sJ}`)!;
      line.nodeIds.push(...tl.nodeIds.slice(0, tl.nodeIds.indexOf(jn) + 1));
    } else line.nodeIds.push(pc.terminus);
    const lineIdsAt = (s: number): string[] => {
      const ids = [pc.line];
      if (isTrunk) for (const q of branchesHere) if (q.sJ >= s) ids.push(q.line);
      return ids.sort((x, y) => Number(x.slice(1)) - Number(y.slice(1)));
    };
    let prevNode = line.nodeIds[line.nodeIds.length - 1];
    for (let i = 1; i < brk.length; i++) {
      const p = pointAt(pc.pts, cum, brk[i].s);
      const id = nodes.length;
      const node: RailNode = { id, x: p.x, y: p.y };
      if (brk[i].kind === 'station') node.station = { name: `Station ${++nStation}`, terminus: false, underground: false };
      if (brk[i].kind === 'junction') {
        node.junction = true;
        junctionNode.set(`${trunks.indexOf(pc)}:${brk[i].s}`, id);
      }
      nodes.push(node);
      const mid = (brk[i - 1].s + brk[i].s) / 2;
      edges.push({
        id: edges.length, a: prevNode, b: id,
        pts: slice(pc.pts, cum, brk[i - 1].s, brk[i].s, pointAt(pc.pts, cum, brk[i - 1].s), p),
        bridge: runs.some(([a, b]) => mid >= a && mid <= b), tunnel: false, lineIds: lineIdsAt(brk[i].s),
      });
      line.nodeIds.push(id);
      prevNode = id;
    }
  });

  // The link: terminus to terminus, cut only at bridge ends, carrying no line.
  if (link) {
    const cum = cumulative(link);
    const L = cum[cum.length - 1];
    const runs = wetRuns(link, cum, isWater);
    const brk = [0];
    for (const [a, b] of runs) for (const c of [a, b]) if (c - brk[brk.length - 1] >= MIN_PIECE && L - c >= MIN_PIECE) brk.push(c);
    brk.push(L);
    let prevNode = 0;
    for (let i = 1; i < brk.length; i++) {
      const p = pointAt(link, cum, brk[i]);
      let id = 1;
      if (i < brk.length - 1) {
        id = nodes.length;
        nodes.push({ id, x: p.x, y: p.y });
      }
      const mid = (brk[i - 1] + brk[i]) / 2;
      edges.push({
        id: edges.length, a: prevNode, b: id, pts: slice(link, cum, brk[i - 1], brk[i], pointAt(link, cum, brk[i - 1]), i < brk.length - 1 ? p : termini[1]),
        bridge: runs.some(([a, b]) => mid >= a && mid <= b), tunnel: false, lineIds: [],
      });
      prevNode = id;
    }
  }

  // Corridor raster: formation discs along every surface edge, wider throats at termini and stations.
  const n = Math.ceil(size / CELL);
  const mask = new Uint8Array(n * n);
  const stamp = (cx: number, cy: number, r: number): void => {
    const rr = r + CELL_SLACK, r2 = rr * rr;
    const i0 = Math.max(0, Math.floor((cx - rr) / CELL)), i1 = Math.min(n - 1, Math.floor((cx + rr) / CELL));
    const j0 = Math.max(0, Math.floor((cy - rr) / CELL)), j1 = Math.min(n - 1, Math.floor((cy + rr) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = (i + 0.5) * CELL - cx, dy = (j + 0.5) * CELL - cy;
        if (dx * dx + dy * dy <= r2) mask[j * n + i] = 1;
      }
    }
  };
  const surface = edges.filter((e) => !e.tunnel);
  for (const e of surface) {
    const cum = cumulative(e.pts);
    const L = cum[cum.length - 1];
    const m = Math.max(1, Math.ceil(L / CELL));
    for (let i = 0; i <= m; i++) {
      const p = pointAtChainage(e.pts, (L * i) / m).pt;
      stamp(p.x, p.y, CORRIDOR_R);
    }
  }
  for (const nd of nodes) if (nd.station && !nd.station.underground) stamp(nd.x, nd.y, nd.station.terminus ? TERMINUS_R : STATION_R);
  const corridor = (x: number, y: number): boolean => {
    const i = Math.floor(x / CELL), j = Math.floor(y / CELL);
    return i >= 0 && j >= 0 && i < n && j < n && mask[j * n + i] === 1;
  };

  // Bridges only where a road really crosses a surface rail edge: centred on the crossing, formation
  // width over sin(angle) plus abutments, capped.
  const railIndex = new SpatialGrid<{ a: Vec2; b: Vec2 }>(size, 100);
  for (const e of surface) {
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      railIndex.insert({ a, b }, { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
    }
  }
  roads.markSpans((pts, cum) => {
    const spans: [number, number][] = [];
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const l = cum[i] - cum[i - 1];
      if (l === 0) continue;
      for (const r of railIndex.query({ minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) })) {
        const hit = segIntersect(a, b, r.a, r.b);
        if (!hit) continue;
        const sin = Math.abs((b.x - a.x) * (r.b.y - r.a.y) - (b.y - a.y) * (r.b.x - r.a.x)) / (l * dist(r.a, r.b));
        const half = Math.min(BRIDGE_MAX / 2, (2 * CORRIDOR_R) / Math.max(sin, 0.01) / 2 + ABUTMENT);
        const s = cum[i - 1] + l * hit.t;
        spans.push([s - half, s + half]);
      }
    }
    return spans;
  });
  return { nodes, edges, lines, corridor };
}
