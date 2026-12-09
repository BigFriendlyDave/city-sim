import type { Vec2 } from '../../core/geom';
import { cumulative, pointAt } from '../roadgraph';

/** Candidate station positions every STATION_GRAIN metres. */
export const STATION_GRAIN = 10;
/** Wet probes every WET_STEP metres along a line, also WET_SIDE metres either side of it. */
const WET_STEP = 2;
const WET_SIDE = 1.5;
/** Bridge abutments: wet runs grow by this many samples each side; dry gaps shorter than MERGE_GAP join. */
const WET_GROW = 6;
const MERGE_GAP = 40;
/** A gap longer than the DP window (a long banned stretch) costs this much, plus OVERLONG_W per max spacing. */
const OVERLONG = 1000;
const OVERLONG_W = 10;

export type IsWater = (x: number, y: number) => boolean;

/** Wet runs along a polyline as chainage intervals, grown for abutments and with short dry gaps merged. */
export function wetRuns(pts: Vec2[], cum: number[], isWater: IsWater): [number, number][] {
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

export interface Spacing { min: number; max: number; ideal: number }

/**
 * Station chainages along a piece of line of length L whose last station before it is at `prev`
 * (<= 0; the piece starts at 0). Positions inside a `banned` interval are never used. A dynamic
 * programme over positions every STATION_GRAIN metres picks the stations whose gaps stay closest
 * to the ideal spacing, heavily penalising gaps outside min..max; a gap too long for the DP window
 * (a long banned stretch) is allowed at a large cost, so the rest of the piece still gets stations.
 * The piece's far end is a station unless it is banned.
 */
export function stationChainages(L: number, prev: number, banned: [number, number][], sp: Spacing): number[] {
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
  const w = OVERLONG_W / sp.max;
  const best = new Float64Array(pos.length).fill(Infinity);
  const from = new Int32Array(pos.length).fill(-1);
  best[0] = 0;
  let j0 = 0;
  // over-long gaps: cost OVERLONG + w x gap, so the best predecessor before the window is a running minimum
  let farBest = Infinity, farFrom = -1;
  for (let i = 1; i < pos.length; i++) {
    while (pos[i] - pos[j0] > hi) {
      if (best[j0] - w * pos[j0] < farBest) { farBest = best[j0] - w * pos[j0]; farFrom = j0; }
      j0++;
    }
    if (farFrom >= 0) { best[i] = farBest + w * pos[i] + OVERLONG; from[i] = farFrom; }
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

/** Station spacing along a line outside the grid (m, x k, never below STATION_FLOOR). */
export const STATION_SPACING: [number, number] = [1000, 1500];
const STATION_FLOOR = 600;
/** Preferred spacing: the line track length over STATION_TARGET x k stations, kept within STATION_SPACING. */
const STATION_TARGET = 62;
/** Stations keep this far from a junction (m). */
export const JUNCTION_CLEAR = 200;
/** Stations keep this far from a bridge (m). */
const STATION_CLEAR = 15;

/** A piece of line for station placement: a trunk (parent -1) or a branch off trunk `parent` at chainage sJ. */
export interface StationPiece { pts: Vec2[]; parent: number; sJ: number }

/** Per piece: its chainages, wet runs (bridges) and station chainages. */
export interface PieceStations { cum: number[]; runs: [number, number][]; stations: number[] }

/**
 * Stations along every piece, trunks first (pieces[i] is trunk i for i < number of trunks): spaced by
 * stationChainages, kept off bridges, junctions (`junctions[trunk]`) and motorways (`nearMotorway`). A
 * branch counts its first gap from its trunk's last station before the junction.
 */
export function placeStations(
  pieces: StationPiece[], junctions: number[][], k: number, isWater: IsWater, nearMotorway: (x: number, y: number) => boolean,
): PieceStations[] {
  const stMin = Math.max(STATION_FLOOR, STATION_SPACING[0] * k);
  const stMax = Math.max(STATION_FLOOR * 1.5, STATION_SPACING[1] * k);
  const out: PieceStations[] = [];
  let lineTrack = 0;
  for (const pc of pieces) {
    const cum = cumulative(pc.pts);
    lineTrack += cum[cum.length - 1];
    out.push({ cum, runs: wetRuns(pc.pts, cum, isWater), stations: [] });
  }
  const spacing: Spacing = { min: stMin, max: stMax, ideal: Math.min(stMax, Math.max(stMin, lineTrack / (STATION_TARGET * k))) };
  pieces.forEach((pc, pi) => {
    const { cum, runs } = out[pi];
    const L = cum[cum.length - 1];
    const banned: [number, number][] = runs.map(([a, b]) => [a - STATION_CLEAR, b + STATION_CLEAR]);
    const isTrunk = pc.parent < 0;
    if (isTrunk) for (const s of junctions[pi]) banned.push([s - JUNCTION_CLEAR, s + JUNCTION_CLEAR]);
    // no station hard by a motorway (on foot it is a wall)
    let from = -1;
    for (let c = 0; c <= L + STATION_GRAIN; c += STATION_GRAIN) {
      const q = pointAt(pc.pts, cum, Math.min(c, L));
      const hit = c <= L && nearMotorway(q.x, q.y);
      if (hit && from < 0) from = c;
      if (!hit && from >= 0) { banned.push([from - STATION_GRAIN, c]); from = -1; }
    }
    let prev = 0;
    if (!isTrunk) {
      banned.push([-Infinity, JUNCTION_CLEAR]);
      const before = out[pc.parent].stations.filter((s) => s < pc.sJ);
      prev = (before.length ? before[before.length - 1] : 0) - pc.sJ;
    }
    out[pi].stations = stationChainages(L, prev, banned, spacing);
  });
  return out;
}

