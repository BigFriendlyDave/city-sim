import { dist, norm, perp, polylineLength, projectToPolyline } from '../../core/geom';
import { datan2 } from '../../core/dmath';
import type { Vec2 } from '../../core/geom';
import type { Rng } from '../../core/rng';
import { heightAt } from '../terrain';
import { gridHalf } from '../courses';
import { routeCurved } from '../router';
import type { Terrain, WaterBody } from '../../model/types';
import { buffer, riverHalfAt, selfClear } from './shared';
import type { RiverContext } from './shared';
// The canal and the docks, placed in river terms: "downstream" is chainage along the main course and "the city
// bank" is the land region on the course frame's normal side.

/** Minimum canal curve radius at full size (x k), metres. */
export const CANAL_MIN_RADIUS = 150;
/** The main pound stays within this many metres of its level. */
export const CANAL_CONTOUR_TOL = 3;
/** The main pound keeps this far inside CANAL_CONTOUR_TOL of its level (the smoothed path strays a little from the routed chords). */
const CANAL_TOL_MARGIN = 0.3;
/** Flight cost: extra metres of cost per metre of climb (descent is free). */
const CANAL_CLIMB_COST = 8;
/**
 * The pound's land: this far from the main river, as fractions of the map size, and `margin` (x k) inside the map.
 * Stage 1 ran 0.17-0.47 of the map from its river and 800 m in; the band is wider here because a floor that falls
 * downstream carries a contour away from the river. If no pound exists on that land, it is relaxed once.
 */
const CANAL_V_BAND: [number, number] = [0.08, 0.6];
const CANAL_LAND_LADDER: { margin: number; v: [number, number] }[] = [
  { margin: 800, v: CANAL_V_BAND },
  { margin: 200, v: [0.03, 0.9] },
];
/** On a short course the start strip is the land within this chainage (x k) of its most upstream cell. */
const CANAL_START_STRIP = 300;
/** The pound may end anywhere within this chainage (x k) above the goal chainage; the lock flight carries on from there. */
const CANAL_GOAL_SPAN = 2000;
/** The pound starts at least this far (x k) of main-course chainage above its goal. */
const CANAL_MIN_SPAN = 7000;
/** The canal's bank is read this far (x k) off the main course on its city side, clear of the meander belt. */
const CANAL_BANK_PROBE = 1500;
/** The pound ends this fraction of the map size upstream of the junction; the flight carries on down to it (stage 1: 0.02). */
const CANAL_GOAL_BACK = 0.02;
/** The junction lies this far (x k) down the main course from the centre (spec 1.5-3 km, with a margin). */
const CANAL_JUNCTION_S: [number, number] = [1700, 2800];
/** The junction is the river vertex furthest towards the city bank within this chainage of the target (m). */
const CANAL_JUNCTION_WINDOW = 150;
/** The flight stays this far (beyond the river's half width) from the river until within CANAL_ARRIVAL of the junction, metres. */
const CANAL_BANK_CLEARANCE = 40;
const CANAL_ARRIVAL = 300;
/** Levels tried, as offsets from the median height of the pound's land; widths tried as multiples of CANAL_CONTOUR_TOL. */
const CANAL_LEVEL_OFFSETS = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1, 1.5, -1.5, 2, -2, 3, -3, 4, -4, 6, -6];
const CANAL_BAND_LADDER = [1, 1.5, 2, 3, 5, 8, Infinity];
/** Levels also tried from the goal strip's heights: its 1/n .. (n-1)/n quantiles. */
const CANAL_GOAL_LEVELS = 10;
/** Feasible levels routed (largest connected area first) per band; the median-length clean route among them is kept. */
const CANAL_LEVELS_TRIED = 6;
/** Safety cap on the states a pound search expands. */
const POUND_MAX_EXPAND = 200_000;
/** Two passes of the canal keep at least this far apart (centre to centre), metres. */
const CANAL_SELF_GAP = 70;
/** Failed lock flights before the straight-flight fallback (each failure is a full router search). */
const CANAL_FLIGHT_FAIL_LIMIT = 2;
/** Failed lock flights over the whole canal search (every land rung and band), after which it stops: on a cramped map they recur. */
const CANAL_FLIGHT_FAIL_TOTAL = 3;
/** The same on small maps, where a failed flight more often means no canal fits at all. */
const CANAL_FLIGHT_FAIL_TOTAL_SMALL = 2;
/** Expansion cap of one lock-flight search at full size; scaled by k^2 (the area it covers), at least a tenth. */
const FLIGHT_MAX_EXPAND = 150_000;
/** Levels per band whose cells join but whose curved pound fails, before the band is given up (each is a full search). */
const CANAL_POUND_FAIL_LIMIT = 2;
/**
 * The city-bank tributary comes down to the river across the canal's bank, so the canal keeps out of a corridor
 * about its course: the course's half width plus this gap (x k), metres. Its junction is held this far upstream of
 * where that corridor comes within CANAL_TRIB_NEAR (x k) of the main course.
 */
