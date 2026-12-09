import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { datan2, dcos, dsin } from '../core/dmath';
import { dist, norm, perp, pointAtChainage, polylineLength, projectToPolyline, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { selfCrosses } from './geomutil';
// Seeded river course layout: which map edges the rivers enter and leave by, the smooth courses between
// them, the city anchor and bank, and the tributary courses. Pure geometry: terrain is carved from this.

export type Edge = 0 | 1 | 2 | 3; // 0 top (y=0), 1 right, 2 bottom, 3 left
export type CourseKind = 'glasgow' | 'pittsburgh';
export interface Course {
  id: 'river' | 'river-b' | 'tributary-city' | 'tributary-far';
  /** Upstream -> downstream, ~50 m spacing, smooth. */
  pts: Vec2[];
  /** Valley floor half-width (m). */
  halfWidth: number;
  /**
   * River width multiplier: 1 for 'river' and the tributaries (which keep their own stage-1 width profile),
   * PITT_UPSTREAM_WIDTH for 'river-b'. In a Pittsburgh-like city 'river' above `river-b.joinS` is upstream
   * river A and takes PITT_UPSTREAM_WIDTH too; the router applies that from the chainage.
   */
  widthScale: number;
  /** Chainage on 'river' where this course joins it. */
  joinS?: number;
}
export interface Courses {
  kind: CourseKind;
  size: number;
  /** 'river' first. */
  courses: Course[];
  /** One per upstream river ('river' first). */
  entry: { p: Vec2; edge: Edge }[];
  exit: { p: Vec2; edge: Edge };
  /** Pittsburgh-like only. */
  confluence?: Vec2;
  /** Nominal centre point on the city bank. */
  anchor: Vec2;
  /** +1: city bank on the left of the downstream tangent (screen y-down: left = rotate tangent -90 deg). */
  cityNormalSign: 1 | -1;
  /** Total floor fall along 'river', 15-25 m. */
  fall: number;
  /** Layout tries used (Pittsburgh wedge retry, then the Glasgow-like fallback). */
  attempts: number;
}

const PI = 3.141592653589793;
const DEG = PI / 180;
/** Grid street spacing along the grid axis and across it (metres); the centre grid is gridDims cells of these. */
export const GRID_DU = 110;
export const GRID_DV = 140;

/** Grid cell counts: 14 x 11 at full size (1540 m x 1540 m), scaled down for small cities. */
export function gridDims(size: number): { nu: number; nv: number } {
  const k = Math.min(1, size / 15000);
  return { nu: Math.max(4, Math.round(14 * k)), nv: Math.max(3, Math.round(11 * k)) };
}

/** Share of cities drawn Pittsburgh-like (some fall back to Glasgow-like when the point can't hold the grid). */
const PITT_SHARE = 0.25;
/** Pittsburgh-like layout tries: the first plus up to 6 retries, then Glasgow-like. */
const PITT_TRIES = 7;
/** Default smallest angle (degrees) between the two upstream rivers round the point. */
const WEDGE_MIN_DEG = 90;
/** Grid footprint margin (m) kept clear of every course on the point. */
const GRID_FIT_MARGIN = 30;
/** Width multiplier of a Pittsburgh-like upstream river. */
const PITT_UPSTREAM_WIDTH = 0.7;
/** Floor fall along 'river' (m). */
const FALL: [number, number] = [15, 25];
/** Main valley floor half-width (m, x k). */
const MAIN_HALF_WIDTH = 950;
/** Tributary valley floor half-width (m, x k); the Pittsburgh-like small tributary uses the low end. */
const TRIB_HALF_WIDTH: [number, number] = [250, 400];
const SMALL_TRIB_HALF_WIDTH: [number, number] = [250, 300];
/** Entry/exit points keep this fraction of the size from a corner (rule 0.15, with a margin). */
const CORNER_FRAC = 0.16;
/** Entry/exit points are at least this far apart round the middle (degrees; rule 90, with a margin). */
const MIN_GAP_DEG = 92;
/** Via point / confluence lies within this fraction of the size from the middle (rule 0.15). */
const VIA_FRAC = 0.08;
/** Rivers keep this far (x k) off the map edges except within EDGE_FREE (x k) of their ends. */
const EDGE_CLEAR = 300;
const EDGE_FREE = 1000;
/** Anchor offset from the river (m, x k) and the accepted distance to the nearest course. */
const ANCHOR_OFFSET = 880;
const ANCHOR_RANGE: [number, number] = [780, 980];
/** Course resampling step (m). */
const STEP = 50;
/** Stage-1 tributary distances along chainage (m, x k): city-bank mouth below the grid's downstream edge, far-bank mouth below that. */
const CITY_MOUTH: [number, number] = [2000, 2800];
const FAR_MOUTH_GAP: [number, number] = [1400, 2000];
const FAR_MOUTH_GAP_MIN = 1100;
/** No tributary mouth within this chainage (x k) of the river's exit. */
const MOUTH_TAIL = 1300;
/** Tributary source position in the mouth's frame (x k): along the flow (negative = upstream) and off the river. */
const CITY_SOURCE_ALONG: [number, number] = [-1500, 0];
const CITY_SOURCE_OFF: [number, number] = [3500, 4500];
const FAR_SOURCE_ALONG: [number, number] = [-2200, 0];
const FAR_SOURCE_OFF: [number, number] = [2600, 3600];
/** A source is at least this far (x k) from the river (stage 1). */
const TRIB_MIN_SOURCE_DIST = 2000;
/** Straight final leg of a tributary (m, x k) and its angle to the flow (stage 1: 40 deg, rule <= 70). */
const CONFLUENCE_LEG = 300;
const CONFLUENCE_ANGLE = 40 * DEG;
/** Tributaries keep this far (x k) outside the circle round the grid (stage 1). */
const GRID_CLEARANCE = 150;
const TRIB_TRIES = 24;
const GLASGOW_TRIES = 24;
const EDGE_POS_TRIES = 60;

const edgePoint = (e: Edge, t: number, size: number): Vec2 =>
  e === 0 ? { x: t * size, y: 0 } : e === 1 ? { x: size, y: t * size } : e === 2 ? { x: t * size, y: size } : { x: 0, y: t * size };
const inward = (e: Edge): Vec2 => (e === 0 ? { x: 0, y: 1 } : e === 1 ? { x: -1, y: 0 } : e === 2 ? { x: 0, y: -1 } : { x: 1, y: 0 });
const edgeDist = (p: Vec2, size: number): number => Math.min(p.x, p.y, size - p.x, size - p.y);
const addv = (a: Vec2, b: Vec2, s = 1): Vec2 => ({ x: a.x + b.x * s, y: a.y + b.y * s });
const subv = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });

