import { datan2, dcos, dsin } from '../../core/dmath';
import { dist, norm, pointAtChainage, segIntersect } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import type { Rng } from '../../core/rng';
import { dryBoundaryPoint, rayExitSquare } from '../mainroads';
import { cumulative, pointAt } from '../roadgraph';
import { routeRail, START_DRY } from './cost';
import type { CostCtx, RouteOpts } from './cost';
import { JUNCTION_CLEAR, wetRuns } from './stations';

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
/** Minimum radius near a terminus and on a junction turnout (m). */
export const THROAT_RADIUS = 200;
/** The throat radius is allowed within this distance of a terminus (m, x k). */
export const THROAT_LEN = 1500;
/** ...and within this distance either side of a junction (m, x k). */
export const TURNOUT_LEN = 600;
/** A turnout: an arc of THROAT_RADIUS turning this far off the trunk, then mainline. */
const TURNOUT_ANGLE = 45 * DEG;
/** Branch junctions sit at least this far along the trunk from its terminus (m, x k). */
export const JUNCTION_MIN = 2000;
/** Junction candidates are tried every JUNCTION_STEP metres (x k), at most JUNCTION_TRIES per parent trunk. */
const JUNCTION_STEP = 400;
const JUNCTION_TRIES = 4;
/** The bearing from a junction to its branch's end must be this far off the trunk's heading (degrees). */
const BRANCH_ANGLE: [number, number] = [20, 110];
/** Junctions on one piece of track keep this far apart (m, x k). */
export const JUNCTION_GAP = 800;
/** Connector junctions: this far along a trunk from its terminus or more, within CONNECTOR_SPAN beyond that (m, x k). */
export const CONNECTOR_MIN = 1500;
const CONNECTOR_SPAN = 4000;
/** Connector candidates routed, best first; the later ones with a larger search cap. */
const CONNECTOR_TRIES = 8;
const CONNECTOR_EXPAND = [60_000, 150_000];
/** Candidate score: each end whose heading leads into the grid within CONNECTOR_AHEAD (m, x k) of its turnout costs this. */
const CONNECTOR_AHEAD = 400;
const CONNECTOR_BLOCKED = 1e4;
/** A connector's route must start (and end) with CLEAR_AHEAD metres of open ground, checked every CLEAR_STEP. */
const CLEAR_AHEAD = 100;
const CLEAR_STEP = 10;
/** The fallbacks (small cities: tight space, short routes): more, cheaper tries. */
const CONNECTOR_SMALL_TRIES = 8;
const CONNECTOR_SMALL_EXPAND = 10_000;
/** At most this many routes per pair of trunks. */
const CONNECTOR_PAIR_TRIES = 3;
/** Candidate score: a connector that does not cross the river ranks after every one that does. */
const CONNECTOR_DRY = 1e6;
/** Track keeps this far outside the grid outline near a terminus (the start of a trunk): grid clearance waived (m). */
const START_FREE = 100;
/** Earlier track is not avoided within RAIL_FREE of a trunk's start (lines fan out of a shared terminus). */
const RAIL_FREE = 200;
/** A new route keeps this far from earlier track (m), except at its own start. */
export const RAIL_CLEAR = 35;
/** Trunk 1 ends this far (x k) from the river's exit along the map edge, on the city's side of it (stage 1: north of the mouth). */
const VALLEY_END_OFFSET = 700;
/** Termini sit this far outside the grid outline (m); the ring's corners are cut back by RING_CUT (x k). */
const RING_OFFSET = 30;
const RING_CUT = 80;
/** Wet-terminus fallback: step along the ring (m) and dry margin either side of the station (m). */
const TERM_STEP = 10;
const TERM_DRY = 30;
/** Terminus spots are tried along this middle part of its grid side, every TERM_SPAN_STEP of it. */
const TERM_SPAN: [number, number] = [0.2, 0.8];
const TERM_SPAN_STEP = 0.025;
/** Room outwards to water counts up to TERM_ROOM x k metres; each side-length of offset from the middle costs TERM_MID_W metres of room. */
const TERM_ROOM = 300;
const TERM_MID_W = 0.5;
/** A terminus moved for want of room stays this fraction of the ring's length or more from the other. */
const TERM_APART = 0.25;

