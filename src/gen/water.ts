import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import { norm, perp, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import { datan2, dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';
import { heightAt } from './terrain';
import { buildNorthSide, buildRiverSide } from './riverside';
import { floorLevelAt, makeRiverFrame } from './riverframe';
import type { RiverFrame } from './riverframe';
import { meanderLine, sinuosity } from './meander';
import { placeCentre } from './centre';
import { routeCurved, resample } from './router';
import type { RiverSide } from './riverside';
import type { Course, Terrain, WaterBody, WaterNode, WaterEdge } from '../model/types';

const STEP = 50; // centreline sampling, metres
const MASK_CELL = 10;
const LOCK_DROP = 6; // metres of level change that forces a lock
const MIN_LOCK_DROP = 4;
/** No pound between locks (or an end) may vary in level by more than this, metres. */
const LOCK_MAX_SPAN = 8;
const CANAL_LANDING_STEP = 800;
const RIVER_LANDING_STEP = 1000;
/** Minimum canal curve radius at full size (x k), metres. */
export const CANAL_MIN_RADIUS = 150;
/** The main pound stays within this many metres of its level. */
export const CANAL_CONTOUR_TOL = 3;
/** The main pound keeps this far inside CANAL_CONTOUR_TOL of its level (the smoothed path strays a little from the routed chords). */
const CANAL_TOL_MARGIN = 0.3;
/** Flight cost: extra metres of cost per metre of climb (descent is free). */
const CANAL_CLIMB_COST = 8;
/** The pound lies between these fractions of the map height; the flight stays east of this fraction of the map width. */
const CANAL_Y_BAND: [number, number] = [0.08, 0.38];
const CANAL_FLIGHT_MIN_X = 0.36;
/** The flight stays this far (beyond the river's half width) from the river until within CANAL_ARRIVAL of the junction, metres. */
const CANAL_BANK_CLEARANCE = 40;
const CANAL_ARRIVAL = 300;
/** Levels tried, as offsets from the median height of the pound's region; widths tried as multiples of CANAL_CONTOUR_TOL. */
const CANAL_LEVEL_OFFSETS = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1, 1.5, -1.5, 2, -2, 3, -3, 4, -4, 6, -6];
const CANAL_BAND_LADDER = [1, 1.5, 2, 3, 5, 8, Infinity];
/** Feasible levels routed (largest connected area first) per band; the median-length clean route among them is kept. */
const CANAL_LEVELS_TRIED = 6;
/** Safety cap on the states a pound search expands. */
const POUND_MAX_EXPAND = 200_000;
/** Two passes of the canal keep at least this far apart (centre to centre), metres. */
const CANAL_SELF_GAP = 70;
/** Interim (until the canal is placed in river terms): failed lock flights before the straight-flight fallback. */
const CANAL_FLIGHT_FAIL_LIMIT = 2;
/** Smallest routing step on small maps, metres. */
const CANAL_MIN_STEP = 62;
/** Cell of the height grid used to find a feasible level, metres. */
const GRID = 50;
/** Spacing at which a route segment is checked against the terrain, metres. */
const CANAL_SAMPLE = 20;
/** Arc length / valley length of the main river, drawn per seed from this range. */
export const RIVER_SINUOSITY: [number, number] = [1.3, 1.6];
const SINUOSITY_MARGIN = 0.03;
/** Bends tighten within this distance (x k) of the city centre. */
export const CENTRE_TIGHT_R = 2500;
/** Docks need the river to head this close to due west (cosine) where they meet it. */
const DOCK_MIN_COS = 0.85;
/** Degrees between a tributary's last CONFLUENCE_LEG metres and the river's flow heading at the junction. */
export const CONFLUENCE_MAX_ANGLE = 70;
/** The final approach to a confluence is straight, at this angle (cos, sin of 40 degrees) to the flow. */
const CONFLUENCE_LEG = 300;
const LEG_COS = 0.766, LEG_SIN = 0.643;
/** Arc length / source-to-mouth distance of a tributary (a smaller floor applies below TRIB_SMALL_SIZE). */
export const TRIB_SINUOSITY: [number, number] = [1.25, 1.6];
const TRIB_SINUOSITY_SMALL_MIN = 1.1;
const TRIB_SMALL_SIZE = 6000;
const TRIB_SINUOSITY_MARGIN = 0.07;
/** Tributary width at the source and at the mouth, metres. */
const TRIB_WIDTH: [number, number] = [15, 30];
/** North-west tributary: source distance (x k) and bearing (degrees, screen angles: 180 west, 270 north) from the centre. */
const NW_SOURCE_DIST: [number, number] = [4500, 5500];
const NW_SOURCE_BEARING: [number, number] = [215, 235];
/** Distance (x k) west of the nominal grid edge at which the north-west tributary joins the river. */
const NW_CONFLUENCE_WEST: [number, number] = [2000, 2800];
/** Hard limits (x k) on how far west of the real grid edge the north-west mouth may lie (spec: 1 to 4 km, with a margin). */
const NW_MOUTH_LIMITS: [number, number] = [1100, 3900];
/** The southern mouth lies at least this far (x k) west of the north-west one (spec: 1 km, with a margin). */
const S_MOUTH_MIN_WEST = 1100;
/** Tributaries keep this far outside the circle round the centre grid, metres. */
const GRID_CLEARANCE = 150;
/** The southern tributary joins this far (x k) west of the north-west confluence. */
const S_CONFLUENCE_WEST: [number, number] = [1400, 2000];
/** Southern source: x offset from its mouth and distance from the river (x k). */
const S_SOURCE_DX: [number, number] = [-400, 2200];
const S_SOURCE_OFFSET: [number, number] = [2600, 3600];
/** A source is at least this far (x k) from the river. */
const TRIB_MIN_SOURCE_DIST = 2000;
const TRIB_ATTEMPTS = 36;
/**
 * Bend-to-bend variation of the meanders (meanderLine's `variation`) rises from 0 at k = MEANDER_VARIATION_K[0]
 * to 1 at k = MEANDER_VARIATION_K[1]. Small maps keep the regular pre-version-2 meanders: their canal,
 * tributary and dock searches are tuned to them (with the varied river the canal search at size 4000
 * seed 7 ran for 30 s).
 */
const MEANDER_VARIATION_K: [number, number] = [0.5, 0.9];
/** Furthest the varied main river may swing from its axis (m, x k): inside the terrain's 950 m valley floor, less the axis wobble. */
const RIVER_MAX_OFFSET = 820;
/** Metres of mouth-position error accepted per unit of cosine by which the river heads away from west. */
const MOUTH_HEADING_PENALTY = 150;
/** Clear gap kept between a tributary and the canal, metres. */
const TRIB_CLEARANCE = 40;
/** Floor gradient for meander flatness: measured over +-GRAD_HALF m, its maximum sampled every GRAD_STEP m. */
const GRAD_HALF = 250;
const GRAD_STEP = 100;

export interface Water {
  bodies: WaterBody[];
  graph: { nodes: WaterNode[]; edges: WaterEdge[] };
  isWater(x: number, y: number): boolean;
  /**
   * Interim (until the compass-based readers move to region/frame): 1 for the side of 'river' reached from the
   * top edge ("north"), -1 for the other, valid for looping rivers.
   */
  side(p: Vec2): 1 | -1;
  /** Land region cut out by the river bodies: 0 is the city's (anchor's) region. */
  region(p: Vec2): number;
  /** Frame of the 'river' body's actual centreline (normal towards the city bank). */
  frame: RiverFrame;
  /** Distance in metres from p to the river centreline. */
  riverDist(p: Vec2): number;
  /**
   * The canal's main pound: its length from the east end (m) and the band it holds, in metres either side of its
   * level. The band is CANAL_CONTOUR_TOL (less a margin) wherever the terrain allows (full size) and wider on
   * small, rugged maps. Absent on the dry-run Water.
   */
  canalPound?: { length: number; band: number };
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** River width by fraction of the map width: 250 m at the west mouth down to 120 m in the east. */
function riverWidth(u: number): number {
  if (u <= 0.25) return lerp(250, 190, u / 0.25);
  if (u <= 0.33) return lerp(190, 150, (u - 0.25) / 0.08);
  return lerp(150, 120, (u - 0.33) / 0.67);
}

/** Closed polygon from a centreline: left offsets forward then right offsets reversed. */
function buffer(cl: Vec2[], width: number[]): Vec2[] {
  const n = cl.length;
  const left: Vec2[] = [], right: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(n - 1, i + 1)];
    const nrm = perp(norm({ x: b.x - a.x, y: b.y - a.y }));
    const hw = width[i] / 2;
    left.push({ x: cl[i].x + nrm.x * hw, y: cl[i].y + nrm.y * hw });
    right.push({ x: cl[i].x - nrm.x * hw, y: cl[i].y - nrm.y * hw });
  }
  return left.concat(right.reverse());
}