/** Angle (radians, [0, PI]) between two points as seen from the map middle. */
function gapAroundMiddle(a: Vec2, b: Vec2, size: number): number {
  const m = size / 2;
  let d = Math.abs(datan2(a.y - m, a.x - m) - datan2(b.y - m, b.x - m));
  if (d > PI) d = 2 * PI - d;
  return d;
}

/** Uniform point in the disc of radius r round c. */
function discPoint(rng: Rng, c: Vec2, r: number): Vec2 {
  const rr = r * Math.sqrt(rng.next()), a = rng.range(0, 2 * PI);
  return { x: c.x + rr * dcos(a), y: c.y + rr * dsin(a) };
}

/**
 * Cubic Hermite curve through `knots` with unit tangents `dirs` (scaled by each span's chord), resampled to
 * equal steps of at most STEP metres along its length. Every knot is a vertex of the result.
 */
function hermite(knots: Vec2[], dirs: Vec2[]): Vec2[] {
  const out: Vec2[] = [{ x: knots[0].x, y: knots[0].y }];
  const DENSE = 200;
  for (let i = 1; i < knots.length; i++) {
    const p0 = knots[i - 1], p1 = knots[i];
    const c = dist(p0, p1);
    const m0 = { x: dirs[i - 1].x * c, y: dirs[i - 1].y * c }, m1 = { x: dirs[i].x * c, y: dirs[i].y * c };
    const dense: Vec2[] = [];
    for (let j = 0; j <= DENSE; j++) {
      const t = j / DENSE, t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
      dense.push({ x: h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x, y: h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y });
    }
    const L = polylineLength(dense);
    const n = Math.max(1, Math.ceil(L / STEP));
    for (let j = 1; j < n; j++) out.push(pointAtChainage(dense, (L * j) / n).pt);
    out.push({ x: p1.x, y: p1.y });
  }
  return out;
}

/** Straight line a -> b at steps of at most STEP metres (a excluded, b included). */
function straight(a: Vec2, b: Vec2): Vec2[] {
  const n = Math.max(1, Math.ceil(dist(a, b) / STEP));
  const out: Vec2[] = [];
  for (let j = 1; j <= n; j++) out.push({ x: a.x + ((b.x - a.x) * j) / n, y: a.y + ((b.y - a.y) * j) / n });
  return out;
}