/** A routed piece of track: a trunk from its terminus, or a branch from its junction, out to the map edge. */
export interface Piece {
  pts: Vec2[];
  /** Terminus node: 0 away from the river, 1 river-facing. */
  terminus: number;
  /** The parent trunk's index (branch), or -1 (trunk). */
  parent: number;
  /** Chainage of the junction on the parent trunk (branch only). */
  sJ: number;
  /** Outward bearing from the centre to the end (degrees). */
  bearing: number;
  line: string;
}

/** A junction on a trunk: trunk index and chainage. */
export interface JunctionAt { trunk: number; s: number }

/**
 * The connector between a terminus-0 trunk and a terminus-1 trunk; it carries no line. In a small
 * city where that cannot be laid, `a` may be a terminus itself (`terminus` set, `a.trunk` -1): the connector
 * then runs from that terminus to a junction on a line of the other.
 */
export interface Connector { pts: Vec2[]; a: JunctionAt & { terminus?: number }; b: JunctionAt }

export interface Network {
  termini: Vec2[];
  trunks: Piece[];
  /** Trunks, then branches in the order made. */
  pieces: Piece[];
  connector: Connector | null;
  /** Junction chainages per piece: on trunks, of branches and the connector; low-level lines add theirs to any piece. */
  junctions: number[][];
  /** Underground stations (low-level lines, once planned): a later branch junction keeps JUNCTION_CLEAR x k from each. */
  underground: Vec2[];
  /** Line ends wanted: at least and at most. */
  ends: [number, number];
  /** Adds one branch into the widest gap between line ends that takes one; false when none can be made. */
  addBranch(): boolean;
  /** A turnout arc of THROAT_RADIUS leaving P on heading h towards side sg (+1 left), or null where blocked. */
  turnout(P: Vec2, h: number, sg: number): Vec2[] | null;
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

/** Signed smallest difference a - b in radians, in (-PI, PI]. */
const radDiff = (a: number, b: number): number => degDiff(a / DEG, b / DEG) * DEG;

/**
 * The network's plan: two termini just outside the grid (terminus 0 on the side away from the river, terminus 1
 * on the river-facing side), 4-6 curved trunks out to the map edge (trunk 1 down the river valley to the exit), a
 * connector joining a terminus-0 trunk to a terminus-1 trunk at junctions out of town, across the river, and 2-4
 * branches leaving trunks on turnouts (more can be added with addBranch).
 */
export function planNetwork(ctx: CostCtx, rng: Rng, centre: Vec2, gridPolygon: Vec2[]): Network {
  const { size, k, water, grid, railMask } = ctx;
  const isWater = water.isWater;
  const ring = makeRing(gridPolygon, k);
  const { u: gu, v: gv } = grid;
  // the grid's v axis towards the river (ring side 2 faces +v, side 0 faces -v)
  const near = water.frame.pointAt(water.frame.project(centre).s);
  const vSign = (near.x - centre.x) * gv.x + (near.y - centre.y) * gv.y >= 0 ? 1 : -1;
  const vR = { x: gv.x * vSign, y: gv.y * vSign };
  const route = (start: Vec2, goal: Vec2, o: RouteOpts): Vec2[] | null => routeRail(ctx, start, goal, o);
  const inMap = (q: Vec2): boolean => q.x >= 0 && q.y >= 0 && q.x <= size && q.y <= size;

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
  const termini = vSign > 0 ? [termAt(0), termAt(2)] : [termAt(2), termAt(0)]; // away from the river, river-facing

  const river = water.bodies.find((b) => b.kind === 'river')!;
  const edgeTarget = (bearing: number): Vec2 =>
    dryBoundaryPoint(rayExitSquare(centre, { x: dcos(bearing * DEG), y: dsin(bearing * DEG) }, size), size, isWater);
  const bearingOf = (p: Vec2): number => datan2(p.y - centre.y, p.x - centre.x) / DEG;

  const nT = Math.max(2, Math.round(rng.int(TRUNKS[0], TRUNKS[1]) * k));
  const ends: [number, number] = [Math.max(2, Math.round(LINE_ENDS[0] * k)), Math.max(2, Math.round(LINE_ENDS[1] * k))];
  const nBranches = Math.round(rng.int(BRANCHES[0], BRANCHES[1]) * k);

  // Trunk 1 runs down the valley: from the river-facing terminus to the map edge beside the river's exit, on the
  // city's side of it along that edge.
  const exit = ctx.t.courses.exit;
  const along = exit.edge === 0 || exit.edge === 2 ? { x: 1, y: 0 } : { x: 0, y: 1 };
  const nEnd = water.frame.normalAt(water.frame.length);
  const citySign = nEnd.x * along.x + nEnd.y * along.y >= 0 ? 1 : -1;
  const clampEdge = (v: number): number => Math.min(size, Math.max(0, v));
  const valleyEnd = dryBoundaryPoint({
    x: exit.edge === 1 ? size : exit.edge === 3 ? 0 : clampEdge(exit.p.x + along.x * citySign * VALLEY_END_OFFSET * k),
    y: exit.edge === 2 ? size : exit.edge === 0 ? 0 : clampEdge(exit.p.y + along.y * citySign * VALLEY_END_OFFSET * k),
  }, size, isWater);
  const b1 = bearingOf(valleyEnd);
  const trunks: Piece[] = [];
  const pieces: Piece[] = [];
  const stampPiece = (pts: Vec2[]): void => railMask.stamp(pts, RAIL_CLEAR);
  /** Terminus 0 serves the city's bank, terminus 1 the other bank(s) and the valley line. */
  const nearBank = water.side(termini[0]);

  // Departure fans. At each terminus, headings are measured from its outward normal, positive towards the
  // side of the grid away from trunk 1's valley; lines leave in bearing order so none is boxed in.
  const fanSide = (valleyEnd.x - centre.x) * gu.x + (valleyEnd.y - centre.y) * gu.y < 0 ? 1 : -1;
  const normals = [{ x: -vR.x, y: -vR.y }, vR];
  const turnSign = normals.map((nv) => (nv.x * gu.y * fanSide - nv.y * gu.x * fanSide > 0 ? 1 : -1));
  const normalDeg = normals.map((nv) => datan2(nv.y, nv.x) / DEG);
  const relOf = (term: number, deg: number): number => turnSign[term] * degDiff(deg, normalDeg[term]);
  const headingOf = (term: number, rel: number): number => (normalDeg[term] + turnSign[term] * rel) * DEG;

  // Trunk bearings: trunk 1 down the valley, the rest spread round from it; each terminus serves its half.
  const specs: { goal: Vec2; bearing: number; term: number; nominal: number; slot: number }[] = [];
  for (let i = 0; i < nT; i++) {
    const nominal = i === 0 ? b1 : b1 + (i * 360) / nT + rng.range(-TRUNK_JITTER, TRUNK_JITTER);
    for (const nudge of i === 0 ? [0] : NUDGES) {
      const goal = i === 0 ? valleyEnd : edgeTarget(nominal + nudge);
      const bearing = bearingOf(goal);
      if (specs.some((p) => Math.abs(degDiff(p.bearing, bearing)) < MIN_TRUNK_GAP)) continue;
      specs.push({ goal, bearing, term: i === 0 || water.side(goal) !== nearBank ? 1 : 0, nominal: nominal + nudge, slot: 0 });
      break;
    }
  }
  // Both termini serve a line (the connector joins their lines): failing that, terminus 0 takes the trunk heading
  // most nearly away from the river.
  if (specs.length > 1 && !specs.some((sp) => sp.term === 0)) {
    const up = (sp: (typeof specs)[number]): number => {
      const d = { x: dcos(sp.bearing * DEG), y: dsin(sp.bearing * DEG) };
      return d.x * -vR.x + d.y * -vR.y;
    };
    specs.slice(1).reduce((best, sp) => (up(sp) > up(best) ? sp : best)).term = 0;
  }
  for (const term of [0, 1]) {
    const mine = specs.map((sp, idx) => ({ sp, idx })).filter(({ sp }) => sp.term === term)
      .map(({ sp, idx }) => ({ sp, idx, want: relOf(term, datan2(sp.goal.y - termini[term].y, sp.goal.x - termini[term].x) / DEG) }))
      .sort((a, b) => a.want - b.want || a.sp.bearing - b.sp.bearing || a.idx - b.idx);
    let prev = -Infinity;
    for (const m of mine) {
      m.sp.slot = Math.min(FAN, Math.max(-FAN, m.want, prev + FAN_SEP));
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
        const pts = route(termini[tr.term], goal, {
          radius: MAIN_RADIUS, startHeading: tr.heading, valley: i === 0, gridFree: START_FREE, railFree: RAIL_FREE,
        });
        if (!pts) continue;
        const p: Piece = { pts, terminus: tr.term, parent: -1, sJ: 0, bearing, line: '' };
        trunks.push(p);
        pieces.push(p);
        stampPiece(pts);
        return;
      }
    }
  });

  // A terminus no line could leave (small cities: hemmed in by the river) moves to the driest spot on the ring,
  // away from the other terminus; the connector then reaches it.
  for (const term of [0, 1]) {
    if (trunks.some((tp) => tp.terminus === term)) continue;
    const other = termini[1 - term];
    let best = -Infinity;
    for (let c = 0; c < ring.total; c += TERM_STEP) {
      const q = ringAt(ring, c);
      if (dist(q, other) < ring.total * TERM_APART) continue;
      let clear = 0;
      while (clear < TERM_ROOM * k && ![0, 1, 2, 3, 4, 5, 6, 7].some((i) => isWater(q.x + dcos(i * PI / 4) * (clear + TERM_STEP), q.y + dsin(i * PI / 4) * (clear + TERM_STEP)))) clear += TERM_STEP;
      if (clear > best) { best = clear; termini[term] = q; }
    }
  }

  const trunkCum = trunks.map((p) => cumulative(p.pts));
  const trunkLen = trunkCum.map((c) => c[c.length - 1]);
  const trunkRuns = trunks.map((p, i) => wetRuns(p.pts, trunkCum[i], isWater));
  const junctions: number[][] = trunks.map(() => []);
  /** A junction may stand at chainage s of trunk ti: clear of bridges and other junctions. */
  const underground: Vec2[] = [];
  const junctionOk = (ti: number, s: number): boolean =>
    !trunkRuns[ti].some(([a, c]) => s >= a - TURNOUT_LEN * k && s <= c + START_DRY) &&
    !junctions[ti].some((sj) => Math.abs(sj - s) < JUNCTION_GAP * k) &&
    (underground.length === 0 || underground.every((u) => dist(u, pointAtChainage(trunks[ti].pts, s).pt) >= JUNCTION_CLEAR * k));
  /** A turnout leaving P on heading h, turning towards side sg (+1 left of h in maths sense): its arc, or null if blocked. */
  const turnout = (P: Vec2, h: number, sg: number): Vec2[] | null => {
    const dir = { x: dcos(h), y: dsin(h) };
    const cx = P.x - dir.y * THROAT_RADIUS * sg, cy = P.y + dir.x * THROAT_RADIUS * sg;
    const a0 = datan2(P.y - cy, P.x - cx);
    const arc: Vec2[] = [];
    const na = Math.ceil((TURNOUT_ANGLE * THROAT_RADIUS) / 5);
    for (let j = 0; j <= na; j++) {
      const a = a0 + (sg * TURNOUT_ANGLE * j) / na;
      arc.push(j === 0 ? { x: P.x, y: P.y } : { x: cx + THROAT_RADIUS * dcos(a), y: cy + THROAT_RADIUS * dsin(a) });
    }
    if (arc.some((q) => isWater(q.x, q.y) || grid.near(q.x, q.y) || !inMap(q))) return null;
    const A = arc[arc.length - 1];
    return railMask.at(A.x, A.y) ? null : arc;
  };

  /**
   * The polyline crosses a trunk away from its own two ends (a turnout leaving a trunk that curves towards it
   * can cut back across it).
   */
  const crossesTrack = (pts: Vec2[]): boolean => {
    const ends = [pts[0], pts[pts.length - 1]];
    for (const tp of trunks) {
      for (let i = 1; i < pts.length; i++) {
        const a = pts[i - 1], b = pts[i];
        for (let j = 1; j < tp.pts.length; j++) {
          const c = tp.pts[j - 1], d = tp.pts[j];
          if (Math.max(a.x, b.x) < Math.min(c.x, d.x) || Math.max(c.x, d.x) < Math.min(a.x, b.x) ||
            Math.max(a.y, b.y) < Math.min(c.y, d.y) || Math.max(c.y, d.y) < Math.min(a.y, b.y)) continue;
          const hit = segIntersect(a, b, c, d);
          if (hit && !ends.some((e) => dist(e, hit.pt) < 1)) return true;
        }
      }
    }
    return false;
  };

  /** Straight on from p on heading h for CLEAR_AHEAD metres is open ground (no water, grid or track). */
  const clearAhead = (p: Vec2, h: number): boolean => {
    for (let d = CLEAR_STEP; d <= CLEAR_AHEAD; d += CLEAR_STEP) {
      const q = { x: p.x + dcos(h) * d, y: p.y + dsin(h) * d };
      if (!inMap(q) || isWater(q.x, q.y) || grid.near(q.x, q.y) || railMask.at(q.x, q.y)) return false;
    }
    return true;
  };

  // ---- the connector: a terminus-0 trunk to a terminus-1 trunk, junctions out of town, preferably across the river ----
  let connector: Connector | null = null;
  {
    interface End { ti: number; s: number; P: Vec2; h: number }
    const endsOf = (term: number, sMin: number): End[] => {
      const out: End[] = [];
      trunks.forEach((tp, ti) => {
        if (tp.terminus !== term) return;
        for (let s = sMin; s <= sMin + CONNECTOR_SPAN * k && s < trunkLen[ti] - THROAT_LEN * k; s += JUNCTION_STEP * k) {
          if (!junctionOk(ti, s)) continue;
          const { pt, dir } = pointAtChainage(tp.pts, s);
          out.push({ ti, s, P: pt, h: datan2(dir.y, dir.x) });
        }
      });
      return out;
    };
    /** Ends a and b, the headings each leaves its trunk on (ha, hb) and the side each turns to (sa, sb). */
    interface Cand { a: End; b: End; ha: number; hb: number; sa: number; sb: number; score: number }
    // Track cannot cross track: the connector joins trunks next to each other round the grid (no trunk leaves
    // the grid between them on the side it passes), by angle about the grid centre at CONNECTOR_MIN out.
    const angleOf = (ti: number): number => {
      const p = pointAtChainage(trunks[ti].pts, Math.min(CONNECTOR_MIN * k, trunkLen[ti])).pt;
      return datan2(p.y - grid.c.y, p.x - grid.c.x) / DEG;
    };
    const angles = trunks.map((_, ti) => angleOf(ti));
    const adjacent = (x: number, y: number): boolean => {
      const d = degDiff(angles[y], angles[x]);
      return !angles.some((a, i) => i !== x && i !== y && (d > 0 ? degDiff(a, angles[x]) > 0 && degDiff(a, angles[x]) < d
        : degDiff(a, angles[x]) < 0 && degDiff(a, angles[x]) > d));
    };
    /** Candidate pairs of ends, junctions sMin or more from the termini, best first. */
    const candidates = (sMin: number): Cand[] => {
      const cands: Cand[] = [];
      const ends0 = endsOf(0, sMin), ends1 = endsOf(1, sMin);
      for (const a of ends1) {
        for (const b of ends0) {
          if (!adjacent(a.ti, b.ti) || dist(a.P, b.P) > 3 * (CONNECTOR_MIN + CONNECTOR_SPAN) * k) continue;
          const cross = water.side(a.P) !== water.side(b.P);
          // each end leaves its trunk outwards or inwards, turning either way; best: short, little turning,
          // not heading into the grid
          for (const fa of [0, PI]) {
            for (const fb of [0, PI]) {
              for (const sa of [1, -1]) {
                for (const sb of [1, -1]) {
                  const ha = a.h + fa, hb = b.h + fb;
                  const hA = ha + sa * TURNOUT_ANGLE, hB = hb + sb * TURNOUT_ANGLE;
                  const pa = { x: a.P.x + dcos(hA) * CONNECTOR_AHEAD * k, y: a.P.y + dsin(hA) * CONNECTOR_AHEAD * k };
                  const pb = { x: b.P.x + dcos(hB) * CONNECTOR_AHEAD * k, y: b.P.y + dsin(hB) * CONNECTOR_AHEAD * k };
                  const bear = datan2(pb.y - pa.y, pb.x - pa.x);
                  const turn = Math.abs(radDiff(bear, hA)) + Math.abs(radDiff(hB + PI, bear));
                  const blocked = (grid.near(pa.x, pa.y) ? 1 : 0) + (grid.near(pb.x, pb.y) ? 1 : 0);
                  const score = grid.around(pb)(pa) + MAIN_RADIUS * turn + CONNECTOR_BLOCKED * blocked + (cross ? 0 : CONNECTOR_DRY);
                  cands.push({ a, b, ha, hb, sa, sb, score });
                }
              }
            }
          }
        }
      }
      return cands.sort((p, q) => p.score - q.score || p.a.ti - q.a.ti || p.a.s - q.a.s || p.b.ti - q.b.ti || p.b.s - q.b.s ||
        p.ha - q.ha || p.hb - q.hb || p.sa - q.sa || p.sb - q.sb);
    };
    /** Routes the best candidates at this radius; true once one is made. */
    const tryAll = (cands: Cand[], radius: number, small = false): boolean => {
      let tries = 0;
      const pairTries = new Map<string, number>();
      const maxTries = small ? CONNECTOR_SMALL_TRIES : CONNECTOR_TRIES, perPair = small ? CONNECTOR_SMALL_TRIES : CONNECTOR_PAIR_TRIES;
      for (const c of cands) {
        if (tries >= maxTries) break;
        const pair = `${c.a.ti}:${c.b.ti}`;
        if ((pairTries.get(pair) ?? 0) >= perPair) continue;
        const arcA = turnout(c.a.P, c.ha, c.sa), arcB = turnout(c.b.P, c.hb, c.sb);
        if (!arcA || !arcB || crossesTrack(arcA) || crossesTrack(arcB)) continue;
        const A = arcA[arcA.length - 1], B = arcB[arcB.length - 1];
        const endA = c.ha + c.sa * TURNOUT_ANGLE, endB = c.hb + c.sb * TURNOUT_ANGLE + PI;
        if (!clearAhead(A, endA) || !clearAhead(B, endB - PI)) continue;
        const mid = route(A, B, {
          radius, startHeading: endA, endHeading: endB, gridFree: 0, railFree: 0, dryGoal: true, aroundGrid: true, square: true,
          maxExpand: small ? CONNECTOR_SMALL_EXPAND : CONNECTOR_EXPAND[tries < CONNECTOR_TRIES / 2 ? 0 : 1] * k,
        });
        tries++;
        pairTries.set(pair, (pairTries.get(pair) ?? 0) + 1);
        if (!mid) continue;
        const pts = arcA.concat(mid.slice(1, -1), arcB.slice().reverse());
        if (crossesTrack(pts)) continue;
        connector = { pts, a: { trunk: c.a.ti, s: c.a.s }, b: { trunk: c.b.ti, s: c.b.s } };
        junctions[c.a.ti].push(c.a.s);
        junctions[c.b.ti].push(c.b.s);
        stampPiece(pts);
        return true;
      }
      return false;
    };
    // at the mainline radius; failing that (small cities), at the throat radius throughout, with junctions from
    // JUNCTION_STEP x k out
    if (!tryAll(candidates(CONNECTOR_MIN * k), MAIN_RADIUS) && !tryAll(candidates(JUNCTION_STEP * k), THROAT_RADIUS, true)) {
      // last resort: from a terminus (with no room for a junction out of it, or no line of its own) to a
      // junction on a line of the other terminus
      let tries = 0;
      for (const term of [1, 0]) {
        const T = termini[term];
        const near = endsOf(1 - term, JUNCTION_STEP * k).sort((p, q) => dist(p.P, T) - dist(q.P, T) || p.ti - q.ti || p.s - q.s);
        for (const b of near) {
          if (connector || tries >= CONNECTOR_SMALL_TRIES) break;
          for (const fb of [0, PI]) {
            for (const sb of [1, -1]) {
              if (connector) break;
              const hb = b.h + fb;
              const arcB = turnout(b.P, hb, sb);
              if (!arcB || crossesTrack(arcB)) continue;
              const B = arcB[arcB.length - 1], endB = hb + sb * TURNOUT_ANGLE + PI;
              if (!clearAhead(B, endB - PI)) continue;
              tries++;
              const mid = route(T, B, {
                radius: THROAT_RADIUS, endHeading: endB, gridFree: START_FREE, railFree: RAIL_FREE, dryGoal: true, aroundGrid: true, square: true,
                maxExpand: CONNECTOR_SMALL_EXPAND,
              });
              if (!mid) continue;
              const pts = mid.slice(0, -1).concat(arcB.slice().reverse());
              if (crossesTrack(pts)) continue;
              connector = { pts, a: { trunk: -1, s: 0, terminus: term }, b: { trunk: b.ti, s: b.s } };
              junctions[b.ti].push(b.s);
              stampPiece(pts);
            }
          }
        }
      }
    }
  }

  // ---- branches: each into the widest gap between line ends that takes one, off a trunk bounding it ----
  const addBranch = (): boolean => {
    const bs = pieces.map((p) => p.bearing).sort((x, y) => x - y);
    const gaps = bs.map((b, i) => ({ b, w: i + 1 < bs.length ? bs[i + 1] - b : bs[0] + 360 - b }))
      .filter((g) => g.w >= 2 * MIN_TRUNK_GAP)
      .sort((p, q) => q.w - p.w || p.b - q.b);
    for (const gap of gaps) {
      const goal = edgeTarget(gap.b + gap.w / 2);
      const bearing = bearingOf(goal);
      if (pieces.some((p) => Math.abs(degDiff(p.bearing, bearing)) < MIN_TRUNK_GAP / 2)) continue;
      // parents: trunks ending on the goal's bank of the river first (no crossing to find), then nearest in bearing
      const goalSide = water.side(goal);
      const across = (i: number): number => (water.side(trunks[i].pts[trunks[i].pts.length - 1]) === goalSide ? 0 : 1);
      const parents = trunks.map((_, i) => i)
        .sort((x, y) => across(x) - across(y) ||
          Math.abs(degDiff(trunks[x].bearing, bearing)) - Math.abs(degDiff(trunks[y].bearing, bearing)) || x - y);
      for (const ti of parents) {
        const tp = trunks[ti], L = trunkLen[ti];
        let tries = 0;
        for (let s = JUNCTION_MIN * k; s < L - THROAT_LEN * k && tries < JUNCTION_TRIES; s += JUNCTION_STEP * k) {
          if (!junctionOk(ti, s)) continue;
          const { pt: P, dir } = pointAtChainage(tp.pts, s);
          const h0 = datan2(dir.y, dir.x);
          const off = degDiff(datan2(goal.y - P.y, goal.x - P.x) / DEG, h0 / DEG);
          if (Math.abs(off) < BRANCH_ANGLE[0] || Math.abs(off) > BRANCH_ANGLE[1]) continue;
          tries++;
          const sg = off > 0 ? 1 : -1;
          const arc = turnout(P, h0, sg);
          if (!arc) continue;
          const rest = route(arc[arc.length - 1], goal, { radius: MAIN_RADIUS, startHeading: h0 + sg * TURNOUT_ANGLE, gridFree: 0, railFree: 0 });
          if (!rest) continue;
          const made: Piece = { pts: arc.concat(rest.slice(1)), terminus: tp.terminus, parent: ti, sJ: s, bearing, line: '' };
          // a turnout off a trunk curving the same way can braid with it just past the junction
          if (crossesTrack(made.pts)) continue;
          junctions[ti].push(s);
          pieces.push(made);
          junctions.push([]);
          stampPiece(made.pts);
          return true;
        }
      }
    }
    return false;
  };

  const want = Math.max(Math.min(nBranches, ends[1] - trunks.length), ends[0] - trunks.length, 0);
  for (let b = 0; b < want; b++) if (!addBranch()) break;

  return { termini, trunks, pieces, connector, junctions, underground, ends, addBranch, turnout };
}