const CANAL_TRIB_GAP = 300;
const CANAL_TRIB_NEAR = 1500;
/** The pound's goal cells lie within this (x k) of the junction, so the lock flight down to it stays short. */
const CANAL_GOAL_REACH = 2500;
/** Smallest routing step on small maps, metres. */
const CANAL_MIN_STEP = 62;
/** Cell of the height grid used to find a feasible level, metres. */
const GRID = 50;
/** Spacing at which a route segment is checked against the terrain, metres. */
const CANAL_SAMPLE = 20;

/** Pittsburgh-like link canal: each end lies this far (x k) above the confluence along its own river, metres. */
const LINK_END_S: [number, number] = [2000, 5000];
/** A pound end cell lies within this (x k) of its own river's end window, and at least twice as far from the other's. */
const LINK_END_REACH = 2500;
/** A link canal is at least this long (x k), metres. */
const LINK_MIN_LENGTH = 1500;
/** The link keeps this far (x k) beyond the grid's half-diagonal from the nominal centre, metres. */
const LINK_GRID_CLEAR = 400;
/** The link's pound land lies within this (x k) of the confluence, metres. */
const LINK_LAND_R = 7000;
/** The link's pound keeps this far (x k) from a river centreline, metres. */
const LINK_RIVER_CLEAR = 250;
/** Bands tried for a link, as multiples of CANAL_CONTOUR_TOL (no unlimited band: a link either holds a contour or is not made). */
const LINK_BAND_LADDER = [1, 1.5, 2, 3];
/** Link pound levels tried: the 1/m .. (m-1)/m points of the height range both end strips share. */
const LINK_LEVELS = 16;
/** A link's pound is routed this much inside its band: it crosses steeper ground than a contour canal, where the router's samples miss more. */
const LINK_TOL_MARGIN = 0.3;

/** Docks need the river to run this close to its valley's direction (cosine) where they meet it. */
const DOCK_MIN_COS = 0.85;
/** Dock window: this share of the main course's length below the centre (stage 1: x 5-32% of the map from the mouth end). */
const DOCK_WINDOW: [number, number] = [0.05, 0.32];

/**
 * The canal's junction: on 'river' CANAL_JUNCTION_S (x k) below the centre's chainage, the vertex furthest
 * towards the city bank (by the course frame) within CANAL_JUNCTION_WINDOW of the target, so the flight meets
 * the city bank. Returns its index in ctx.riverPts.
 */
export function canalJunction(ctx: RiverContext, rng: Rng, avoid: CanalAvoid[] = []): number {
  let sT = Math.min(ctx.course.length - 1000 * ctx.k, ctx.centreS + rng.range(CANAL_JUNCTION_S[0], CANAL_JUNCTION_S[1]) * ctx.k);
  // upstream of where a tributary corridor nears the river (the canal never crosses one); the chainage rule gives way
  for (const a of avoid) {
    let sNear = Infinity;
    for (const p of a.pts) {
      const pr = ctx.course.project(p);
      if (Math.abs(pr.d) <= CANAL_TRIB_NEAR * ctx.k) sNear = Math.min(sNear, pr.s);
    }
    if (sNear < Infinity) sT = Math.min(sT, sNear - a.halfWidth - CANAL_TRIB_GAP * ctx.k);
  }
  let best = 0, bestScore = Infinity;
  for (let i = 0; i < ctx.riverPts.length; i++) {
    const pr = ctx.course.project(ctx.riverPts[i]);
    const off = Math.abs(pr.s - sT);
    const score = off <= CANAL_JUNCTION_WINDOW ? -pr.d : 1e9 + off;
    if (score < bestScore) { bestScore = score; best = i; }
  }
  return best;
}

/** The land region on the city side of the main course at chainage s (read clear of the meander belt). */
export function canalBank(ctx: RiverContext, s: number): number {
  const p = ctx.course.pointAt(s), nrm = ctx.course.normalAt(s);
  for (const f of [1, 1.5, 0.7, 2]) {
    const q = { x: p.x + nrm.x * CANAL_BANK_PROBE * ctx.k * f, y: p.y + nrm.y * CANAL_BANK_PROBE * ctx.k * f };
    if (q.x >= 0 && q.y >= 0 && q.x <= ctx.size && q.y <= ctx.size) return ctx.region(q);
  }
  return 0;
}

/**
 * Route the canal (upper end first, ending on the junction): a main pound that stays within CANAL_CONTOUR_TOL
 * of one level across the junction's bank region, between the bands CANAL_V_* from the river, from the upstream
 * start strip down to the goal strip just above the junction; then a curved lock flight from the pound's end,
 * on the same heading, down to the junction.
 */
export function routeCanal(t: Terrain, ctx: RiverContext, junction: Vec2, avoid: CanalAvoid[] = []): CanalRoute | null {
  const blocked = blockedCells(ctx, avoid);
  const budget: FlightBudget = { fails: 0, dead: new Set() };
  // The tolerance first on each rung of land in turn; then the wider bands, where the narrowest found wins (the
  // stricter land on a tie). The unlimited band (and the straight flight) is only for the last rung.
  const last = CANAL_LAND_LADDER.length - 1;
  for (const landOpts of CANAL_LAND_LADDER) {
    const r = routeCanalOn(t, ctx, junction, blocked, budget, landOpts, [1], false);
    if (r) return r;
  }
  let best: CanalRoute | null = null;
  for (let i = 0; i <= last; i++) {
    const mults = CANAL_BAND_LADDER.slice(1).filter((m) => (m !== Infinity || i === last) && (!best || CANAL_CONTOUR_TOL * m < best.pound.band));
    if (!mults.length) break;
    const r = routeCanalOn(t, ctx, junction, blocked, budget, CANAL_LAND_LADDER[i], mults, i === last);
    if (r && (!best || r.pound.band < best.pound.band)) best = r;
  }
  return best;
}

