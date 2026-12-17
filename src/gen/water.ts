import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import { norm, perp, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import { datan2, dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';
import { heightAt } from './terrain';
import { buildRiverSide } from './riverside';
import { floorLevelAt, makeRiverFrame } from './riverframe';
import type { RiverFrame } from './riverframe';
import { meanderLine } from './meander';
import { gridHalf } from './courses';
import { buffer, lerp } from './water/shared';
import type { RiverContext } from './water/shared';
import { canalJunction, placeDocks, routeCanal, routeLinkCanal } from './water/canal';
import type { CanalRoute } from './water/canal';
import { buildTributaries } from './water/tributaries';
export { CANAL_MIN_RADIUS, CANAL_CONTOUR_TOL } from './water/canal';
export { CONFLUENCE_MAX_ANGLE, TRIB_SINUOSITY } from './water/tributaries';
import type { Course, Terrain, WaterBody, WaterNode, WaterEdge } from '../model/types';

const STEP = 50; // centreline sampling, metres
const MASK_CELL = 10;
const LOCK_DROP = 6; // metres of level change that forces a lock
const MIN_LOCK_DROP = 4;
/** Longest gap between canal vertices, metres, and the most height they may differ by (up to CANAL_VERTEX_SPLITS pieces). */
const CANAL_VERTEX_GAP = 25;
const CANAL_VERTEX_RISE = 0.4;
const CANAL_VERTEX_SPLITS = 16;

/**
 * The canal with points inserted so no segment is longer than CANAL_VERTEX_GAP or (within CANAL_VERTEX_SPLITS
 * pieces) rises more than CANAL_VERTEX_RISE: locks stand on vertices, and on a steep flight the drops either side
 * of one must both reach MIN_LOCK_DROP.
 */
function densify(t: Terrain, pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const rise = Math.abs(heightAt(t, b.x, b.y) - heightAt(t, a.x, a.y));
    const m = Math.max(Math.ceil(dist(a, b) / CANAL_VERTEX_GAP), Math.min(CANAL_VERTEX_SPLITS, Math.ceil(rise / CANAL_VERTEX_RISE)));
    for (let j = 1; j < m; j++) out.push({ x: a.x + ((b.x - a.x) * j) / m, y: a.y + ((b.y - a.y) * j) / m });
    out.push(b);
  }
  return out;
}
/** No pound between locks (or an end) may vary in level by more than this, metres. */
const LOCK_MAX_SPAN = 8;
const CANAL_LANDING_STEP = 800;
const RIVER_LANDING_STEP = 1000;
/** Arc length / valley length of the main river, drawn per seed from this range. */
export const RIVER_SINUOSITY: [number, number] = [1.3, 1.6];
const SINUOSITY_MARGIN = 0.03;
/** Bends tighten within this distance (x k) of the city centre. */
export const CENTRE_TIGHT_R = 2500;
/**
 * Bend-to-bend variation of the meanders (meanderLine's `variation`) rises from 0 at k = MEANDER_VARIATION_K[0]
 * to 1 at k = MEANDER_VARIATION_K[1]. Small maps keep the regular pre-version-2 meanders: their canal,
 * tributary and dock searches are tuned to them (with the varied river the canal search at size 4000
 * seed 7 ran for 30 s).
 */
const MEANDER_VARIATION_K: [number, number] = [0.5, 0.9];
/** Furthest the varied main river may swing from its axis (m, x k): inside the terrain's 950 m valley floor, less the axis wobble. */
const RIVER_MAX_OFFSET = 820;
/** Floor gradient for meander flatness: measured over +-GRAD_HALF m, its maximum sampled every GRAD_STEP m. */
const GRAD_HALF = 250;
const GRAD_STEP = 100;

export interface Water {
  bodies: WaterBody[];
  graph: { nodes: WaterNode[]; edges: WaterEdge[] };
  isWater(x: number, y: number): boolean;
  /** Water in any raster cell the segment a-b passes through (exact: a thin sliver cannot fall between samples). */
  segmentWet(a: Vec2, b: Vec2): boolean;
  /** Water other than the canal (rivers, tributaries, docks): the city grid stays out of it and bridges the canal. */
  isOpenWater(x: number, y: number): boolean;
  /** 1 on the city's region (region 0, where the centre is placed), -1 on every other: stage-1 readers keep working. */
  side(p: Vec2): 1 | -1;
  /** Land region cut out by the river bodies: 0 is the city's (anchor's) region. */
  region(p: Vec2): number;
  /** Frame of the 'river' body's actual centreline (normal towards the city bank). */
  frame: RiverFrame;
  /** Frame of the 'river-b' body's actual centreline (Pittsburgh-like only; its normal sign means nothing). */
  frameB?: RiverFrame;
  /** Distance in metres from p to the river centreline. */
  riverDist(p: Vec2): number;
  /**
   * The canal's main pound: where it begins (chainage along the canal: 0 at a Glasgow-like canal's upper end, after
   * the climbing flight on a link), its length (m) and the band it holds, in metres either side of its level. The
   * band is CANAL_CONTOUR_TOL (less a margin) wherever the terrain allows (full size) and wider on small, rugged maps.
   */
  canalPound?: { start: number; length: number; band: number };
  /** Pittsburgh-like link canal only: it runs from 'river' vertex aIdx to 'river-b' vertex bIdx. */
  canalLink?: { aIdx: number; bIdx: number };
}


/** River width by fraction of the map width: 250 m at the west mouth down to 120 m in the east. */
function riverWidth(u: number): number {
  if (u <= 0.25) return lerp(250, 190, u / 0.25);
  if (u <= 0.33) return lerp(190, 150, (u - 0.25) / 0.08);
  return lerp(150, 120, (u - 0.33) / 0.67);
}


/** A nonzero-winding water mask of the polygons on a MASK_CELL grid (exported for the journey planner's snapping). */
export function rasterise(polys: Vec2[][], size: number): { isWater(x: number, y: number): boolean; segmentWet(a: Vec2, b: Vec2): boolean } {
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
  const cellWet = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < n && j < n && mask[j * n + i] === 1;
  return {
    isWater(x, y) {
      return cellWet(Math.floor(x / MASK_CELL), Math.floor(y / MASK_CELL));
    },
    segmentWet(a, b) {
      // cell walk (Amanatides-Woo): every cell the segment enters, in order
      let i = Math.floor(a.x / MASK_CELL), j = Math.floor(a.y / MASK_CELL);
      const iEnd = Math.floor(b.x / MASK_CELL), jEnd = Math.floor(b.y / MASK_CELL);
      const dx = b.x - a.x, dy = b.y - a.y;
      const si = dx > 0 ? 1 : -1, sj = dy > 0 ? 1 : -1;
      let tx = dx !== 0 ? ((si > 0 ? (i + 1) * MASK_CELL : i * MASK_CELL) - a.x) / dx : Infinity;
      let ty = dy !== 0 ? ((sj > 0 ? (j + 1) * MASK_CELL : j * MASK_CELL) - a.y) / dy : Infinity;
      const ddx = dx !== 0 ? MASK_CELL / Math.abs(dx) : Infinity, ddy = dy !== 0 ? MASK_CELL / Math.abs(dy) : Infinity;
      for (let steps = Math.abs(iEnd - i) + Math.abs(jEnd - j); ; steps--) {
        if (cellWet(i, j)) return true;
        if (steps <= 0) return false;
        if (tx < ty) { i += si; tx += ddx; } else { j += sj; ty += ddy; }
      }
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
  const sides = buildRiverSide(size, bodies.slice(), courses.anchor);
  const region = sides.region;
  const frame = makeRiverFrame(riverPts, courses.cityNormalSign);
  // river-b's frame stops where its centreline first reaches the main river's water (half its width there): its
  // tail, carried on to the main centreline, would otherwise claim main-river water near the confluence
  let frameB: RiverFrame | undefined;
  if (riverB) {
    const cum = [0];
    for (let i = 1; i < riverPts.length; i++) cum.push(cum[i - 1] + dist(riverPts[i - 1], riverPts[i]));
    const bl = riverB.centreline;
    let cut = bl.length;
    for (let i = 0; i < bl.length; i++) {
      const pr = frame.project(bl[i]);
      let j = 0;
      while (j < cum.length - 1 && cum[j + 1] <= pr.s) j++;
      if (Math.abs(pr.d) <= river.width[j] / 2) { cut = i + 1; break; }
    }
    frameB = makeRiverFrame(bl.slice(0, Math.max(2, cut)), courses.cityNormalSign);
  }

  // ---- Canal, docks and tributaries, placed in river terms: "downstream" is chainage on the main course,
  // the centre is the nominal one (Courses.anchor) and "the city bank" the course frame's normal side.
  const courseFrame = makeRiverFrame(mainC.pts, courses.cityNormalSign);
  const ctx: RiverContext = {
    size, k, riverPts, riverWidth: river.width, riverFrame: frame, course: courseFrame,
    region, riverDist: sides.dist, centreS: courseFrame.project(courses.anchor).s,
  };
  // the city-bank tributary crosses the canal's bank to reach the river: the canal keeps clear of its course
  const canalAvoid = courses.courses.filter((c) => c.id === 'tributary-city').map((c) => ({ pts: c.pts, halfWidth: c.halfWidth }));
  // Pittsburgh-like (full size): a link canal across the wedge from river A to river B, clear of every tributary; where none
  // holds a contour, the contour canal off the joined river as for a Glasgow-like city
  let canalRoute: CanalRoute | null = null;
  let canalLink: Water['canalLink'];
  let jIdx = -1;
  // only at full size: on a smaller map the grid is too close to the confluence to keep off a link (the spec keeps
  // the small-map canal as it was)
  if (courses.kind === 'pittsburgh' && riverB && joinOnMain && ctx.k >= 1) {
    const linkAvoid = courses.courses.filter((c) => c.id.startsWith('tributary')).map((c) => ({ pts: c.pts, halfWidth: c.halfWidth }));
    const link = routeLinkCanal(t, ctx, { a: riverPts, b: riverB.centreline, splitS: joinOnMain.s, anchor: courses.anchor }, linkAvoid);
    if (link) { canalRoute = link; canalLink = { aIdx: link.aIdx, bIdx: link.bIdx }; }
    // logged where the engine has a console (QuickJS has none)
    else (globalThis as { console?: { warn?: (m: string) => void } }).console?.warn?.(`canal: no link across the wedge (seed ${seed}, size ${size}); contour canal kept`);
  }
  if (!canalRoute) {
    jIdx = canalJunction(ctx, makeRng(deriveSeed(seed, 'water.canal')), canalAvoid);
    // the canal is required at full size; on a small map with no feasible pound it is dropped (Water.canalPound absent)
    canalRoute = routeCanal(t, ctx, riverPts[jIdx], canalAvoid);
  }
  if (!canalRoute && k >= 1) throw new Error('canal: no feasible pound at full size');
  const canalPound = canalRoute?.pound;
  // vertices at most CANAL_VERTEX_GAP apart, so locks (placed on vertices) never leave more than LOCK_MAX_SPAN between them
  const canalPts = canalRoute ? densify(t, canalRoute.pts) : [];
  const canalBody: WaterBody | null = canalRoute
    ? { id: 'canal', kind: 'canal', centreline: canalPts, width: canalPts.map(() => 18), polygon: buffer(canalPts, canalPts.map(() => 18)) }
    : null;
  // the docks, on the city bank, keep out of the city-bank tributary's way (the far one's mouth is placed clear of them)
  bodies.push(...placeDocks(ctx, makeRng(deriveSeed(seed, 'water.docks')), canalAvoid));
  const g = gridHalf(size);
  bodies.push(...buildTributaries({
    ...ctx, gridCentre: courses.anchor, gridR: g.r, gridEdgeS: ctx.centreS + g.hu, meanderVariation,
    canal: canalBody, docks: bodies.filter((b) => b.kind === 'dock'),
  }, courses.courses, makeRng(deriveSeed(seed, 'water.tributaries'))));
  if (canalBody) bodies.push(canalBody);

  // ---- Graph
  const nodes: WaterNode[] = [];
  const edges: WaterEdge[] = [];

  // river chain (east -> west), junction at the vertex the canal ends on
  const rTotal = polylineLength(riverPts);
  const rcum: number[] = [0];
  for (let i = 1; i < riverPts.length; i++) rcum.push(rcum[i - 1] + dist(riverPts[i - 1], riverPts[i]));
  // the canal's junction on 'river': a Glasgow-like (or fallback) canal's lower end, or a link's start on river A
  const jRiver = canalLink ? canalLink.aIdx : jIdx;
  const sJ = jRiver >= 0 ? rcum[jRiver] : -1;
  const rLand = landingMarks(rTotal, RIVER_LANDING_STEP, jRiver >= 0 ? [sJ] : []);
  rLand.forEach((m) => { m.pt = pointAtChainage(riverPts, m.s).pt; });
  const rMarks = sortMarks([
    { s: 0, pt: riverPts[0], kind: 'end' as const },
    ...rLand,
    ...(jRiver >= 0 ? [{ s: sJ, pt: riverPts[jRiver], kind: 'junction' as const }] : []),
    ...(joinOnMain ? [{ s: joinOnMain.s, pt: joinOnMain.pt, kind: 'junction' as const }] : []),
    { s: rTotal, pt: riverPts[riverPts.length - 1], kind: 'end' as const },
  ]);
  addChain(nodes, edges, riverPts, rMarks, 'river');
  const junctionAt = (p: Vec2): number => nodes.findIndex((n) => n.kind === 'junction' && n.x === p.x && n.y === p.y);
  let junctionId = jIdx >= 0 ? junctionAt(riverPts[jIdx]) : -1;
  if (riverB && joinOnMain) {
    // river-b chain (upstream -> its join), ending on the main river's junction node
    const bp = riverB.centreline;
    const bTotal = polylineLength(bp);
    // a link canal ends on river-b at its bIdx vertex
    let sLB = -1;
    if (canalLink) { sLB = 0; for (let i = 1; i <= canalLink.bIdx; i++) sLB += dist(bp[i - 1], bp[i]); }
    const bLand = landingMarks(bTotal, RIVER_LANDING_STEP, sLB >= 0 ? [sLB] : []);
    bLand.forEach((m) => { m.pt = pointAtChainage(bp, m.s).pt; });
    addChain(nodes, edges, bp, sortMarks([
      { s: 0, pt: bp[0], kind: 'end' as const },
      ...bLand,
      ...(canalLink ? [{ s: sLB, pt: bp[canalLink.bIdx], kind: 'junction' as const }] : []),
      { s: bTotal, pt: joinOnMain.pt, id: junctionAt(joinOnMain.pt) },
    ]), 'river');
    if (canalLink) junctionId = junctionAt(bp[canalLink.bIdx]);
  }

  if (canalBody) {
  const canalPts = canalBody.centreline;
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
      // no vertex leaves MIN_LOCK_DROP to both: where dropping the lock would leave a stretch over LOCK_MAX_SPAN
      // down to the river, re-space the locks from the one before `prev` down to the river evenly (every gap
      // MIN_LOCK_DROP..LOCK_MAX_SPAN); failing that, keep the lock at the nearest vertex MIN_LOCK_DROP above the river
      if (Math.abs(prevH - endH) > LOCK_MAX_SPAN) {
        const base = lockIdx.length >= 2 ? lockIdx[lockIdx.length - 2] : 0;
        const from = lockIdx.length ? base : 0;
        const L0 = hAt(from), D = Math.abs(L0 - endH), sg = Math.sign(endH - L0);
        const m = Math.max(1, Math.ceil(D / LOCK_MAX_SPAN));
        const picks: number[] = [];
        for (let q = 1, after = from; q < m; q++) {
          const target = L0 + (sg * D * q) / m;
          let bj = -1;
          for (let i = after + 1; i < canalPts.length - 1; i++) if (bj < 0 || Math.abs(hAt(i) - target) < Math.abs(hAt(bj) - target)) bj = i;
          if (bj < 0) break;
          picks.push(bj);
          after = bj;
        }
        const lv = [L0, ...picks.map(hAt), endH];
        const ok = picks.length === m - 1 && lv.every((h, q) => q === 0 || (Math.abs(h - lv[q - 1]) >= MIN_LOCK_DROP && Math.abs(h - lv[q - 1]) <= LOCK_MAX_SPAN));
        if (ok) {
          if (lockIdx.length) lockIdx.pop();
          lockIdx.push(...picks);
          break;
        }
        j = last - 1;
        while (j > prev && Math.abs(hAt(j) - endH) < MIN_LOCK_DROP) j--;
        if (j > prev) { lockIdx.push(j); break; }
      }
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
      // a link starts on river A's junction; a contour canal's upper end is an 'end'
      canalLink ? { s: 0, pt: canalPts[0], id: junctionAt(riverPts[canalLink.aIdx]) } : { s: 0, pt: canalPts[0], kind: 'end' as const },
      ...lockIdx.map((i): Mark => ({ s: ccum[i], pt: canalPts[i], kind: 'lock' })),
      ...cLand,
      { s: cTotal, pt: canalPts[canalPts.length - 1], id: junctionId },
    ]);
    addChain(nodes, edges, canalPts, cMarks, 'canal');
  }

  const raster = rasterise(bodies.map((b) => b.polygon), size);
  const open = canalBody ? rasterise(bodies.filter((b) => b.kind !== 'canal').map((b) => b.polygon), size) : raster;
  return { bodies, graph: { nodes, edges }, isWater: raster.isWater, segmentWet: raster.segmentWet, isOpenWater: open.isWater, side: sides.side, region, frame, frameB, riverDist: sides.dist, canalPound, canalLink };
}
