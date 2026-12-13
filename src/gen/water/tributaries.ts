import { dist, norm, polylineLength, projectToPolyline } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import type { Rng } from '../../core/rng';
import { meanderLine, sinuosity } from '../meander';
import type { Course, WaterBody } from '../../model/types';
import { buffer, lerp, riverHalfAt } from './shared';
import type { RiverContext } from './shared';
// Tributaries in river terms: each follows its course (laid out and carved as a valley by the course layout),
// meanders, and joins the main river's actual centreline on a straight final leg at 40 degrees to the flow.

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
/** Hard limits (x k) on how far below the nominal grid's downstream edge the city-bank mouth may lie (spec: 1 to 4 km, with a margin). */
const CITY_TRIB_MOUTH_LIMITS: [number, number] = [1100, 3900];
/** The far-bank mouth lies at least this far (x k) below the city-bank one (spec: 1 km, with a margin). */
const FAR_TRIB_MOUTH_MIN_GAP = 1100;
/** Mouth candidates lie within this chainage (x k) of the course's planned mouth. */
const MOUTH_WINDOW = 800;
/** Tributaries keep this far outside the circle round the nominal grid, metres. */
const GRID_CLEARANCE = 150;
/** Metres of mouth-position error accepted per unit of cosine by which the river turns away from its valley. */
const MOUTH_HEADING_PENALTY = 150;
/** Clear gap kept between a tributary and the canal or a dock, metres. */
const TRIB_CLEARANCE = 40;
const TRIB_ATTEMPTS = 36;

export interface TribContext extends RiverContext {
  /** Nominal grid: centre (Courses.anchor), circumradius, and its downstream edge's chainage on the main course. */
  gridCentre: Vec2;
  gridR: number;
  gridEdgeS: number;
  meanderVariation: number;
  canal: WaterBody | null;
  docks: WaterBody[];
}

/** Build the tributaries the course layout planned ('tributary-city' first, then 'tributary-far'). */
export function buildTributaries(ctx: TribContext, courses: Course[], rng: Rng): WaterBody[] {
  const out: WaterBody[] = [];
  let cityMouthS: number | null = null;
  for (const id of ['tributary-city', 'tributary-far'] as const) {
    const c = courses.find((x) => x.id === id);
    if (!c) continue;
    const lo = id === 'tributary-city'
      ? ctx.gridEdgeS + CITY_TRIB_MOUTH_LIMITS[0] * ctx.k
      : (cityMouthS ?? -Infinity) + FAR_TRIB_MOUTH_MIN_GAP * ctx.k;
    const hi = id === 'tributary-city' ? ctx.gridEdgeS + CITY_TRIB_MOUTH_LIMITS[1] * ctx.k : Infinity;
    const body = buildTributary(ctx, c, rng, Math.max(lo, c.joinS! - MOUTH_WINDOW * ctx.k), Math.min(hi, c.joinS! + MOUTH_WINDOW * ctx.k), out);
    if (id === 'tributary-city') cityMouthS = ctx.course.project(body.centreline[body.centreline.length - 1]).s;
    out.push(body);
  }
  return out;
}

/**
 * One tributary on its course: a mouth on the actual river near the planned one (in [sLo, sHi] of main-course
 * chainage, where the river runs most nearly along its valley), the course up to the final leg as the axis,
 * meandered, then the straight leg onto the river centreline. Several attempts (other draws, then other mouth
 * vertices) are made until it has the sinuosity, stays on its bank and clears the grid, canal, docks and the
 * other tributaries; the last attempt is kept if none does.
 */