function rasterise(polys: Vec2[][], size: number): { isWater(x: number, y: number): boolean } {
  const n = Math.ceil(size / MASK_CELL);
  const mask = new Uint8Array(n * n);
  const xsb: number[] = [];
  const dirs: number[] = [];
  for (const poly of polys) {
    let minY = Infinity, maxY = -Infinity;
    for (const p of poly) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    const j0 = Math.max(0, Math.floor(minY / MASK_CELL)), j1 = Math.min(n - 1, Math.floor(maxY / MASK_CELL));
    for (let j = j0; j <= j1; j++) {
      const yc = j * MASK_CELL + MASK_CELL / 2;
      xsb.length = 0;
      dirs.length = 0;
      for (let k = 0, m = poly.length; k < m; k++) {
        const a = poly[k], b = poly[(k + 1) % m];
        if ((a.y <= yc) === (b.y <= yc)) continue;
        xsb.push(a.x + ((yc - a.y) / (b.y - a.y)) * (b.x - a.x));
        dirs.push(b.y > a.y ? 1 : -1);
      }
      const idx = xsb.map((_, i) => i).sort((p, q) => xsb[p] - xsb[q] || p - q);
      let wind = 0;
      for (let t = 0; t < idx.length - 1; t++) {
        wind += dirs[idx[t]];
        if (wind === 0) continue;
        // fill cells whose centre lies in [xsb[idx[t]], xsb[idx[t+1]])
        const i0 = Math.max(0, Math.ceil((xsb[idx[t]] - MASK_CELL / 2) / MASK_CELL));
        const i1 = Math.min(n - 1, Math.ceil((xsb[idx[t + 1]] - MASK_CELL / 2) / MASK_CELL) - 1);
        for (let i = i0; i <= i1; i++) mask[j * n + i] = 1;
      }
    }
  }
  return {
    isWater(x, y) {
      const i = Math.floor(x / MASK_CELL), j = Math.floor(y / MASK_CELL);
      if (i < 0 || j < 0 || i >= n || j >= n) return false;
      return mask[j * n + i] === 1;
    },
  };
}

interface Mark { s: number; pt: Vec2; id?: number; kind?: WaterNode['kind'] }

/** Marks sorted by chainage, ties kept in the order given. */
function sortMarks(marks: Mark[]): Mark[] {
  return marks.map((m, i) => ({ m, i })).sort((a, b) => a.m.s - b.m.s || a.i - b.i).map((x) => x.m);
}

/** Split a polyline into graph edges at the marks (sorted by s), creating nodes as needed. */
function addChain(nodes: WaterNode[], edges: WaterEdge[], pts: Vec2[], marks: Mark[], kind: 'river' | 'canal'): void {
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
  const ids = marks.map((m) => {
    if (m.id !== undefined) return m.id;
    const id = nodes.length;
    nodes.push({ id, x: m.pt.x, y: m.pt.y, kind: m.kind! });
    return id;
  });
  for (let k = 0; k + 1 < marks.length; k++) {
    const a = marks[k], b = marks[k + 1];
    const seg: Vec2[] = [a.pt];
    for (let i = 0; i < pts.length; i++) if (cum[i] > a.s + 1e-6 && cum[i] < b.s - 1e-6) seg.push(pts[i]);
    seg.push(b.pt);
    edges.push({ id: edges.length, a: ids[k], b: ids[k + 1], pts: seg, kind });
  }
}