/**
 * The vertices where a link canal may end on a river: LINK_END_S (x k) upstream of chainage `ref` (the confluence)
 * along a centreline with chainages `cum`. Never vertex 0, the river's map-edge end (a node of its own).
 */
export function linkEndWindow(cum: number[], ref: number, k: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < cum.length; i++) {
    const u = ref - cum[i];
    if (u >= LINK_END_S[0] * k && u <= LINK_END_S[1] * k) out.push(i);
  }
  return out;
}

/** The two upstream rivers of a Pittsburgh-like city: A's centreline ('river'), B's ('river-b'), A's chainage at the confluence and the nominal centre. */
export interface LinkEnds { a: Vec2[]; b: Vec2[]; splitS: number; anchor: Vec2 }
/** A link canal from the vertex `a[aIdx]` to the vertex `b[bIdx]`. */
export interface LinkRoute extends CanalRoute { aIdx: number; bIdx: number }

/**
 * A Pittsburgh-like link canal across the wedge (region 0) between the two upstream rivers: a lock flight up from
 * river A, a pound that holds a contour round the spur's nose upstream of the grid, and a lock flight down into
 * river B. Each end lies LINK_END_S (x k) above the confluence along its river. Null when no link holds a band
 * within LINK_BAND_LADDER.
 */
export function routeLinkCanal(t: Terrain, ctx: RiverContext, ends: LinkEnds, avoid: CanalAvoid[] = []): LinkRoute | null {
  const { size, k } = ctx;
  const blocked = blockedCells(ctx, avoid);
  // the grid's clearance disc, by cell, a cell's width wider so no point of a pound or flight comes inside it
  const clearR = gridHalf(size).r + LINK_GRID_CLEAR * k;
  {
    const nb = Math.max(1, Math.ceil(size / GRID));
    for (let c = 0; c < nb * nb; c++) if (dist(cellCentre(nb, c), ends.anchor) < clearR + GRID) blocked[c] = 1;
  }
  const budget: FlightBudget = { fails: 0, dead: new Set() };
  const cum = (pts: Vec2[]): number[] => { const c = [0]; for (let i = 1; i < pts.length; i++) c.push(c[i - 1] + dist(pts[i - 1], pts[i])); return c; };
  const cA = cum(ends.a), cB = cum(ends.b), LB = cB[cB.length - 1];
  const aW = linkEndWindow(cA, ends.splitS, k), bW = linkEndWindow(cB, LB, k);
  if (aW.length < 2 || bW.length < 2) return null;
  const aPts = aW.map((i) => ends.a[i]), bPts = bW.map((i) => ends.b[i]);
  const conf = ends.b[ends.b.length - 1];
  const n = Math.max(1, Math.ceil(size / GRID));
  const maxHalf = Math.max(...ctx.riverWidth) / 2;
  const nearRiver = (p: Vec2): boolean => ctx.riverDist(p) < maxHalf + CANAL_BANK_CLEARANCE;
  const flights = new Map<string, (top: Vec2, heading: number) => Vec2[] | null>();
  const flightTo = (tag: string, j: Vec2): ((top: Vec2, heading: number) => Vec2[] | null) => {
    let f = flights.get(tag);
    if (!f) { f = makeFlight(t, ctx, blocked, j, 0, nearRiver); flights.set(tag, f); }
    return f;
  };
  const nearestOf = (pts: Vec2[], win: number[], q: Vec2): number => {
    let best = win[0];
    for (const i of win) if (dist(pts[i], q) < dist(pts[best], q)) best = i;
    return best;
  };
  const finish = (pound: Vec2[]): Finished<{ aIdx: number; bIdx: number }> | null => {
    const p0 = pound[0], p1 = pound[pound.length - 1];
    const ia = nearestOf(ends.a, aW, p0), ib = nearestOf(ends.b, bW, p1);
    const fa = budgeted(budget, `a${ia}:`, flightTo(`a${ia}`, ends.a[ia]), p0, endHeading(pound.slice().reverse()));
    if (!fa) return null;
    const fb = budgeted(budget, `b${ib}:`, flightTo(`b${ib}`, ends.b[ib]), p1, endHeading(pound));
    if (!fb) return null;
    const up = fa.slice().reverse();
    const pts = up.concat(pound.slice(1), fb.slice(1));
    return { pts, start: polylineLength(up), extra: { aIdx: ia, bIdx: ib } };
  };

  for (const landOpts of CANAL_LAND_LADDER) {
    const margin = landOpts.margin * k;
    const H = new Float64Array(n * n).fill(NaN);
    const isStart = new Uint8Array(n * n), isGoal = new Uint8Array(n * n);
    const land: number[] = [];
    for (let c = 0; c < n * n; c++) {
      const p = cellCentre(n, c);
      if (p.x < margin || p.y < margin || p.x > size - margin || p.y > size - margin || blocked[c]) continue;
      if (dist(p, conf) > LINK_LAND_R * k) continue;
      if (ctx.region(p) !== 0 || ctx.riverDist(p) < LINK_RIVER_CLEAR * k) continue;
      H[c] = heightAt(t, p.x, p.y);
      land.push(c);
      const dA = projectToPolyline(aPts, p).dist, dB = projectToPolyline(bPts, p).dist;
      if (dA <= LINK_END_REACH * k && 2 * dA <= dB) isStart[c] = 1;
      if (dB <= LINK_END_REACH * k && 2 * dB <= dA) isGoal[c] = 1;
    }
    if (!land.some((c) => isStart[c]) || !land.some((c) => isGoal[c])) continue;
    const base = { n, H, land, isStart, isGoal };
    // levels: the heights both end strips share (their overlap's 1/m .. (m-1)/m quantiles), nearest the middle first
    const hs = (f: Uint8Array): number[] => land.filter((c) => f[c]).map((c) => H[c]).sort((x, y) => x - y);
    const hS = hs(isStart), hG = hs(isGoal);
    const lo = Math.max(hS[0], hG[0]), hi = Math.min(hS[hS.length - 1], hG[hG.length - 1]);
    if (lo > hi) continue;
    const levels: number[] = [];
    for (let q = 1; q < LINK_LEVELS; q++) levels.push(lo + ((hi - lo) * q) / LINK_LEVELS);
    const { route } = searchPounds(t, ctx, { ...base, levels, median: (lo + hi) / 2 }, budget, LINK_BAND_LADDER, LINK_MIN_LENGTH * k, finish, LINK_TOL_MARGIN);
    if (route?.extra) return { pts: route.pts, pound: route.pound, ...route.extra };
  }
  return null;
}

