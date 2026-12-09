import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import { norm, perp, dist, pointAtChainage, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { heightAt } from './terrain';
import { buildRiverSide } from './riverside';
import type { Terrain, WaterBody, WaterNode, WaterEdge } from '../model/types';

const STEP = 50; // centreline sampling, metres
const MASK_CELL = 10;
const LOCK_DROP = 6; // metres of level change that forces a lock
const MIN_LOCK_DROP = 4;
const CANAL_LANDING_STEP = 800;
const RIVER_LANDING_STEP = 1000;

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

  // ---- River: centreline runs east -> west (the direction of flow).
  const riverY = (x: number): number => {
    const f = Math.min(t.w - 1, Math.max(0, x / t.cell));
    const i = Math.min(t.w - 2, Math.floor(f));
    const base = lerp(t.riverLineY[i], t.riverLineY[i + 1], f - i);
    return base + 80 * fbm(x / 1800 + 0.31, 0.77, 3);
  };
  const riverPts: Vec2[] = [];
  const riverW: number[] = [];
  const nr = Math.ceil(size / STEP);
  for (let i = 0; i <= nr; i++) {
    const x = Math.max(0, size - i * STEP);
    riverPts.push({ x, y: riverY(x) });
    riverW.push(riverWidth(x / size));
  }
  const widthAt = (x: number): number => riverWidth(Math.min(1, Math.max(0, x / size)));
  const river: WaterBody = { id: 'river', kind: 'river', centreline: riverPts, width: riverW, polygon: buffer(riverPts, riverW) };
  const bodies: WaterBody[] = [river];

  // ---- Tributaries: gradient descent with noise towards the river.
  const rngT = makeRng(deriveSeed(seed, 'water.tributaries'));
  const nTrib = rngT.int(1, 2);
  for (let ti = 0; ti < nTrib; ti++) {
    const north = ti === 0;
    const sx = rngT.range(0.62, 0.88) * size;
    const off = rngT.range(2400, 3400) * k;
    const ry = riverY(sx);
    const toward = north ? 1 : -1; // y direction heading to the river
    let p: Vec2 = { x: sx, y: north ? ry - off : ry + off };
    const pts: Vec2[] = [p];
    for (let it = 0; it < 2000; it++) {
      const ryHere = riverY(p.x);
      if (Math.abs(p.y - ryHere) <= widthAt(p.x) / 2) break;
      const e = 25;
      const gx = heightAt(t, p.x + e, p.y) - heightAt(t, p.x - e, p.y);
      const gy = heightAt(t, p.x, p.y + e) - heightAt(t, p.x, p.y - e);
      const dn = norm({ x: -gx, y: -gy });
      const nx = fbm(p.x / 700 + 0.37 + ti * 5, p.y / 700 + 0.11, 2);
      const d = norm({ x: dn.x * 0.7 + nx * 0.4, y: dn.y * 0.7 + toward * 0.9 });
      const nxp = { x: Math.min(size - 100, Math.max(0.45 * size, p.x + d.x * 60)), y: p.y + d.y * 60 };
      p = nxp;
      pts.push(p);
    }
    pts.push({ x: p.x, y: riverY(p.x) });
    const wid = pts.map((_, i) => lerp(8, 24, i / (pts.length - 1)));
    bodies.push({ id: `tributary-${ti}`, kind: 'tributary', centreline: pts, width: wid, polygon: buffer(pts, wid) });
  }

  // ---- Docks: rectangular basins cut north from the north bank, west of 0.35 size.
  const rngD = makeRng(deriveSeed(seed, 'water.docks'));
  const nDock = rngD.int(2, 4);
  const dk = Math.max(k, 0.4);
  const dockGap = Math.min(700 * k, (0.27 * size) / (nDock + 1));
  const dockXs: number[] = [];
  for (let tries = 0; dockXs.length < nDock && tries < 200; tries++) {
    const x = rngD.range(0.05, 0.32) * size;
    if (dockXs.every((o) => Math.abs(o - x) >= dockGap)) dockXs.push(x);
  }
  if (dockXs.length < nDock) {
    // fallback: evenly spaced positions across the allowed range
    dockXs.length = 0;
    for (let i = 0; i < nDock; i++) dockXs.push((0.05 + (0.27 * (i + 0.5)) / nDock) * size);
  }
  dockXs.sort((a, b) => a - b);
  dockXs.forEach((x, i) => {
    const len = rngD.range(300, 600) * dk;
    const wid = rngD.range(80, 140) * dk;
    const yStart = riverY(x) - widthAt(x) / 2 + 40; // inside the river so the basin touches it
    const cl = [{ x, y: yStart }, { x, y: yStart - len }];
    bodies.push({ id: `dock-${i}`, kind: 'dock', centreline: cl, width: [wid, wid], polygon: buffer(cl, [wid, wid]) });
  });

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
  const jIdx = Math.min(riverPts.length - 1, Math.round((size - (xW - 0.02 * size)) / STEP));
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
  bodies.push({ id: 'canal', kind: 'canal', centreline: canalPts, width: canalW, polygon: buffer(canalPts, canalW) });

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
  const rs = buildRiverSide(size, river);
  return { bodies, graph: { nodes, edges }, isWater: raster.isWater, side: rs.side, riverDist: rs.dist };
}