/** Evenly spaced landing chainages with spacing <= step, nudged clear of fixed marks. */
function landingMarks(total: number, step: number, fixed: number[]): Mark[] {
  const n = Math.max(1, Math.ceil(total / step));
  const out: { s: number }[] = [];
  for (let k = 1; k < n; k++) {
    let s = (k * total) / n;
    let ok = false;
    for (let sh = 0; sh <= 120 && !ok; sh += 30) {
      for (const sgn of sh === 0 ? [1] : [1, -1]) {
        const c = s + sgn * sh;
        if (c > 20 && c < total - 20 && fixed.every((f) => Math.abs(f - c) >= 25)) { s = c; ok = true; break; }
      }
    }
    if (ok) out.push({ s });
  }
  return out.map((o) => ({ s: o.s, pt: { x: 0, y: 0 }, kind: 'landing' as const }));
}

/** True when no two parts of the path more than 8 gaps of arc apart come closer than gap (path sampled every 25 m). */
function selfClear(path: Vec2[], gap: number): boolean {
  const pts = resample(path, 25);
  const skip = Math.ceil((8 * gap) / 25);
  const cells = new Map<string, number[]>();
  const key = (x: number, y: number): string => `${Math.floor(x / gap)},${Math.floor(y / gap)}`;
  for (let i = 0; i < pts.length; i++) {
    const cx = Math.floor(pts[i].x / gap), cy = Math.floor(pts[i].y / gap);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of cells.get(`${cx + dx},${cy + dy}`) ?? []) if (i - j > skip && dist(pts[i], pts[j]) < gap) return false;
    }
    const kk = key(pts[i].x, pts[i].y);
    const list = cells.get(kk);
    if (list) list.push(i); else cells.set(kk, [i]);
  }
  return true;
}

/**
 * The canal centreline from its east end to the river junction. The main pound is a curved route that
 * stays within CANAL_CONTOUR_TOL of one level (about the median height of the band it crosses); the lock flight
 * continues from its end, on the same heading, to the junction on a curved route that avoids climbing.
 */