/** A canal: its points and main pound; `pound.start` is the chainage along `pts` where the pound begins (0 unless a flight comes before it). */
export interface CanalRoute { pts: Vec2[]; pound: { start: number; length: number; band: number } }
/** A course the canal keeps clear of: its points and half width. */
export interface CanalAvoid { pts: Vec2[]; halfWidth: number }
/** Lock flights that failed in one canal search: how many, and their starts (cell and heading) so none is retried. */
interface FlightBudget { fails: number; dead: Set<string> }

/** Cells (GRID) within an avoided course's half width plus CANAL_TRIB_GAP (x k) of its line. */
function blockedCells(ctx: RiverContext, avoid: CanalAvoid[]): Uint8Array {
  const n = Math.max(1, Math.ceil(ctx.size / GRID));
  const out = new Uint8Array(n * n);
  for (const a of avoid) {
    const r = a.halfWidth + CANAL_TRIB_GAP * ctx.k;
    const rc = Math.ceil(r / GRID) + 1;
    for (let i = 1; i < a.pts.length; i++) {
      const p0 = a.pts[i - 1], p1 = a.pts[i];
      const m = Math.max(1, Math.ceil(dist(p0, p1) / (GRID / 2)));
      for (let j = 0; j <= m; j++) {
        const q = { x: p0.x + ((p1.x - p0.x) * j) / m, y: p0.y + ((p1.y - p0.y) * j) / m };
        const cx = Math.floor(q.x / GRID), cy = Math.floor(q.y / GRID);
        for (let y = Math.max(0, cy - rc); y <= Math.min(n - 1, cy + rc); y++) {
          for (let x = Math.max(0, cx - rc); x <= Math.min(n - 1, cx + rc); x++) {
            const dx = x * GRID + GRID / 2 - q.x, dy = y * GRID + GRID / 2 - q.y;
            if (dx * dx + dy * dy <= r * r) out[y * n + x] = 1;
          }
        }
      }
    }
  }
  return out;
}

/** A pound's land on the GRID lattice: heights (NaN off the land), the land's cells, its start and goal strips and the levels tried. */
interface PoundLand { n: number; H: Float64Array; land: number[]; isStart: Uint8Array; isGoal: Uint8Array; levels: number[]; median: number }
/** A canal made from a pound: its points, the chainage along them where the pound begins, and what the caller adds. */
interface Finished<X = undefined> { pts: Vec2[]; start: number; extra?: X }

const cellCentre = (n: number, c: number): Vec2 => ({ x: (c % n) * GRID + GRID / 2, y: Math.floor(c / n) * GRID + GRID / 2 });
const cellIndex = (n: number, q: Vec2): number => {
  const i = Math.floor(q.x / GRID), j = Math.floor(q.y / GRID);
  return i < 0 || j < 0 || i >= n || j >= n ? -1 : j * n + i;
};
const routeStep = (k: number): number => (k < 1 ? Math.max(CANAL_MIN_STEP, 100 * k) : 100);
const endHeading = (p: Vec2[]): number => {
  const e = p[p.length - 1];
  let i = p.length - 2;
  while (i > 0 && dist(p[i], e) < 3) i--;
  return datan2(e.y - p[i].y, e.x - p[i].x);
};