function buildTributary(ctx: TribContext, course: Course, rng: Rng, sLo: number, sHi: number, others: WaterBody[]): WaterBody {
  const pts = ctx.riverPts;
  const source = course.pts[0];
  const home = ctx.region(source);
  const flowAt = (i: number): Vec2 => {
    const a = pts[Math.max(0, i - 4)], b = pts[Math.min(pts.length - 1, i + 4)];
    return norm({ x: b.x - a.x, y: b.y - a.y });
  };
  const maxHalf = Math.max(...ctx.riverWidth) / 2;
  /** Within the river's half width plus `extra` (the exact half width is only looked up where it could matter). */
  const nearRiver = (q: Vec2, extra: number): boolean => {
    const dr = ctx.riverDist(q);
    return dr < maxHalf + extra && dr < riverHalfAt(ctx, q) + extra;
  };
  const clearOf = (q: Vec2, wid: number): boolean =>
    ctx.docks.every((d) => projectToPolyline(d.centreline, q).dist >= d.width[0] / 2 + wid / 2 + TRIB_CLEARANCE + 20) &&
    (!ctx.canal || projectToPolyline(ctx.canal.centreline, q).dist >= ctx.canal.width[0] / 2 + wid / 2 + TRIB_CLEARANCE) &&
    others.every((o) => projectToPolyline(o.centreline, q).dist >= TRIB_WIDTH[1] + TRIB_CLEARANCE);

  // mouth candidates: river vertices whose final leg starts on the tributary's own bank, best first
  interface Mouth { i: number; pt: Vec2; legStart: Vec2 }
  const scored: { m: Mouth; score: number; ok: boolean; inWindow: boolean }[] = [];
  for (let i = 4; i < pts.length - 4; i++) {
    const f = flowAt(i);
    const pt = pts[i];
    const pr = ctx.course.project(pt);
    const inWindow = pr.s >= sLo && pr.s <= sHi;
    // the leg arrives at the flow turned 40 degrees towards the home bank
    let legStart: Vec2 | null = null;
    for (const sg of [1, -1]) {
      const h = { x: f.x * LEG_COS - sg * f.y * LEG_SIN, y: sg * f.x * LEG_SIN + f.y * LEG_COS };
      const q = { x: pt.x - h.x * CONFLUENCE_LEG, y: pt.y - h.y * CONFLUENCE_LEG };
      if (ctx.region(q) === home && (legStart === null)) legStart = q;
    }
    const ok = inWindow && legStart !== null && !nearRiver(legStart, 40) && clearOf(pt, TRIB_WIDTH[1]) && clearOf(legStart, TRIB_WIDTH[1]);
    const ct = ctx.course.tangentAt(pr.s);
    const score = Math.abs(pr.s - course.joinS!) + MOUTH_HEADING_PENALTY * (1 - (f.x * ct.x + f.y * ct.y));
    scored.push({ m: { i, pt, legStart: legStart ?? pt }, score, ok, inWindow });
  }
  scored.sort((p, q) => p.score - q.score || p.m.i - q.m.i);
  const good = scored.filter((o) => o.ok);
  const windowed = scored.filter((o) => o.inWindow);
  const cands = (good.length ? good : windowed.length ? windowed : scored).slice(0, 12).map((o) => o.m);

  const sinLo = ctx.size < TRIB_SMALL_SIZE ? TRIB_SINUOSITY_SMALL_MIN : TRIB_SINUOSITY[0];
  const sinHi = TRIB_SINUOSITY[1];
  const widthAt = (u: number): number => lerp(TRIB_WIDTH[0], TRIB_WIDTH[1], u);
  let last: WaterBody | null = null;
  for (let attempt = 0; attempt < TRIB_ATTEMPTS; attempt++) {
    const { pt: mouth, legStart } = cands[Math.floor(attempt / 3) % cands.length];
    // axis: the course from its source to where it passes nearest the leg's start, then on to the leg's start
    const cut = projectToPolyline(course.pts, legStart).s;
    const axis: Vec2[] = [];
    let acc = 0;
    for (let i = 0; i < course.pts.length; i++) {
      if (i > 0) acc += dist(course.pts[i - 1], course.pts[i]);
      if (acc > cut - 150 * ctx.k && i > 1) break;
      axis.push(course.pts[i]);
    }
    axis.push(legStart);
    smooth(axis, 3);
    const targetSin = rng.range(sinLo + TRIB_SINUOSITY_MARGIN, sinHi - TRIB_SINUOSITY_MARGIN);
    const axisLen = polylineLength(axis);
    // total arc wanted, less the straight leg, over the distance meanderLine's ends are apart
    const legLen = dist(legStart, mouth);
    const arcWanted = targetSin * dist(source, mouth) - legLen;
    const meandered = meanderLine(axis, (s) => widthAt(s / axisLen), rng, {
      sinuosity: Math.max(1, arcWanted / dist(source, legStart)), variation: ctx.meanderVariation,
      maxOffset: Math.max(50, course.halfWidth - 50 * ctx.k),
    });
    const cl = meandered.concat([mouth]);
    const cum: number[] = [0];
    for (let i = 1; i < cl.length; i++) cum.push(cum[i - 1] + dist(cl[i - 1], cl[i]));
    const total = cum[cum.length - 1];
    const wid = cum.map((c) => widthAt(c / total));
    last = { id: course.id, kind: 'tributary', centreline: cl, width: wid, polygon: buffer(cl, wid) };

    const sin = sinuosity(cl);
    if (sin < sinLo || sin > sinHi) continue;
    let ok = true;
    for (let i = 0; i < cl.length && ok; i++) {
      const p = cl[i];
      if (p.x < 0 || p.y < 0 || p.x > ctx.size || p.y > ctx.size) ok = false;
      else if (cum[i] < total - 400 && (ctx.region(p) !== home || nearRiver(p, wid[i] / 2 + 20))) ok = false;
      else if (dist(p, ctx.gridCentre) < ctx.gridR + GRID_CLEARANCE * ctx.k) ok = false;
      else if (!clearOf(p, wid[i])) ok = false;
    }
    if (ok) return last;
  }
  return last!;
}

/** Three-point smoothing passes, ends fixed. */
function smooth(pts: Vec2[], passes: number): void {
  for (let pass = 0; pass < passes; pass++) {
    const prev = pts.map((q) => ({ x: q.x, y: q.y }));
    for (let i = 1; i < pts.length - 1; i++) {
      pts[i] = { x: 0.25 * prev[i - 1].x + 0.5 * prev[i].x + 0.25 * prev[i + 1].x, y: 0.25 * prev[i - 1].y + 0.5 * prev[i].y + 0.25 * prev[i + 1].y };
    }
  }
}
