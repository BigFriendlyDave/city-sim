import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import { norm, perp, dist, pointAtChainage, polylineLength, projectToPolyline } from '../core/geom';
import { dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';
import { heightAt } from './terrain';
import { buildRiverSide } from './riverside';
import { meanderLine, sinuosity } from './meander';
import { placeCentre } from './centre';
import type { Terrain, WaterBody, WaterNode, WaterEdge } from '../model/types';

const STEP = 50; // centreline sampling, metres
const MASK_CELL = 10;
const LOCK_DROP = 6; // metres of level change that forces a lock
const MIN_LOCK_DROP = 4;
const CANAL_LANDING_STEP = 800;
const RIVER_LANDING_STEP = 1000;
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
/** Metres of mouth-position error accepted per unit of cosine by which the river heads away from west. */
const MOUTH_HEADING_PENALTY = 150;
/** Clear gap kept between a tributary and the canal, metres. */
const TRIB_CLEARANCE = 40;

export interface Water {
  bodies: WaterBody[];
  graph: { nodes: WaterNode[]; edges: WaterEdge[] };
  isWater(x: number, y: number): boolean;
  /** 1 for the north side of the river, -1 for the south side (valid for looping rivers). */
  side(p: Vec2): 1 | -1;
  /** Distance in metres from p to the river centreline. */
  riverDist(p: Vec2): number;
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

  // ---- River: the valley axis runs east -> west (the direction of flow); the river meanders about it.
  const axisY = (x: number): number => {
    const f = Math.min(t.w - 1, Math.max(0, x / t.cell));
    const i = Math.min(t.w - 2, Math.floor(f));
    const base = lerp(t.riverLineY[i], t.riverLineY[i + 1], f - i);
    return base + 80 * fbm(x / 1800 + 0.31, 0.77, 3);
  };
  const axis: Vec2[] = [];
  const nr = Math.ceil(size / STEP);
  for (let i = 0; i <= nr; i++) {
    const x = Math.max(0, size - i * STEP);
    axis.push({ x, y: axisY(x) });
  }
  const widthAt = (x: number): number => riverWidth(Math.min(1, Math.max(0, x / size)));
  const rngR = makeRng(deriveSeed(seed, 'water.river'));
  // drawn from the inside of the range: the self-approach check can trim the result slightly
  const targetSin = rngR.range(RIVER_SINUOSITY[0] + SINUOSITY_MARGIN, RIVER_SINUOSITY[1] - SINUOSITY_MARGIN);
  const axisCum: number[] = [0];
  for (let i = 1; i < axis.length; i++) axisCum.push(axisCum[i - 1] + dist(axis[i - 1], axis[i]));
  const riverPts = meanderLine(
    axis,
    (s) => {
      let i = 0;
      while (i < axis.length - 1 && axisCum[i + 1] < s) i++;
      return widthAt(axis[i].x);
    },
    rngR,
    { sinuosity: targetSin, tightNear: { x: size / 2, y: axisY(size / 2) - 800 * k }, tightR: CENTRE_TIGHT_R * k },
  );
  const riverW = riverPts.map((p) => widthAt(p.x));
  const river: WaterBody = { id: 'river', kind: 'river', centreline: riverPts, width: riverW, polygon: buffer(riverPts, riverW) };
  const bodies: WaterBody[] = [river];
  const rs = buildRiverSide(size, river);

  // ---- Canal: DP along a contour band, then a lock flight down to the river.
  const hs: number[] = [];
  for (let x = 0; x <= size; x += 100) hs.push(heightAt(t, x, 0.25 * size));
  hs.sort((a, b) => a - b);
  const contour = hs[Math.floor(hs.length / 2)];
  const xE = Math.floor((size - 800 * k) / STEP) * STEP;
  const xW = Math.round((0.4 * size) / STEP) * STEP;
  const yLo = Math.round((0.17 * size) / STEP) * STEP;
  const ny = Math.floor((0.30 * size - yLo) / STEP) + 1;
  const nc = Math.floor((xE - xW) / STEP) + 1;
  const INF = 1e18;
  const cost = new Float64Array(nc * ny);
  const back = new Int16Array(nc * ny);
  const cellCost = (c: number, j: number): number => {
    const y = yLo + j * STEP;
    return Math.abs(heightAt(t, xE - c * STEP, y) - contour) + 0.003 * Math.abs(y - 0.25 * size);
  };
  for (let j = 0; j < ny; j++) cost[j] = cellCost(0, j);
  for (let c = 1; c < nc; c++) {
    for (let j = 0; j < ny; j++) {
      let best = INF, bj = j;
      for (let d = -3; d <= 3; d++) {
        const pj = j + d;
        if (pj < 0 || pj >= ny) continue;
        const v = cost[(c - 1) * ny + pj] + 0.04 * Math.abs(d) * STEP;
        if (v < best) { best = v; bj = pj; }
      }
      cost[c * ny + j] = best + cellCost(c, j);
      back[c * ny + j] = bj;
    }
  }
  let bj = 0;
  for (let j = 1; j < ny; j++) if (cost[(nc - 1) * ny + j] < cost[(nc - 1) * ny + bj]) bj = j;
  const ysel: number[] = new Array(nc);
  for (let c = nc - 1; c >= 0; c--) { ysel[c] = yLo + bj * STEP; bj = back[c * ny + bj]; }
  const ysm = ysel.map((_, c) => {
    let s = 0, m = 0;
    for (let d = -2; d <= 2; d++) { const q = c + d; if (q >= 0 && q < nc) { s += ysel[q]; m++; } }
    return s / m;
  });
  const canalPts: Vec2[] = ysm.map((y, c) => ({ x: xE - c * STEP, y }));
  // lock flight: straight-ish descent to the river vertex nearest xW - 0.02 size
  // junction: the northmost river vertex within 150 m of the target x, so the flight meets the north bank
  const xJ = xW - 0.02 * size;
  let jIdx = 0, jBest = Infinity;
  for (let i = 0; i < riverPts.length; i++) {
    const c = Math.abs(riverPts[i].x - xJ) <= 150 ? riverPts[i].y : 1e9 + Math.abs(riverPts[i].x - xJ);
    if (c < jBest) { jBest = c; jIdx = i; }
  }
  const junction = riverPts[jIdx];
  const from = canalPts[canalPts.length - 1];
  const nd = Math.max(2, Math.ceil(dist(from, junction) / STEP));
  for (let i = 1; i <= nd; i++) {
    const u = i / nd;
    if (i === nd) { canalPts.push({ x: junction.x, y: junction.y }); break; }
    canalPts.push({
      x: lerp(from.x, junction.x, u) + 60 * fbm(u * 6 + 0.37, 0.53, 2) * 4 * u * (1 - u),
      y: lerp(from.y, junction.y, u),
    });
  }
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
    isWater: rasterise([...bodies, canalBody].map((x) => x.polygon), size).isWater, side: rs.side, riverDist: rs.dist,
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
      const ok = inWindow && rs.side(legStart) === (north ? 1 : -1) && rs.dist(legStart) >= widthAt(legStart.x) / 2 + 40;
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
      const meandered = meanderLine(axis, (s) => tribWidthAt(s / axisLen), tribRng, { sinuosity: Math.max(1, arcWanted / dist(source, legStart)) });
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
  const rMarks: Mark[] = [
    { s: 0, pt: riverPts[0], kind: 'end' as const },
    ...rLand,
    { s: sJ, pt: riverPts[jIdx], kind: 'junction' as const },
    { s: rTotal, pt: riverPts[riverPts.length - 1], kind: 'end' as const },
  ].sort((a, b) => a.s - b.s);
  addChain(nodes, edges, riverPts, rMarks, 'river');
  const junctionId = nodes.findIndex((n) => n.kind === 'junction');

  // canal locks: level changes of at least LOCK_DROP, filtered to be >= MIN_LOCK_DROP from neighbours
  const ccum: number[] = [0];
  for (let i = 1; i < canalPts.length; i++) ccum.push(ccum[i - 1] + dist(canalPts[i - 1], canalPts[i]));
  const cTotal = ccum[ccum.length - 1];
  const hAt = (i: number): number => heightAt(t, canalPts[i].x, canalPts[i].y);
  let lockIdx: number[] = [];
  let level = hAt(0);
  for (let i = 1; i < canalPts.length - 1; i++) {
    const h = hAt(i);
    if (Math.abs(h - level) >= LOCK_DROP) { lockIdx.push(i); level = h; }
  }
  const endH = hAt(canalPts.length - 1);
  while (lockIdx.length && Math.abs(hAt(lockIdx[lockIdx.length - 1]) - endH) < MIN_LOCK_DROP) lockIdx.pop();
  lockIdx = lockIdx.filter((i) => ccum[i] > 25 && ccum[i] < cTotal - 25);
  const cLand = landingMarks(cTotal, CANAL_LANDING_STEP, lockIdx.map((i) => ccum[i]));
  cLand.forEach((m) => { m.pt = pointAtChainage(canalPts, m.s).pt; });
  const cMarks: Mark[] = [
    { s: 0, pt: canalPts[0], kind: 'end' as const },
    ...lockIdx.map((i): Mark => ({ s: ccum[i], pt: canalPts[i], kind: 'lock' })),
    ...cLand,
    { s: cTotal, pt: canalPts[canalPts.length - 1], id: junctionId },
  ].sort((a, b) => a.s - b.s);
  addChain(nodes, edges, canalPts, cMarks, 'canal');

  const raster = rasterise(bodies.map((b) => b.polygon), size);
  return { bodies, graph: { nodes, edges }, isWater: raster.isWater, side: rs.side, riverDist: rs.dist };
}