/** Levels tried: about the land's median (stage 1), then the goal strip's own heights. */
function landLevels(L: Omit<PoundLand, 'levels' | 'median'>): { levels: number[]; median: number } {
  const sorted = L.land.map((c) => L.H[c]).sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const goalH = L.land.filter((c) => L.isGoal[c]).map((c) => L.H[c]).sort((x, y) => x - y);
  const levels = CANAL_LEVEL_OFFSETS.map((dl) => median + dl);
  for (let q = 1; q < CANAL_GOAL_LEVELS; q++) if (goalH.length) levels.push(goalH[Math.floor((q * goalH.length) / CANAL_GOAL_LEVELS)]);
  return { levels, median };
}

/**
 * A curved lock flight from a pound end down to `junction`: on region `bank`, inside the map, clear of the river
 * until within CANAL_ARRIVAL of the junction, out of the blocked cells; climbing costs CANAL_CLIMB_COST. Cells no
 * flight could cross are flood-filled from the junction first, so a pound end outside them is not searched.
 * `nearRiver(p)` says whether p is too close to a river for a flight.
 */
function makeFlight(t: Terrain, ctx: RiverContext, blocked: Uint8Array, junction: Vec2, bank: number, nearRiver: (p: Vec2) => boolean): (top: Vec2, heading: number) => Vec2[] | null {
  const { size, k } = ctx;
  const n = Math.max(1, Math.ceil(size / GRID));
  const reach = new Uint8Array(n * n);
  const jc = Math.min(n - 1, Math.floor(junction.y / GRID)) * n + Math.min(n - 1, Math.floor(junction.x / GRID));
  const passable = (c: number): boolean => {
    if (blocked[c]) return false;
    const p = cellCentre(n, c);
    if (p.x < 100 || p.y < 100 || p.x > size - 100 || p.y > size - 100) return false;
    return ctx.region(p) === bank || dist(p, junction) <= CANAL_ARRIVAL;
  };
  const queue = [jc];
  reach[jc] = 1;
  for (let h = 0; h < queue.length; h++) {
    const c = queue[h], x = c % n, y = (c - x) / n;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const nx = x + dx, ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
      const d = ny * n + nx;
      if (!reach[d] && passable(d)) { reach[d] = 1; queue.push(d); }
    }
  }
  const reachable = (q: Vec2): boolean => reach[Math.min(n - 1, Math.floor(q.y / GRID)) * n + Math.min(n - 1, Math.floor(q.x / GRID))] === 1;
  return (top, heading) => !reachable(top) ? null : routeCurved(top, junction, {
    minRadius: CANAL_MIN_RADIUS * k, step: routeStep(k), startHeading: heading, maxExpand: Math.round(FLIGHT_MAX_EXPAND * Math.max(0.1, k * k)),
    cost(a, b) {
      const l = dist(a, b);
      const m = Math.max(1, Math.ceil(l / CANAL_SAMPLE));
      let climb = 0;
      let prev = heightAt(t, a.x, a.y);
      for (let i = 0; i <= m; i++) {
        const p = { x: a.x + ((b.x - a.x) * i) / m, y: a.y + ((b.y - a.y) * i) / m };
        if (p.x < 100 || p.y < 100 || p.x > size - 100 || p.y > size - 100) return Infinity;
        const arriving = dist(p, junction) <= CANAL_ARRIVAL;
        if (!arriving) {
          if (nearRiver(p)) return Infinity;
          if (ctx.region(p) !== bank) return Infinity;
        }
        if (blocked[Math.floor(p.y / GRID) * n + Math.floor(p.x / GRID)]) return Infinity;
        const h = heightAt(t, p.x, p.y);
        if (h > prev) climb += h - prev;
        prev = h;
      }
      return l + CANAL_CLIMB_COST * climb;
    },
  });
}

/**
 * Search the bands from the tolerance up: on each, the levels whose cells join a start to a goal cell (largest
 * connected area first), a curved pound at each, then `finish` (the lock flights). The canal stays within the
 * narrowest band that gives a clean route (every pass clear of the rest, at least `minLen` long); among a band's
 * clean routes the median by length is taken. `finish` returns null when a flight fails; it does its own
 * FlightBudget accounting, and the search stops once `budget.fails` reaches the total. `routeMargin` is taken off
 * the band the pound is routed in (not the band reported).
 */