/** True when every point beyond EDGE_FREE x k (chainage) of either end keeps EDGE_CLEAR x k off the map edges. */
function clearOfEdges(pts: Vec2[], size: number, k: number): boolean {
  const L = polylineLength(pts);
  let s = 0;
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) s += dist(pts[i - 1], pts[i]);
    if (s < EDGE_FREE * k || s > L - EDGE_FREE * k) continue;
    if (edgeDist(pts[i], size) < EDGE_CLEAR * k) return false;
  }
  return true;
}

/** True when polylines a and b cross, ignoring the last `skipA` segments of a. */
function crosses(a: Vec2[], b: Vec2[], skipA = 0): boolean {
  for (let i = 1; i < a.length - skipA; i++) {
    for (let j = 1; j < b.length; j++) if (segIntersect(a[i - 1], a[i], b[j - 1], b[j])) return true;
  }
  return false;
}

/** Chainage of the knot vertex `knot` in a hermite() result (exact match; 0 if absent). */
const vertexChainage = (pts: Vec2[], knot: Vec2): number => {
  let s = 0;
  for (let i = 1; i < pts.length; i++) {
    s += dist(pts[i - 1], pts[i]);
    if (pts[i].x === knot.x && pts[i].y === knot.y) return s;
  }
  return 0;
};

/** Draw edge positions for the given edges so every pair is >= MIN_GAP_DEG apart round the middle. */
function drawEnds(rng: Rng, edges: Edge[], size: number): Vec2[] | null {
  for (let tr = 0; tr < EDGE_POS_TRIES; tr++) {
    const ps = edges.map((e) => edgePoint(e, rng.range(CORNER_FRAC, 1 - CORNER_FRAC), size));
    let ok = true;
    for (let i = 0; i < ps.length && ok; i++) {
      for (let j = i + 1; j < ps.length; j++) if (gapAroundMiddle(ps[i], ps[j], size) < MIN_GAP_DEG * DEG) ok = false;
    }
    if (ok) return ps;
  }
  return null;
}

/**
 * A tributary joining `river` at chainage sM from the bank `bank` (+1 left of the flow): a smooth descent from
 * a source placed in the mouth's frame, then a straight CONFLUENCE_LEG arriving CONFLUENCE_ANGLE to the flow.
 * Null when no draw keeps it on its bank, off the map edges, clear of the grid circle and of `avoid`.
 */
function buildTributary(
  rng: Rng, size: number, k: number, river: Vec2[], sM: number, bank: 1 | -1,
  along: [number, number], off: [number, number], gridCentre: Vec2, gridR: number, avoid: Vec2[][],
): Vec2[] | null {
  const { pt: P, dir: T } = pointAtChainage(river, sM);
  const n = { x: perp(T).x * bank, y: perp(T).y * bank };
  const dEnd = norm({ x: T.x * dcos(CONFLUENCE_ANGLE) - n.x * dsin(CONFLUENCE_ANGLE), y: T.y * dcos(CONFLUENCE_ANGLE) - n.y * dsin(CONFLUENCE_ANGLE) });
  const legStart = addv(P, dEnd, -CONFLUENCE_LEG * k);
  for (let tr = 0; tr < TRIB_TRIES; tr++) {
    // later tries pull the source in towards the river (never below the stage-1 minimum)
    const shrink = 1 - (0.35 * tr) / TRIB_TRIES;
    const o = Math.max(TRIB_MIN_SOURCE_DIST + 200, rng.range(off[0], off[1]) * shrink) * k;
    const a = rng.range(along[0], along[1]) * k;
    const src = addv(addv(P, n, o), T, a);
    if (edgeDist(src, size) < EDGE_CLEAR * k + 50) continue;
    const pts = [...hermite([src, legStart], [norm(subv(legStart, src)), dEnd]), ...straight(legStart, P)];
    let ok = !selfCrosses(pts) && !crosses(pts, river, 1) && avoid.every((q) => !crosses(pts, q));
    const srcProj = projectToPolyline(river, src);
    if (srcProj.side !== bank || srcProj.dist < TRIB_MIN_SOURCE_DIST * k) ok = false;
    for (let i = 0; i < pts.length - 1 && ok; i++) {
      const p = pts[i];
      if (edgeDist(p, size) < EDGE_CLEAR * k) ok = false;
      else if (dist(p, gridCentre) < gridR + GRID_CLEARANCE * k) ok = false;
      else if (projectToPolyline(river, p).side !== bank) ok = false;
    }
    if (ok) return pts;
  }
  return null;
}