function routeCanal(
  t: Terrain, size: number, k: number, rs: Pick<RiverSide, 'side' | 'dist'>, riverHalfWidth: (x: number) => number,
  xE: number, xW: number, junction: Vec2,
): { pts: Vec2[]; pound: { length: number; band: number } } {
  const R = CANAL_MIN_RADIUS * k;
  const step = k < 1 ? Math.max(CANAL_MIN_STEP, 100 * k) : 100;
  const yLo = CANAL_Y_BAND[0] * size, yHi = CANAL_Y_BAND[1] * size;
  /** Heading (radians) of the path's last few metres. */
  const endHeading = (p: Vec2[]): number => {
    const e = p[p.length - 1];
    let i = p.length - 2;
    while (i > 0 && dist(p[i], e) < 3) i--;
    return datan2(e.y - p[i].y, e.x - p[i].x);
  };

  // Height grid over the pound's region, east column at xE. A level is feasible within a band when the
  // cells of that band connect an east start to a west goal; the band widens until some level is.
  const gx0 = CANAL_FLIGHT_MIN_X * size;
  const gnx = Math.floor((xE + 50 - gx0) / GRID) + 1;
  const gny = Math.floor((yHi - yLo) / GRID) + 1;
  const gxAt = (i: number): number => xE - i * GRID; // i = 0 is the east column
  const H = new Float64Array(gnx * gny);
  for (let j = 0; j < gny; j++) for (let i = 0; i < gnx; i++) H[j * gnx + i] = heightAt(t, gxAt(i), yLo + j * GRID);
  const sorted = Array.from(H).sort((a, b) => a - b);
  const median = sorted[sorted.length >> 1];
  const iW = Math.round((xE - xW) / GRID);
  const startRows: number[] = [], goalRows: number[] = [];
  for (let j = 0; j < gny; j++) {
    const y = yLo + j * GRID;
    if (y >= 0.12 * size && y <= 0.34 * size) startRows.push(j);
    if (y >= 0.17 * size && y <= 0.36 * size) goalRows.push(j);
  }

  /** Start and goal cells joined within |h - level| <= band (nearest the level first), or null. */
  const joined = (level: number, band: number): { start: Vec2; goal: Vec2; size: number; heuristic: (p: Vec2) => number } | null => {
    const ok = (c: number): boolean => Math.abs(H[c] - level) <= band;
    const seen = new Uint8Array(gnx * gny);
    const stack: number[] = [];
    for (const j of startRows) if (ok(j * gnx)) { seen[j * gnx] = 1; stack.push(j * gnx); }
    let count = 0;
    while (stack.length) {
      const c = stack.pop()!;
      count++;
      const i = c % gnx, j = (c - i) / gnx;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || nj < 0 || ni >= gnx || nj >= gny) continue;
        const n = nj * gnx + ni;
        if (!seen[n] && ok(n)) { seen[n] = 1; stack.push(n); }
      }
    }
    const best = (cells: number[]): number | null =>
      cells.reduce<number | null>((b, c) => (b === null || Math.abs(H[c] - level) < Math.abs(H[b] - level) ? c : b), null);
    const goal = best(goalRows.map((j) => j * gnx + iW).filter((c) => seen[c]));
    const start = best(startRows.map((j) => j * gnx).filter((c) => seen[c]));
    if (goal === null || start === null) return null;
    const at = (c: number): Vec2 => ({ x: gxAt(c % gnx), y: yLo + ((c - (c % gnx)) / gnx) * GRID });
    /** Remaining distance to the goal through the band's cells (octile steps, Dial's buckets in units of 0.1 cell). */
    const heuristic = (): ((p: Vec2) => number) => {
      const INF = 1e9;
      const d = new Float64Array(gnx * gny).fill(INF);
      const buckets: number[][] = [];
      const put = (c: number, v: number): void => { d[c] = v; (buckets[v] ??= []).push(c); };
      put(goal, 0);
      for (let v = 0; v < buckets.length; v++) {
        for (const c of buckets[v] ?? []) {
          if (d[c] !== v) continue;
          const i = c % gnx, j = (c - i) / gnx;
          for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) {
            const ni = i + di, nj = j + dj;
            if ((!di && !dj) || ni < 0 || nj < 0 || ni >= gnx || nj >= gny) continue;
            const n = nj * gnx + ni;
            const w = v + (di && dj ? 14 : 10);
            if (ok(n) && w < d[n]) put(n, w);
          }
        }
      }
      // cells are centre-snapped: take off a cell's diagonal so the estimate stays below the true remaining distance
      return (q) => {
        const i = Math.round((xE - q.x) / GRID), j = Math.round((q.y - yLo) / GRID);
        if (i < 0 || j < 0 || i >= gnx || j >= gny) return 0;
        const v = d[j * gnx + i];
        return v >= INF ? 0 : Math.max(0, (v * GRID) / 10 - 1.5 * GRID);
      };
    };
    return { start: at(start), goal: at(goal), size: count, heuristic: ((): ((p: Vec2) => number) => { let h: ((p: Vec2) => number) | null = null; return (q) => (h ??= heuristic())(q); })() };
  };

  /** The pound: the shortest curved route that stays within `band` of the start's level. */
  const poundFrom = (start: Vec2, goal: Vec2, band: number, heuristic: (p: Vec2) => number): Vec2[] | null => {
    const level = heightAt(t, start.x, start.y);
    return routeCurved(start, goal, {
      minRadius: R, step, heuristic,
      // the band heuristic keeps successful searches far below this cap; it only stops a hopeless one
      maxExpand: POUND_MAX_EXPAND,
      cost(a, b) {
        const l = dist(a, b);
        const n = Math.max(1, Math.ceil(l / CANAL_SAMPLE));
        for (let i = 0; i <= n; i++) {
          const x = a.x + ((b.x - a.x) * i) / n, y = a.y + ((b.y - a.y) * i) / n;
          if (x < gx0 || x > xE + 50 || y < yLo || y > yHi) return Infinity;
          if (Math.abs(heightAt(t, x, y) - level) > band) return Infinity;
        }
        return l;
      },
    });
  };

  const flightMinX = Math.min(gx0, junction.x - 50);
  const flightFrom = (top: Vec2, heading: number): Vec2[] | null => routeCurved(top, junction, {
    minRadius: R, step, startHeading: heading, maxExpand: 400_000,
    cost(a, b) {
      const l = dist(a, b);
      const n = Math.max(1, Math.ceil(l / CANAL_SAMPLE));
      let climb = 0;
      let prev = heightAt(t, a.x, a.y);
      for (let i = 0; i <= n; i++) {
        const p = { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
        if (p.x < flightMinX || p.x > xE || p.y < yLo || p.y > size - 100) return Infinity;
        // keep off the river, except on the final approach, where the bank is met and the last point is on the centreline
        const dr = p.y > 0.4 * size ? rs.dist(p) : Infinity;
        const half = riverHalfWidth(p.x);
        if (dr < half + CANAL_BANK_CLEARANCE && dist(p, junction) > CANAL_ARRIVAL) return Infinity;
        if (dr > half + 5 && rs.side(p) !== 1) return Infinity;
        if (dr === Infinity && rs.side(p) !== 1) return Infinity;
        const h = heightAt(t, p.x, p.y);
        if (h > prev) climb += h - prev;
        prev = h;
      }
      return l + CANAL_CLIMB_COST * climb;
    },
  });

  // Bands from the tolerance up (rough country, small maps): the canal stays within the narrowest that routes
  // to the river with its two ends and every pass clear of the rest of it.
  let firstPound: Vec2[] | null = null;
  let flightFails = 0;
  bands: for (const mult of CANAL_BAND_LADDER) {
    const band = mult === Infinity ? 1e9 : CANAL_CONTOUR_TOL * mult - (mult === 1 ? CANAL_TOL_MARGIN : 0);
    const found: { start: Vec2; goal: Vec2; size: number; heuristic: (p: Vec2) => number; dl: number }[] = [];
    for (const dl of CANAL_LEVEL_OFFSETS) {
      const j = joined(median + dl, band);
      if (j) found.push({ ...j, dl });
    }
    found.sort((p, q) => q.size - p.size || Math.abs(p.dl) - Math.abs(q.dl) || p.dl - q.dl);
    // Clean routes (every pass clear of the rest) from the levels tried; the median by length is taken, so
    // the canal is neither the leanest nor the most sprawling the band allows.
    const clean: { canal: Vec2[]; len: number; poundLen: number; idx: number }[] = [];
    for (const f of found.slice(0, CANAL_LEVELS_TRIED)) {
      const pound = poundFrom(f.start, f.goal, band, f.heuristic);
      if (!pound) continue;
      firstPound = firstPound ?? pound;
      const flight = flightFrom(pound[pound.length - 1], endHeading(pound));
      if (!flight) {
        // a junction no flight reaches fails every try (each a full router search): give up early for the fallback
        if (++flightFails >= CANAL_FLIGHT_FAIL_LIMIT && !clean.length) break bands;
        continue;
      }
      const canal = pound.concat(flight.slice(1));
      if (selfClear(canal, CANAL_SELF_GAP)) clean.push({ canal, len: polylineLength(canal), poundLen: polylineLength(pound), idx: clean.length });
    }
    clean.sort((a, b) => a.len - b.len || a.idx - b.idx);
    if (clean.length) {
      const pick = clean[clean.length >> 1];
      return { pts: pick.canal, pound: { length: pick.poundLen, band } };
    }
  }
  if (!firstPound) throw new Error('canal: no contour route');
  // nothing clean: the first pound with a straight flight (it can break the radius, but never the network)
  const top = firstPound[firstPound.length - 1];
  const legs = Math.max(2, Math.ceil(dist(top, junction) / step));
  const pts = firstPound.concat(Array.from({ length: legs }, (_, i) => ({ x: top.x + ((junction.x - top.x) * (i + 1)) / legs, y: top.y + ((junction.y - top.y) * (i + 1)) / legs })));
  return { pts, pound: { length: polylineLength(firstPound), band: Infinity } };
}