function searchPounds<X = undefined>(t: Terrain, ctx: RiverContext, L: PoundLand, budget: FlightBudget, mults: number[], minLen: number, finish: (pound: Vec2[]) => Finished<X> | null, routeMargin = 0): { route: (CanalRoute & { extra?: X }) | null; firstPound: Vec2[] | null } {
  const { k } = ctx;
  const { n, H, land, isStart, isGoal, levels, median } = L;
  const R = CANAL_MIN_RADIUS * k;
  const step = routeStep(k);
  const at = (c: number): Vec2 => cellCentre(n, c);
  const inLand = (c: number): boolean => H[c] === H[c];
  const cellOf = (q: Vec2): number => cellIndex(n, q);

  /** Start and goal cells joined within |h - level| <= band (nearest the level first), or null. */
  const joined = (level: number, band: number): { start: Vec2; goal: Vec2; size: number; heuristic: (p: Vec2) => number } | null => {
    const ok = (c: number): boolean => inLand(c) && Math.abs(H[c] - level) <= band;
    const seen = new Uint8Array(n * n);
    const stack: number[] = [];
    for (const c of land) if (isStart[c] && ok(c)) { seen[c] = 1; stack.push(c); }
    let count = 0;
    while (stack.length) {
      const c = stack.pop()!;
      count++;
      const i = c % n, j = (c - i) / n;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= n || nj >= n) continue;
        const m = nj * n + ni;
        if (!seen[m] && ok(m)) { seen[m] = 1; stack.push(m); }
      }
    }
    const best = (cells: number[]): number | null =>
      cells.reduce<number | null>((b, c) => (b === null || Math.abs(H[c] - level) < Math.abs(H[b] - level) || (Math.abs(H[c] - level) === Math.abs(H[b] - level) && c < b) ? c : b), null);
    const goal = best(land.filter((c) => isGoal[c] && seen[c]));
    const start = best(land.filter((c) => isStart[c] && seen[c]));
    if (goal === null || start === null) return null;
    /** Remaining distance to the goal through the band's cells (octile steps, Dial's buckets in units of 0.1 cell). */
    const heuristic = (): ((p: Vec2) => number) => {
      const INF = 1e9;
      const d = new Float64Array(n * n).fill(INF);
      const buckets: number[][] = [];
      const put = (c: number, v: number): void => { d[c] = v; (buckets[v] ??= []).push(c); };
      put(goal, 0);
      for (let v = 0; v < buckets.length; v++) {
        for (const c of buckets[v] ?? []) {
          if (d[c] !== v) continue;
          const i = c % n, j = (c - i) / n;
          for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
            const ni = i + di, nj = j + dj;
            if ((!di && !dj) || ni < 0 || nj < 0 || ni >= n || nj >= n) continue;
            const m = nj * n + ni;
            const w = v + (di && dj ? 14 : 10);
            if (ok(m) && w < d[m]) put(m, w);
          }
        }
      }
      // cells are centre-snapped: take off a cell's diagonal so the estimate stays below the true remaining distance
      return (q) => {
        const c = cellOf(q);
        if (c < 0) return 0;
        const v = d[c];
        return v >= INF ? 0 : Math.max(0, (v * GRID) / 10 - 1.5 * GRID);
      };
    };
    return { start: at(start), goal: at(goal), size: count, heuristic: ((): ((p: Vec2) => number) => { let h: ((p: Vec2) => number) | null = null; return (q) => (h ??= heuristic())(q); })() };
  };

  /** The pound: the shortest curved route on the pound's land that stays within `band` of the start's level. */
  const poundFrom = (start: Vec2, goal: Vec2, band: number, heuristic: (p: Vec2) => number): Vec2[] | null => {
    const level = heightAt(t, start.x, start.y);
    return routeCurved(start, goal, {
      minRadius: R, step, heuristic,
      // the band heuristic keeps successful searches far below this cap; it only stops a hopeless one
      maxExpand: POUND_MAX_EXPAND,
      cost(a, b) {
        const l = dist(a, b);
        const m = Math.max(1, Math.ceil(l / CANAL_SAMPLE));
        for (let i = 0; i <= m; i++) {
          const x = a.x + ((b.x - a.x) * i) / m, y = a.y + ((b.y - a.y) * i) / m;
          const c = cellOf({ x, y });
          if (c < 0 || !inLand(c)) return Infinity;
          if (Math.abs(heightAt(t, x, y) - level) > band) return Infinity;
        }
        return l;
      },
    });
  };

  let firstPound: Vec2[] | null = null;
  let flightFails = 0;
  bands: for (const mult of mults) {
    const band = mult === Infinity ? 1e9 : CANAL_CONTOUR_TOL * mult - (mult === 1 ? CANAL_TOL_MARGIN : 0);
    const found: { start: Vec2; goal: Vec2; size: number; heuristic: (p: Vec2) => number; dl: number }[] = [];
    for (const lv of levels) {
      const j = joined(lv, band);
      if (j) found.push({ ...j, dl: lv - median });
    }
    found.sort((p, q) => q.size - p.size || Math.abs(p.dl) - Math.abs(q.dl) || p.dl - q.dl);
    const clean: { canal: Vec2[]; len: number; poundLen: number; start: number; idx: number; extra?: X }[] = [];
    let poundFails = 0;
    for (const f of found.slice(0, CANAL_LEVELS_TRIED)) {
      const pound = poundFrom(f.start, f.goal, band - routeMargin, f.heuristic);
      if (!pound) {
        // a level the cells join but no curved route holds is costly to find out: a few per band, then wider
        // (with a clean route already in hand, the levels left are not tried: it is picked from those found)
        if (++poundFails >= CANAL_POUND_FAIL_LIMIT) { if (clean.length) break; continue bands; }
        continue;
      }
      firstPound = firstPound ?? pound;
      if (budget.fails >= (k < 1 ? CANAL_FLIGHT_FAIL_TOTAL_SMALL : CANAL_FLIGHT_FAIL_TOTAL)) break bands;
      const done = finish(pound);
      if (!done) {
        // a junction no flight reaches fails every try (each a full router search): give up early for the fallback
        if (++flightFails >= CANAL_FLIGHT_FAIL_LIMIT && !clean.length) break bands;
        continue;
      }
      const len = polylineLength(done.pts);
      if (len >= minLen && selfClear(done.pts, CANAL_SELF_GAP)) clean.push({ canal: done.pts, len, poundLen: polylineLength(pound), start: done.start, idx: clean.length, extra: done.extra });
    }
    clean.sort((a, b) => a.len - b.len || a.idx - b.idx);
    if (clean.length) {
      const pick = clean[clean.length >> 1];
      const route: CanalRoute & { extra?: X } = { pts: pick.canal, pound: { start: pick.start, length: pick.poundLen, band } };
      if (pick.extra !== undefined) route.extra = pick.extra;
      return { route, firstPound };
    }
  }
  return { route: null, firstPound };
}