const nearestDist = (p: Vec2, lines: Vec2[][]): number => Math.min(...lines.map((l) => projectToPolyline(l, p).dist));

/** Half-extents of the grid footprint (along the river, across it) and the radius of its circle. */
function gridHalf(size: number): { hu: number; hv: number; r: number } {
  const { nu, nv } = gridDims(size);
  const hu = (nu * GRID_DU) / 2, hv = (nv * GRID_DV) / 2;
  return { hu, hv, r: Math.sqrt(hu * hu + hv * hv) };
}

type Layout = Omit<Courses, 'size' | 'fall' | 'attempts'>;

/** Glasgow-like: one river from entry through a via point near the middle to exit; city-bank and far-bank tributaries. */
function layoutGlasgow(rng: Rng, size: number, k: number, straightAcross: boolean): Layout | null {
  const mid = { x: size / 2, y: size / 2 };
  let entryEdge: Edge, exitEdge: Edge, ends: Vec2[] | null, via: Vec2;
  if (straightAcross) {
    entryEdge = 3; exitEdge = 1; ends = [edgePoint(3, 0.5, size), edgePoint(1, 0.5, size)]; via = mid;
  } else {
    entryEdge = rng.int(0, 3) as Edge;
    exitEdge = ((entryEdge + rng.int(1, 3)) % 4) as Edge;
    ends = drawEnds(rng, [entryEdge, exitEdge], size);
    via = discPoint(rng, mid, VIA_FRAC * size);
  }
  if (!ends) return null;
  const [entry, exit] = ends;
  const viaDir = norm(addv(norm(subv(via, entry)), norm(subv(exit, via))));
  const river = hermite([entry, via, exit], [inward(entryEdge), viaDir, { x: -inward(exitEdge).x, y: -inward(exitEdge).y }]);
  if (selfCrosses(river) || !clearOfEdges(river, size, k)) return null;
  const L = polylineLength(river);
  const sign: 1 | -1 = rng.chance(0.5) ? 1 : -1;
  const g = gridHalf(size);

  // tributary mouths at stage-1 distances along chainage; squeezed (then the anchor moved upstream) on short reaches
  let sA = vertexChainage(river, via);
  let offCity = rng.range(CITY_MOUTH[0], CITY_MOUTH[1]) * k;
  let gap = rng.range(FAR_MOUTH_GAP[0], FAR_MOUTH_GAP[1]) * k;
  const avail = L - MOUTH_TAIL * k - sA - g.hu;
  if (offCity + gap > avail) gap = Math.max(FAR_MOUTH_GAP_MIN * k, avail - offCity);
  if (offCity + gap > avail) offCity = Math.max(CITY_MOUTH[0] * k, avail - gap);
  if (offCity + gap > avail) sA -= offCity + gap - avail;
  if (sA < 0.2 * L) return null;

  const { pt, dir } = pointAtChainage(river, sA);
  const anchor = addv(pt, perp(dir), sign * ANCHOR_OFFSET * k);
  const dA = projectToPolyline(river, anchor).dist;
  if (dA < ANCHOR_RANGE[0] * k + 20 * k || edgeDist(anchor, size) < g.r) return null;

  const sCity = sA + g.hu + offCity, sFar = sCity + gap;
  const city = buildTributary(rng, size, k, river, sCity, sign, CITY_SOURCE_ALONG, CITY_SOURCE_OFF, anchor, g.r, []);
  if (!city) return null;
  const far = buildTributary(rng, size, k, river, sFar, (-sign) as 1 | -1, FAR_SOURCE_ALONG, FAR_SOURCE_OFF, anchor, g.r, [city]);
  if (!far) return null;
  const courses: Course[] = [
    { id: 'river', pts: river, halfWidth: MAIN_HALF_WIDTH * k, widthScale: 1 },
    { id: 'tributary-city', pts: city, halfWidth: rng.range(TRIB_HALF_WIDTH[0], TRIB_HALF_WIDTH[1]) * k, widthScale: 1, joinS: sCity },
    { id: 'tributary-far', pts: far, halfWidth: rng.range(TRIB_HALF_WIDTH[0], TRIB_HALF_WIDTH[1]) * k, widthScale: 1, joinS: sFar },
  ];
  const all = courses.map((c) => c.pts);
  const dNear = nearestDist(anchor, all);
  if (dNear < ANCHOR_RANGE[0] * k || dNear > ANCHOR_RANGE[1] * k) return null;
  return { kind: 'glasgow', courses, entry: [{ p: entry, edge: entryEdge }], exit: { p: exit, edge: exitEdge }, anchor, cityNormalSign: sign };
}