export function generateWater(seed: number, t: Terrain): Water {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const noise = makeNoise(deriveSeed(seed, 'water'));
  const fbm = noise.fbm;

  // ---- Rivers: each main river ('river' and, Pittsburgh-like, 'river-b') meanders about its course on the
  // carved valley floor, its bends scaled down where the floor falls steeply.
  const courses = t.courses;
  const mainC = courses.courses[0];
  const bC = courses.courses.find((c) => c.id === 'river-b');
  // Interim: canal, docks and tributaries below still size clearances from the stage-1 profile by x (Task 5).
  const widthAt = (x: number): number => riverWidth(Math.min(1, Math.max(0, x / size)));
  const meanderVariation = Math.min(1, Math.max(0, (k - MEANDER_VARIATION_K[0]) / (MEANDER_VARIATION_K[1] - MEANDER_VARIATION_K[0])));
  // flatness: 1 minus the floor gradient over the steepest floor gradient of the main rivers
  const gradAt = (id: Course['id'], s: number): number =>
    Math.abs(floorLevelAt(t, id, s - GRAD_HALF) - floorLevelAt(t, id, s + GRAD_HALF)) / (2 * GRAD_HALF);
  const mainLen = polylineLength(mainC.pts);
  const bLen = bC ? polylineLength(bC.pts) : 0;
  let gMax = 0;
  for (const c of bC ? [mainC, bC] : [mainC]) {
    const len = c === mainC ? mainLen : bLen;
    for (let s = 0; s <= len; s += GRAD_STEP) gMax = Math.max(gMax, gradAt(c.id, s));
  }
  const flatnessOf = (id: Course['id']) => (s: number): number => (gMax > 0 ? 1 - gradAt(id, s) / gMax : 1);
  // width: the stage-1 profile over the fraction of river length from the mouth (u = 0 there), times widthScale;
  // in a Pittsburgh-like city river A (upstream of the join) takes river-b's scale and river-b counts the joined reach
  const clamp01 = (u: number): number => Math.min(1, Math.max(0, u));
  const joinS = bC?.joinS ?? 0;
  const tail = mainLen - joinS;
  const widthOn = (id: Course['id'], s: number): number =>
    id === 'river'
      ? riverWidth(clamp01(1 - s / mainLen)) * (bC && s < joinS ? bC.widthScale : mainC.widthScale)
      : riverWidth(clamp01((bLen - s + tail) / (bLen + tail))) * bC!.widthScale;
  const meanderOn = (c: Course, rng: ReturnType<typeof makeRng>): Vec2[] => {
    // drawn from the inside of the range: the self-approach check can trim the result slightly
    const target = rng.range(RIVER_SINUOSITY[0] + SINUOSITY_MARGIN, RIVER_SINUOSITY[1] - SINUOSITY_MARGIN);
    return meanderLine(c.pts.map((p) => ({ x: p.x, y: p.y })), (s) => widthOn(c.id, s), rng, {
      sinuosity: target, tightNear: courses.anchor, tightR: CENTRE_TIGHT_R * k, variation: meanderVariation,
      maxOffset: RIVER_MAX_OFFSET * k, flatness: flatnessOf(c.id),
    });
  };
  /** Body on a centreline: width and level (floor less 1 m, never rising downstream) from each vertex's projection on its course. */
  const riverBody = (c: Course, pts: Vec2[]): WaterBody => {
    const sOn = pts.map((p) => projectToPolyline(c.pts, p).s);
    const width = sOn.map((s) => widthOn(c.id, s));
    const level: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const l = floorLevelAt(t, c.id, sOn[i]) - 1;
      level.push(i === 0 ? l : Math.min(level[i - 1], l));
    }
    return { id: c.id, kind: 'river', centreline: pts, width, polygon: buffer(pts, width), level };
  };
  const riverPts = meanderOn(mainC, makeRng(deriveSeed(seed, 'water.river')));
  const river = riverBody(mainC, riverPts);
  // river-b ends at the confluence on the main course; it is carried on to the main river's actual centreline
  let riverB: WaterBody | null = null;
  let joinOnMain: { s: number; pt: Vec2 } | null = null;
  if (bC) {
    const bPts = meanderOn(bC, makeRng(deriveSeed(seed, 'water.river-b')));
    const end = bPts[bPts.length - 1];
    const pr = projectToPolyline(riverPts, end);
    const q = pointAtChainage(riverPts, pr.s).pt;
    const legs = Math.ceil(dist(end, q) / 25);
    for (let i = 1; i <= legs; i++) bPts.push({ x: end.x + ((q.x - end.x) * i) / legs, y: end.y + ((q.y - end.y) * i) / legs });
    riverB = riverBody(bC, bPts);
    joinOnMain = { s: pr.s, pt: bPts[bPts.length - 1] };
  }
  const bodies: WaterBody[] = riverB ? [river, riverB] : [river];
  const region = buildRiverSide(size, bodies.slice(), courses.anchor).region;
  const frame = makeRiverFrame(riverPts, courses.cityNormalSign);
  // Interim: the compass-based rules below (and rail, roads, centre via Water.side) still mean north by side 1.
  const rs = buildNorthSide(size, river);

  // ---- Canal: a main pound traced along a contour, then a curved lock flight down to the river.
  // The junction is the northmost river vertex within 150 m of the target x, so the flight meets the north bank.
  const xE = Math.floor((size - 800 * k) / STEP) * STEP;
  const xW = Math.round((0.4 * size) / STEP) * STEP;
  const xJ = xW - 0.02 * size;
  let jIdx = 0, jBest = Infinity;
  for (let i = 0; i < riverPts.length; i++) {
    const c = Math.abs(riverPts[i].x - xJ) <= 150 ? riverPts[i].y : 1e9 + Math.abs(riverPts[i].x - xJ);
    if (c < jBest) { jBest = c; jIdx = i; }
  }
  const junction = riverPts[jIdx];
  const { pts: canalPts, pound: canalPound } = routeCanal(t, size, k, rs, (x) => widthAt(x) / 2, xE, xW, junction);
  const canalW = canalPts.map(() => 18);
  const canalBody: WaterBody = { id: 'canal', kind: 'canal', centreline: canalPts, width: canalW, polygon: buffer(canalPts, canalW) };

  // ---- Docks: rectangular basins cut north from the north bank, west of 0.35 size.
  const rngD = makeRng(deriveSeed(seed, 'water.docks'));
  const nDock = rngD.int(2, 4);
  const dk = Math.max(k, 0.4);
  const dockGap = Math.min(700 * k, (0.27 * size) / (nDock + 1));
  // Where the river heads close to due west, a basin cut due north from the north bank is square to
  // the bank. A position qualifies if the whole basin (at its largest) stays on the north side and
  // clear of the river's other bends.
  const dockMouth = (x: number): number | null => {
    let best: number | null = null;
    for (let i = 1; i < riverPts.length; i++) {
      const a = riverPts[i - 1], b = riverPts[i];
      if (!((a.x - x) * (b.x - x) <= 0 && a.x > b.x)) continue;
      const l = dist(a, b);
      if ((a.x - b.x) / l < DOCK_MIN_COS) continue;
      const yc = a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
      if (best === null || yc < best) best = yc;
    }
    if (best === null) return null;
    const yStart = best - widthAt(x) / 2 + 40;
    const maxLen = 600 * dk, maxWid = 140 * dk;
    for (let d = 100; d <= maxLen + 25; d += 25) {
      const q = { x, y: yStart - Math.min(d, maxLen) };
      // this bank must stay the nearest part of the river along the basin
      const need = Math.min(0.8 * (best - q.y), widthAt(x) / 2 + maxWid / 2 + 20);
      if (rs.side(q) !== 1 || rs.dist(q) < need) return null;
    }
    return best;
  };
  const validXs: number[] = [];
  for (let x = Math.ceil((0.05 * size) / 25) * 25; x <= 0.32 * size; x += 25) if (dockMouth(x) !== null) validXs.push(x);
  const dockXs: number[] = [];
  for (let tries = 0; dockXs.length < nDock && tries < 200 && validXs.length; tries++) {
    const x = rngD.pick(validXs);
    if (dockXs.every((o) => Math.abs(o - x) >= dockGap)) dockXs.push(x);
  }
  // fallback: greedy over the valid positions with the spacing relaxed
  for (let gap = dockGap / 2; dockXs.length < nDock && gap >= 25; gap /= 2) {
    for (const x of validXs) {
      if (dockXs.length >= nDock) break;
      if (dockXs.every((o) => Math.abs(o - x) >= gap)) dockXs.push(x);
    }
  }
  dockXs.sort((a, b) => a - b);
  dockXs.forEach((x, i) => {
    const len = rngD.range(300, 600) * dk;
    const wid = rngD.range(80, 140) * dk;
    const yStart = dockMouth(x)! - widthAt(x) / 2 + 40; // inside the river so the basin touches it
    const cl = [{ x, y: yStart }, { x, y: yStart - len }];
    bodies.push({ id: `dock-${i}`, kind: 'dock', centreline: cl, width: [wid, wid], polygon: buffer(cl, [wid, wid]) });
  });

  // ---- Tributaries
  const tribRng = makeRng(deriveSeed(seed, 'water.tributaries'));
  // The centre is placed from the river, docks and canal (the tributaries keep clear of the grid, so
  // they cannot change it): the real centre and grid are known here and the confluences are placed against them.
  const dryRun: Water = {
    bodies: [...bodies, canalBody], graph: { nodes: [], edges: [] },
    isWater: rasterise([...bodies, canalBody].map((x) => x.polygon), size).isWater, side: rs.side, region, frame, riverDist: rs.dist,
  };
  const { centre, gridPolygon } = placeCentre(seed, t, dryRun);
  const gridWest = Math.min(...gridPolygon.map((q) => q.x));
  const gridRadius = Math.max(...gridPolygon.map((q) => dist(q, centre)));
  const docks = bodies.filter((x) => x.kind === 'dock');
  const tribWidthAt = (u: number): number => lerp(TRIB_WIDTH[0], TRIB_WIDTH[1], u);

  /** Unit flow heading of the river at vertex i (over about 200 m). */
  const flowAt = (i: number): Vec2 => {
    const a = riverPts[Math.max(0, i - 4)], b = riverPts[Math.min(riverPts.length - 1, i + 4)];
    return norm({ x: b.x - a.x, y: b.y - a.y });
  };
  /** A river vertex as a tributary mouth: the straight final leg arrives at the flow turned 40 degrees towards the bank. */
  interface Mouth { i: number; pt: Vec2; legStart: Vec2 }
  /** River vertices near mouthX whose final leg starts on the tributary's bank, best first (nearest x, then western heading). */
  const mouthCandidates = (mouthX: number, north: boolean, xLo: number, xHi: number): Mouth[] => {
    const scored: { m: Mouth; score: number; ok: boolean; inWindow: boolean }[] = [];
    for (let i = 4; i < riverPts.length - 4; i++) {
      const f = flowAt(i);
      const pt = riverPts[i];
      const turn = (sg: number): Vec2 => ({ x: f.x * LEG_COS - sg * f.y * LEG_SIN, y: sg * f.x * LEG_SIN + f.y * LEG_COS });
      const h1 = turn(1), h2 = turn(-1);
      const h = (north ? h1.y >= h2.y : h1.y <= h2.y) ? h1 : h2;
      const legStart = { x: pt.x - h.x * CONFLUENCE_LEG, y: pt.y - h.y * CONFLUENCE_LEG };
      const inWindow = pt.x >= xLo && pt.x <= xHi;
      const clearOfDocks = [pt, legStart].every((q) => docks.every((d) => projectToPolyline(d.centreline, q).dist >= d.width[0] / 2 + TRIB_WIDTH[1] / 2 + TRIB_CLEARANCE + 20));
      const ok = inWindow && clearOfDocks && rs.side(legStart) === (north ? 1 : -1) && rs.dist(legStart) >= widthAt(legStart.x) / 2 + 40;
      scored.push({ m: { i, pt, legStart }, score: Math.abs(pt.x - mouthX) + MOUTH_HEADING_PENALTY * (1 + f.x), ok, inWindow });
    }
    scored.sort((p, q) => p.score - q.score || p.m.i - q.m.i);
    // preferred: in the window with a usable leg; else any vertex in the window; else any
    const good = scored.filter((o) => o.ok);
    const windowed = scored.filter((o) => o.inWindow);
    return (good.length ? good : windowed.length ? windowed : scored).slice(0, 12).map((o) => o.m);
  };

  /** Downhill walk with noise from `from`, pulled ever harder towards `to`; always ends exactly on `to`. */
  const descend = (from: Vec2, to: Vec2, noiseOff: number): Vec2[] => {
    const pts: Vec2[] = [from];
    const maxIt = Math.ceil((dist(from, to) / STEP) * 2.5) + 50;
    let p = from;
    for (let it = 0; it < maxIt && dist(p, to) > STEP; it++) {
      const e = 25;
      const gx = heightAt(t, p.x + e, p.y) - heightAt(t, p.x - e, p.y);
      const gy = heightAt(t, p.x, p.y + e) - heightAt(t, p.x, p.y - e);
      const dn = norm({ x: -gx, y: -gy });
      const nx = fbm(p.x / 700 + 0.37 + noiseOff, p.y / 700 + 0.11, 2);
      const ny = fbm(p.x / 700 + 5.3 + noiseOff, p.y / 700 + 7.9, 2);
      const toT = norm({ x: to.x - p.x, y: to.y - p.y });
      const w = 1.2 + (2.5 * it) / maxIt;
      const d = norm({ x: dn.x * 0.5 + nx * 0.35 + toT.x * w, y: dn.y * 0.5 + ny * 0.35 + toT.y * w });
      p = { x: Math.min(size - 100, Math.max(100, p.x + d.x * STEP)), y: Math.min(size - 100, Math.max(100, p.y + d.y * STEP)) };
      pts.push(p);
    }
    pts.push(to);
    for (let pass = 0; pass < 3; pass++) {
      const prev = pts.map((q) => ({ x: q.x, y: q.y }));
      for (let i = 1; i < pts.length - 1; i++) {
        pts[i] = { x: 0.25 * prev[i - 1].x + 0.5 * prev[i].x + 0.25 * prev[i + 1].x, y: 0.25 * prev[i - 1].y + 0.5 * prev[i].y + 0.25 * prev[i + 1].y };
      }
    }
    return pts;
  };

  /**
   * One tributary: a descent from `source` towards a point CONFLUENCE_LEG metres up its final
   * approach, shaped with meanderLine, then the straight final leg onto the river centreline at
   * the mouth. Several attempts (other draws, then other mouth vertices) are made until the course
   * has the sinuosity, stays on its own bank and clears the canal; the last attempt is kept if none does.
   */
  const buildTributary = (id: string, north: boolean, mouthX: number, xLo: number, xHi: number, sourceAt: (mouth: Vec2) => Vec2): WaterBody => {
    const cands = mouthCandidates(mouthX, north, xLo, xHi);
    const sinLo = size < TRIB_SMALL_SIZE ? TRIB_SINUOSITY_SMALL_MIN : TRIB_SINUOSITY[0];
    const sinHi = TRIB_SINUOSITY[1];
    const sideWanted = north ? 1 : -1;
    let last: WaterBody | null = null;
    for (let attempt = 0; attempt < TRIB_ATTEMPTS; attempt++) {
      const { pt: mouth, legStart } = cands[Math.floor(attempt / 3) % cands.length];
      const source = sourceAt(mouth);
      const axis = descend(source, legStart, tribRng.range(0, 50));
      const targetSin = tribRng.range(sinLo + TRIB_SINUOSITY_MARGIN, sinHi - TRIB_SINUOSITY_MARGIN);
      const axisLen = polylineLength(axis);
      // total arc wanted, less the straight leg, over the distance meanderLine's ends are apart
      const arcWanted = targetSin * dist(source, mouth) - CONFLUENCE_LEG;
      const meandered = meanderLine(axis, (s) => tribWidthAt(s / axisLen), tribRng, { sinuosity: Math.max(1, arcWanted / dist(source, legStart)), variation: meanderVariation });
      const pts = meandered.concat([mouth]);
      const cum: number[] = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
      const total = cum[cum.length - 1];
      const wid = cum.map((c) => tribWidthAt(c / total));
      last = { id, kind: 'tributary', centreline: pts, width: wid, polygon: buffer(pts, wid) };

      const sin = sinuosity(pts);
      if (sin < sinLo || sin > sinHi) continue;
      let ok = true;
      for (let i = 0; i < pts.length && ok; i++) {
        const p = pts[i];
        if (p.x < 0 || p.y < 0 || p.x > size || p.y > size) ok = false;
        else if (cum[i] < total - 400 && (rs.side(p) !== sideWanted || rs.dist(p) < widthAt(p.x) / 2 + wid[i] / 2 + 20)) ok = false;
        else if (dist(p, centre) < gridRadius + GRID_CLEARANCE) ok = false;
        else if (docks.some((d) => projectToPolyline(d.centreline, p).dist < d.width[0] / 2 + wid[i] / 2 + TRIB_CLEARANCE + 20)) ok = false;
        else if (projectToPolyline(canalPts, p).dist < canalW[0] / 2 + wid[i] / 2 + TRIB_CLEARANCE) ok = false;
      }
      if (ok) return last;
    }
    return last!;
  };

  const nwMouthX = gridWest - tribRng.range(NW_CONFLUENCE_WEST[0], NW_CONFLUENCE_WEST[1]) * k;
  const nw = buildTributary('tributary-nw', true, nwMouthX, gridWest - NW_MOUTH_LIMITS[1] * k, gridWest - NW_MOUTH_LIMITS[0] * k, () => {
    const b = tribRng.range(NW_SOURCE_BEARING[0], NW_SOURCE_BEARING[1]) * (Math.PI / 180);
    const d = tribRng.range(NW_SOURCE_DIST[0], NW_SOURCE_DIST[1]) * k;
    let p = { x: Math.min(size - 100, Math.max(100, centre.x + d * dcos(b))), y: Math.max(100, centre.y + d * dsin(b)) };
    for (let g = 0; g < 100 && p.y > 100 && (rs.side(p) !== 1 || rs.dist(p) < TRIB_MIN_SOURCE_DIST * k); g++) p = { x: p.x, y: p.y - 50 };
    return p;
  });
  const sMouthX = nw.centreline[nw.centreline.length - 1].x - tribRng.range(S_CONFLUENCE_WEST[0], S_CONFLUENCE_WEST[1]) * k;
  const sTrib = buildTributary('tributary-s', false, sMouthX, 0, nw.centreline[nw.centreline.length - 1].x - S_MOUTH_MIN_WEST * k, (mouth) => {
    const x = Math.min(size - 100, Math.max(100, mouth.x + tribRng.range(S_SOURCE_DX[0], S_SOURCE_DX[1]) * k));
    const near = riverPts.reduce((b, q) => (Math.abs(q.x - x) < Math.abs(b.x - x) ? q : b));
    let p = { x, y: Math.min(size - 100, near.y + tribRng.range(S_SOURCE_OFFSET[0], S_SOURCE_OFFSET[1]) * k) };
    for (let g = 0; g < 100 && p.y < size - 100 && (rs.side(p) !== -1 || rs.dist(p) < TRIB_MIN_SOURCE_DIST * k); g++) p = { x: p.x, y: p.y + 50 };
    return p;
  });
  bodies.push(nw, sTrib);

  bodies.push(canalBody);

  // ---- Graph
  const nodes: WaterNode[] = [];
  const edges: WaterEdge[] = [];

  // river chain (east -> west), junction at the vertex the canal ends on
  const rTotal = polylineLength(riverPts);
  const rcum: number[] = [0];
  for (let i = 1; i < riverPts.length; i++) rcum.push(rcum[i - 1] + dist(riverPts[i - 1], riverPts[i]));
  const sJ = rcum[jIdx];
  const rLand = landingMarks(rTotal, RIVER_LANDING_STEP, [sJ]);
  rLand.forEach((m) => { m.pt = pointAtChainage(riverPts, m.s).pt; });
  const rMarks = sortMarks([
    { s: 0, pt: riverPts[0], kind: 'end' as const },
    ...rLand,
    { s: sJ, pt: riverPts[jIdx], kind: 'junction' as const },
    ...(joinOnMain ? [{ s: joinOnMain.s, pt: joinOnMain.pt, kind: 'junction' as const }] : []),
    { s: rTotal, pt: riverPts[riverPts.length - 1], kind: 'end' as const },
  ]);
  addChain(nodes, edges, riverPts, rMarks, 'river');
  const junctionAt = (p: Vec2): number => nodes.findIndex((n) => n.kind === 'junction' && n.x === p.x && n.y === p.y);
  const junctionId = junctionAt(riverPts[jIdx]);
  if (riverB && joinOnMain) {
    // river-b chain (upstream -> its join), ending on the main river's junction node
    const bp = riverB.centreline;
    const bTotal = polylineLength(bp);
    const bLand = landingMarks(bTotal, RIVER_LANDING_STEP, []);
    bLand.forEach((m) => { m.pt = pointAtChainage(bp, m.s).pt; });
    addChain(nodes, edges, bp, sortMarks([
      { s: 0, pt: bp[0], kind: 'end' as const },
      ...bLand,
      { s: bTotal, pt: joinOnMain.pt, id: junctionAt(joinOnMain.pt) },
    ]), 'river');
  }

  // canal locks: level changes of at least LOCK_DROP, filtered to be >= MIN_LOCK_DROP from neighbours
  const ccum: number[] = [0];
  for (let i = 1; i < canalPts.length; i++) ccum.push(ccum[i - 1] + dist(canalPts[i - 1], canalPts[i]));
  const cTotal = ccum[ccum.length - 1];
  const hAt = (i: number): number => heightAt(t, canalPts[i].x, canalPts[i].y);
  let lockIdx: number[] = [];
  let level = hAt(0);
  for (let i = 1; i < canalPts.length - 1; i++) {
    const h = hAt(i);
    if (Math.abs(h - level) < LOCK_DROP) continue;
    // on a steep stretch the vertex before may sit nearer the drop than the one that overshoots it
    const hp = hAt(i - 1);
    const back = i - 1 > (lockIdx[lockIdx.length - 1] ?? 0) && Math.abs(hp - level) >= MIN_LOCK_DROP && LOCK_DROP - Math.abs(hp - level) < Math.abs(h - level) - LOCK_DROP;
    lockIdx.push(back ? i - 1 : i);
    level = back ? hp : h;
  }
  const endH = hAt(canalPts.length - 1);
  // the last lock must stand MIN_LOCK_DROP above the river: move it back up the flight if a vertex there still
  // leaves MIN_LOCK_DROP above it, else drop it
  while (lockIdx.length && Math.abs(hAt(lockIdx[lockIdx.length - 1]) - endH) < MIN_LOCK_DROP) {
    const last = lockIdx.pop()!;
    const prev = lockIdx.length ? lockIdx[lockIdx.length - 1] : 0;
    const prevH = hAt(prev);
    let j = last - 1;
    while (j > prev && (Math.abs(hAt(j) - endH) < MIN_LOCK_DROP || Math.abs(hAt(j) - prevH) < MIN_LOCK_DROP)) j--;
    if (j > prev) { lockIdx.push(j); break; }
  }
  lockIdx = lockIdx.filter((i) => ccum[i] > 25 && ccum[i] < cTotal - 25);
  // dropping a lock near an end can leave a pound over LOCK_MAX_SPAN: put one back at the last vertex that still
  // stands MIN_LOCK_DROP above both the pound's level and the river
  for (let i = 1, lvl = hAt(0), at = 0; i < canalPts.length; i++) {
    if (lockIdx[at] === i) { lvl = hAt(i); at++; continue; }
    if (Math.abs(hAt(i) - lvl) <= LOCK_MAX_SPAN) continue;
    let j = i - 1;
    while (j > 0 && (Math.abs(hAt(j) - lvl) < MIN_LOCK_DROP || Math.abs(hAt(j) - endH) < MIN_LOCK_DROP || ccum[j] <= 25 || ccum[j] >= cTotal - 25)) j--;
    if (j > 0 && (at === 0 || lockIdx[at - 1] < j)) { lockIdx.splice(at, 0, j); at++; lvl = hAt(j); i = j; }
  }
  const cLand = landingMarks(cTotal, CANAL_LANDING_STEP, lockIdx.map((i) => ccum[i]));
  cLand.forEach((m) => { m.pt = pointAtChainage(canalPts, m.s).pt; });
  const cMarks = sortMarks([
    { s: 0, pt: canalPts[0], kind: 'end' as const },
    ...lockIdx.map((i): Mark => ({ s: ccum[i], pt: canalPts[i], kind: 'lock' })),
    ...cLand,
    { s: cTotal, pt: canalPts[canalPts.length - 1], id: junctionId },
  ]);
  addChain(nodes, edges, canalPts, cMarks, 'canal');

  const raster = rasterise(bodies.map((b) => b.polygon), size);
  return { bodies, graph: { nodes, edges }, isWater: raster.isWater, side: rs.side, region, frame, riverDist: rs.dist, canalPound };
}