/** One lock flight through the budget: a start (cell and heading) that failed before is not retried. */
function budgeted(budget: FlightBudget, tag: string, fly: (top: Vec2, heading: number) => Vec2[] | null, top: Vec2, heading: number): Vec2[] | null {
  const key = `${tag}${Math.floor(top.x / GRID)},${Math.floor(top.y / GRID)},${Math.round(heading * 8)}`;
  if (budget.dead.has(key)) return null;
  const flight = fly(top, heading);
  if (!flight) { budget.dead.add(key); budget.fails++; }
  return flight;
}

function routeCanalOn(t: Terrain, ctx: RiverContext, junction: Vec2, blocked: Uint8Array, budget: FlightBudget, landOpts: { margin: number; v: [number, number] }, mults: number[], last: boolean): CanalRoute | null {
  const { size, k } = ctx;
  const step = routeStep(k);
  // the junction's bank: the city side of the main course there, read clear of the meander belt
  const sJ = ctx.course.project(junction).s;
  const bank = canalBank(ctx, sJ);
  const sGoal = sJ - CANAL_GOAL_BACK * size;

  // Height grid over the pound's land: map cells on the bank, CANAL_V_BAND from the river, between the start and
  // goal chainages. A level is feasible within a band when the cells of that band join a start to a goal cell.
  const n = Math.max(1, Math.ceil(size / GRID));
  const H = new Float64Array(n * n).fill(NaN);
  const isStart = new Uint8Array(n * n), isGoal = new Uint8Array(n * n);
  const land: number[] = [];
  const sOf = new Float64Array(n * n);
  const margin = landOpts.margin * k; // stage 1 kept the pound 800 m (x k) inside the map
  for (let c = 0; c < n * n; c++) {
    const p = cellCentre(n, c);
    if (p.x < margin || p.y < margin || p.x > size - margin || p.y > size - margin || blocked[c]) continue;
    const v = ctx.riverDist(p) / size;
    if (v < landOpts.v[0] || v > landOpts.v[1] || ctx.region(p) !== bank) continue;
    const s = ctx.course.project(p).s;
    if (s > sGoal + GRID) continue;
    H[c] = heightAt(t, p.x, p.y);
    sOf[c] = s;
    land.push(c);
  }
  if (!land.length) return null;
  // the start strip is the upstream end of the land (its least chainage); the goal strip is the land just above sGoal
  let sMin = Infinity;
  for (const c of land) if (sOf[c] < sMin) sMin = sOf[c];
  // start: any land at least CANAL_MIN_SPAN (x k) above the goal; on a short course, the upstream end of the land
  const sStartMax = Math.max(sGoal - CANAL_MIN_SPAN * k, sMin + CANAL_START_STRIP * k);
  for (const c of land) {
    if (sOf[c] <= sStartMax) isStart[c] = 1;
    if (sOf[c] >= sGoal - CANAL_GOAL_SPAN * k && dist(cellCentre(n, c), junction) <= CANAL_GOAL_REACH * k) isGoal[c] = 1;
  }
  const base = { n, H, land, isStart, isGoal };
  const L: PoundLand = { ...base, ...landLevels(base) };

  const maxHalf = Math.max(...ctx.riverWidth) / 2;
  // the exact half width (a projection on the whole river) only where the widest one could matter
  const nearRiver = (p: Vec2): boolean => {
    const dr = ctx.riverDist(p);
    return dr < maxHalf + CANAL_BANK_CLEARANCE && dr < riverHalfAt(ctx, p) + CANAL_BANK_CLEARANCE;
  };
  const fly = makeFlight(t, ctx, blocked, junction, bank, nearRiver);
  const { route, firstPound } = searchPounds(t, ctx, L, budget, mults, 0, (pound) => {
    const flight = budgeted(budget, '', fly, pound[pound.length - 1], endHeading(pound));
    return flight ? { pts: pound.concat(flight.slice(1)), start: 0 } : null;
  });
  if (route) return route;
  // a small map with no clean route has no canal (the straight flight would cross what the router kept clear of)
  if (!firstPound || !last || k < 1) return null;
  // nothing clean: the first pound with a straight flight (it can break the radius, but never the network)
  const top = firstPound[firstPound.length - 1];
  const legs = Math.max(2, Math.ceil(dist(top, junction) / step));
  const pts = firstPound.concat(Array.from({ length: legs }, (_, i) => ({ x: top.x + ((junction.x - top.x) * (i + 1)) / legs, y: top.y + ((junction.y - top.y) * (i + 1)) / legs })));
  return { pts, pound: { start: 0, length: polylineLength(firstPound), band: Infinity } };
}