/**
 * Pittsburgh-like: upstream rivers A ('river') and B ('river-b') from two edges meet at a confluence near the
 * middle and leave by a third edge. The anchor sits on the point between A and B, 880 m x k from the nearer;
 * null when the wedge is narrower than wedgeMinDeg or the grid footprint doesn't fit on the point.
 */
function layoutPittsburgh(rng: Rng, size: number, k: number, wedgeMinDeg: number): Layout | null {
  const mid = { x: size / 2, y: size / 2 };
  const exitEdge = rng.int(0, 3) as Edge;
  const others = ([0, 1, 2, 3] as Edge[]).filter((e) => e !== exitEdge);
  others.splice(rng.int(0, 2), 1);
  const drawn = drawEnds(rng, [others[0], others[1], exitEdge], size);
  if (!drawn) return null;
  const exit = drawn[2];
  // river A (the through river) is the upstream entry more nearly opposite the exit; B joins it from the side
  const aFirst = gapAroundMiddle(drawn[0], exit, size) >= gapAroundMiddle(drawn[1], exit, size);
  const [entA, entB] = aFirst ? [drawn[0], drawn[1]] : [drawn[1], drawn[0]];
  const [edgeA, edgeB] = aFirst ? [others[0], others[1]] : [others[1], others[0]];
  const C = discPoint(rng, mid, VIA_FRAC * size);
  const out = norm(subv(exit, C));
  const tC = norm(addv(norm(subv(C, entA)), out));
  const tB = norm(subv(C, entB));
  const outward = { x: -inward(exitEdge).x, y: -inward(exitEdge).y };
  const river = hermite([entA, C, exit], [inward(edgeA), tC, outward]);
  const riverB = hermite([entB, C], [inward(edgeB), tB]);
  if (selfCrosses(river) || selfCrosses(riverB) || crosses(riverB, river, 2)) return null;
  if (!clearOfEdges(river, size, k) || !clearOfEdges(riverB, size, k)) return null;
  const sC = vertexChainage(river, C);
  const Lb = polylineLength(riverB);

  // the wedge between the upstream rivers that doesn't hold the downstream river
  const probe = 1200 * k;
  const ang = (p: Vec2): number => datan2(p.y - C.y, p.x - C.x);
  const aA = ang(pointAtChainage(river, sC - probe).pt), aB = ang(pointAtChainage(riverB, Lb - probe).pt);
  const aX = ang(pointAtChainage(river, sC + probe).pt);
  const ccw = (from: number, to: number): number => { let d = (to - from) % (2 * PI); if (d < 0) d += 2 * PI; return d; };
  const dAB = ccw(aA, aB);
  const xInside = ccw(aA, aX) < dAB;
  const wedge = xInside ? 2 * PI - dAB : dAB;
  if (wedge < wedgeMinDeg * DEG) return null;
  const bis = xInside ? aA - wedge / 2 : aA + wedge / 2;

  // Anchor: ANCHOR_OFFSET x k off one upstream river into the wedge, on the wedge side of both, no nearer than that
  // to any reach, with the grid footprint (aligned with that river) clear of every course by GRID_FIT_MARGIN.
  // Candidates nearest the confluence first, so the city sits as far out on the point as the grid allows.
  const g = gridHalf(size);
  const lines = [river, riverB];
  const upA = river.slice(0, river.findIndex((p) => p.x === C.x && p.y === C.y) + 1);
  const ups = [upA, riverB];
  const inWedge = addv(C, { x: dcos(bis), y: dsin(bis) }, (ANCHOR_OFFSET * k) / Math.max(0.1, dsin(wedge / 2)));
  const sides = ups.map((l) => projectToPolyline(l, inWedge).side);
  const cands: { p: Vec2; u: Vec2; d: number; i: number; s: number }[] = [];
  for (let i = 0; i < 2; i++) {
    const L = polylineLength(ups[i]);
    for (let s = L - 200 * k; s >= Math.max(0, L - 0.3 * size); s -= STEP) {
      const { pt, dir } = pointAtChainage(ups[i], s);
      const p = addv(pt, perp(dir), sides[i] * ANCHOR_OFFSET * k);
      cands.push({ p, u: dir, d: dist(p, C), i, s });
    }
  }
  cands.sort((a, b) => a.d - b.d || a.i - b.i || b.s - a.s);
  const boxClear = (c: Vec2, u: Vec2): boolean => {
    const v = perp(u);
    const corner = (a: number, b: number): Vec2 => ({ x: c.x + u.x * a + v.x * b, y: c.y + u.y * a + v.y * b });
    const box = [corner(-g.hu, -g.hv), corner(g.hu, -g.hv), corner(g.hu, g.hv), corner(-g.hu, g.hv)];
    for (let i = 0; i < 4; i++) {
      const p = box[i], q = box[(i + 1) % 4];
      const n = Math.ceil(dist(p, q) / 20);
      for (let j = 0; j <= n; j++) {
        const s = { x: p.x + ((q.x - p.x) * j) / n, y: p.y + ((q.y - p.y) * j) / n };
        if (edgeDist(s, size) < 0 || nearestDist(s, lines) < GRID_FIT_MARGIN) return false;
      }
    }
    return true;
  };
  let anchor: Vec2 | null = null;
  for (const c of cands) {
    if (edgeDist(c.p, size) <= 0) continue;
    if (ups.some((l, i) => projectToPolyline(l, c.p).side !== sides[i])) continue;
    const dn = nearestDist(c.p, lines);
    if (dn < ANCHOR_RANGE[0] * k + 20 * k || dn > ANCHOR_RANGE[1] * k - 20 * k) continue;
    if (boxClear(c.p, c.u)) { anchor = c.p; break; }
  }
  if (!anchor) return null;
  const sign = projectToPolyline(river, anchor).side;

  const courses: Course[] = [
    { id: 'river', pts: river, halfWidth: MAIN_HALF_WIDTH * k, widthScale: 1 },
    { id: 'river-b', pts: riverB, halfWidth: MAIN_HALF_WIDTH * k, widthScale: PITT_UPSTREAM_WIDTH, joinS: sC },
  ];
  // at most one small tributary (seeded 50%), joining the joined river below the confluence on either bank
  if (rng.chance(0.5)) {
    const L = polylineLength(river);
    const bank: 1 | -1 = rng.chance(0.5) ? 1 : -1;
    const sM = Math.min(sC + g.hu + rng.range(CITY_MOUTH[0], CITY_MOUTH[1]) * k, L - MOUTH_TAIL * k);
    const pts = sM > sC + g.r ? buildTributary(rng, size, k, river, sM, bank, FAR_SOURCE_ALONG, FAR_SOURCE_OFF, anchor, g.r, [riverB]) : null;
    if (pts) courses.push({ id: 'tributary-far', pts, halfWidth: rng.range(SMALL_TRIB_HALF_WIDTH[0], SMALL_TRIB_HALF_WIDTH[1]) * k, widthScale: 1, joinS: sM });
  }
  return {
    kind: 'pittsburgh', courses, entry: [{ p: entA, edge: edgeA }, { p: entB, edge: edgeB }], exit: { p: exit, edge: exitEdge },
    confluence: C, anchor, cityNormalSign: sign,
  };
}