/**
 * Docks: rectangular basins cut square to the bank on the city side of 'river', where the river runs within
 * DOCK_MIN_COS of its valley's direction, at DOCK_WINDOW of the main course's length below the centre. A position
 * qualifies if the whole basin (at its largest) stays on one bank and clear of the river's other bends.
 */
export function placeDocks(ctx: RiverContext, rng: Rng, avoid: CanalAvoid[] = []): WaterBody[] {
  const { riverPts: pts, k, course } = ctx;
  // the tributaries' corridors: a basin is never cut where one comes down to the river
  const blocked = blockedCells(ctx, avoid);
  const gn = Math.max(1, Math.ceil(ctx.size / GRID));
  const isBlocked = (q: Vec2): boolean => blocked[Math.floor(q.y / GRID) * gn + Math.floor(q.x / GRID)] === 1;
  const nDock = rng.int(2, 4);
  const dk = Math.max(k, 0.4);
  const window0 = ctx.centreS + DOCK_WINDOW[0] * course.length, window1 = ctx.centreS + DOCK_WINDOW[1] * course.length;
  const dockGap = Math.min(700 * k, (window1 - window0) / (nDock + 1));
  const maxLen = 600 * dk, maxWid = 140 * dk;
  const rcum: number[] = [0];
  for (let i = 1; i < pts.length; i++) rcum.push(rcum[i - 1] + dist(pts[i - 1], pts[i]));
  /** At vertex i: the basin's mouth point and its direction (square to the bank, towards the city side), or null. */
  const mouth = (i: number): { start: Vec2; dir: Vec2 } | null => {
    if (i < 4 || i > pts.length - 5) return null;
    const a = pts[i - 4], b = pts[i + 4];
    const tdir = norm({ x: b.x - a.x, y: b.y - a.y });
    const pr = course.project(pts[i]);
    if (pr.s < window0 || pr.s > window1) return null;
    const ct = course.tangentAt(pr.s), cn = course.normalAt(pr.s);
    if (tdir.x * ct.x + tdir.y * ct.y < DOCK_MIN_COS) return null;
    let dir = perp(tdir);
    if (dir.x * cn.x + dir.y * cn.y < 0) dir = { x: -dir.x, y: -dir.y };
    const half = ctx.riverWidth[i] / 2;
    const start = { x: pts[i].x + dir.x * (half - 40), y: pts[i].y + dir.y * (half - 40) };
    const bankRegion = ctx.region({ x: pts[i].x + dir.x * (half + 60), y: pts[i].y + dir.y * (half + 60) });
    for (let d = 100; d <= maxLen + 25; d += 25) {
      const off = Math.min(d, maxLen);
      const q = { x: start.x + dir.x * off, y: start.y + dir.y * off };
      if (q.x < 0 || q.y < 0 || q.x > ctx.size || q.y > ctx.size) return null;
      // this bank must stay the nearest part of the river along the basin
      const need = Math.min(0.8 * dist(pts[i], q), half + maxWid / 2 + 20);
      if (ctx.region(q) !== bankRegion || ctx.riverDist(q) < need) return null;
      const side = perp(dir);
      for (const f of [-0.5, 0, 0.5]) if (isBlocked({ x: q.x + side.x * maxWid * f, y: q.y + side.y * maxWid * f })) return null;
    }
    return { start, dir };
  };
  const valid: number[] = [];
  for (let i = 0; i < pts.length; i++) if (mouth(i)) valid.push(i);
  const chosen: number[] = [];
  for (let tries = 0; chosen.length < nDock && tries < 200 && valid.length; tries++) {
    const i = rng.pick(valid);
    if (chosen.every((o) => Math.abs(rcum[o] - rcum[i]) >= dockGap)) chosen.push(i);
  }
  // fallback: greedy over the valid positions with the spacing relaxed
  for (let gap = dockGap / 2; chosen.length < nDock && gap >= 25; gap /= 2) {
    for (const i of valid) {
      if (chosen.length >= nDock) break;
      if (chosen.every((o) => Math.abs(rcum[o] - rcum[i]) >= gap)) chosen.push(i);
    }
  }
  chosen.sort((a, b) => a - b);
  return chosen.map((i, idx) => {
    const len = rng.range(300, 600) * dk;
    const wid = rng.range(80, 140) * dk;
    const { start, dir } = mouth(i)!;
    const cl = [start, { x: start.x + dir.x * len, y: start.y + dir.y * len }];
    return { id: `dock-${idx}`, kind: 'dock' as const, centreline: cl, width: [wid, wid], polygon: buffer(cl, [wid, wid]) };
  });
}