/**
 * Seeded course layout for a map of `size` metres. `opts` is for tests only: force a Pittsburgh-like draw,
 * and/or demand a wider wedge between the upstream rivers (degrees).
 */
export function layoutCourses(seed: number, size: number, opts?: { forcePittsburgh?: boolean; wedgeMinDeg?: number }): Courses {
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'courses'));
  const pitt = rng.chance(PITT_SHARE) || opts?.forcePittsburgh === true;
  const fall = rng.range(FALL[0], FALL[1]);
  let attempts = 0;
  if (pitt) {
    const wedgeMin = opts?.wedgeMinDeg ?? WEDGE_MIN_DEG;
    for (let i = 0; i < PITT_TRIES; i++) {
      attempts++;
      const l = layoutPittsburgh(makeRng(deriveSeed(seed, `courses-pittsburgh-${i}`)), size, k, wedgeMin);
      if (l) return { ...l, size, fall, attempts };
    }
  }
  attempts++;
  const grng = makeRng(deriveSeed(seed, 'courses-glasgow'));
  for (let i = 0; i < GLASGOW_TRIES; i++) {
    const l = layoutGlasgow(grng, size, k, false);
    if (l) return { ...l, size, fall, attempts };
  }
  const l = layoutGlasgow(grng, size, k, true);
  if (!l) throw new Error(`layoutCourses: no layout for seed ${seed} size ${size}`);
  return { ...l, size, fall, attempts };
}
