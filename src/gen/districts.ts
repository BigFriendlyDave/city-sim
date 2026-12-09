import { makeRng, deriveSeed } from '../core/rng';
import { dist, pointInPolygon, polygonArea, simplify } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { slopeAt } from './terrain';
import type { Water } from './water';
import type { RoadGraph } from './roadgraph';
import type { District, DistrictType, RailEdge, Terrain } from '../model/types';

const CELL = 50;
const CELL_AREA = CELL * CELL;
const MIN_CELLS = 200; // 0.5 km2: the spec floor for a district
const MAX_CELLS = 2400; // 6 km2: the spec ceiling
/**
 * Count control: the spec wants 40-80 districts. If the merge/split passes leave more than
 * TARGET_MAX (a margin under 80), the small-district threshold is raised in 50-cell steps up to
 * MERGE_CAP cells (3.5 km2), merging only where the result still fits under 6 km2. This is why the
 * effective floor in practice is well above the 0.5 km2 minimum (about 2 km2 at seeds 1-8): the
 * road/rail/river barriers cut the land into more regions than the 40-80 count allows.
 */
const TARGET_MAX = 72;
const MERGE_CAP = 1400;
const SPLIT_CELLS = 1200; // 3 km2 per piece
/** Close-in regions (median distance below INNER_R) over INNER_MAX_CELLS are split into ~INNER_PIECE pieces so tenements form a ring. */
const INNER_R = 3500;
const INNER_MAX_CELLS = 1000; // 2.5 km2
const INNER_PIECE = 800; // 2 km2
/** Share of a district's cells that must lie near river/rail for the industrial draw. */
const NEAR_SHARE = 0.3;
/**
 * Terrace land at full size is held within [TERRACE_MIN_KM2, TERRACE_MAX_KM2] (km2, scaled by k^2):
 * below the floor the flattest villas become terraces (the steepest villa always stays); above the
 * ceiling the steepest terraces become villas, as long as that keeps the floor. The floor never
 * takes villa land below VILLA_MIN_KM2. Each middle-ring
 * district's villa/terrace draw is an independent coin (0.8 villa on slopes), so terrace land ranged
 * from 22 to 50 km2 over seeds 1-6. Terraces hold about 2,100 plots/km2 against about 390 for villas,
 * so that coin alone swung the full-size plot count by 30-40k: below the 150,000-plot floor on some
 * seeds, and on others so many single-dwelling plots that residents sat at the calibration floor.
 */
const TERRACE_MIN_KM2 = 42;
const TERRACE_MAX_KM2 = 46;
/** The terrace floor never takes villa land below this (km2, x k^2): hillside villas stay a real district type. */
const VILLA_MIN_KM2 = 10;
const KMEANS_ITERS = 10;
const NEAR_R = 600;
const POLY_TOL = 10;

export interface DistrictResult {
  districts: District[];
  districtAt(x: number, y: number): number;
}

/** Cells visited (4-connected) by the segment a-b, in order. */
function traverse(ax: number, ay: number, bx: number, by: number, W: number, visit: (c: number) => void): void {
  const clampi = (v: number): number => Math.min(W - 1, Math.max(0, v));
  let cx = clampi(Math.floor(ax / CELL)), cy = clampi(Math.floor(ay / CELL));
  const ex = clampi(Math.floor(bx / CELL)), ey = clampi(Math.floor(by / CELL));
  visit(cy * W + cx);
  const dx = bx - ax, dy = by - ay;
  const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
  const tdx = dx === 0 ? Infinity : Math.abs(CELL / dx), tdy = dy === 0 ? Infinity : Math.abs(CELL / dy);
  let tx = dx === 0 ? Infinity : ((dx > 0 ? (cx + 1) * CELL - ax : ax - cx * CELL) / Math.abs(dx));
  let ty = dy === 0 ? Infinity : ((dy > 0 ? (cy + 1) * CELL - ay : ay - cy * CELL) / Math.abs(dy));
  let guard = Math.abs(ex - cx) + Math.abs(ey - cy);
  while (guard-- > 0) {
    if (cx !== ex && (tx <= ty || cy === ey)) { cx += sx; tx += tdx; } else { cy += sy; ty += tdy; }
    visit(cy * W + cx);
  }
}

function densify(pts: Vec2[], step: number): Vec2[] {
  const out: Vec2[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let k = 0; k < n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  if (pts.length) out.push(pts[pts.length - 1]);
  return out;
}

/** Outer boundary of a cell set (largest clockwise ring), cell-corner coordinates in metres. */
function traceOutline(cells: number[], W: number): Vec2[] {
  const inSet = new Set<number>(cells);
  const V = W + 1;
  const out = new Map<number, number[]>(); // start vertex -> end vertices
  const add = (x0: number, y0: number, x1: number, y1: number): void => {
    const k = y0 * V + x0;
    const l = out.get(k);
    if (l) l.push(y1 * V + x1); else out.set(k, [y1 * V + x1]);
  };
  const has = (x: number, y: number): boolean => x >= 0 && y >= 0 && x < W && y < W && inSet.has(y * W + x);
  const starts: number[] = [];
  for (const c of cells) {
    const x = c % W, y = (c - x) / W;
    if (!has(x, y - 1)) { add(x, y, x + 1, y); starts.push(y * V + x); }
    if (!has(x + 1, y)) { add(x + 1, y, x + 1, y + 1); starts.push(y * V + x + 1); }
    if (!has(x, y + 1)) { add(x + 1, y + 1, x, y + 1); starts.push((y + 1) * V + x + 1); }
    if (!has(x - 1, y)) { add(x, y + 1, x, y); starts.push((y + 1) * V + x); }
  }
  starts.sort((a, b) => a - b);
  let best: Vec2[] = [];
  let bestArea = 0;
  for (const s of starts) {
    const l = out.get(s);
    if (!l || !l.length) continue;
    const ring: Vec2[] = [];
    let cur = s;
    for (;;) {
      const list = out.get(cur);
      if (!list || !list.length) break;
      // At a pinch vertex take the first remaining edge (deterministic by insertion order).
      const nxt = list.shift()!;
      ring.push({ x: (cur % V) * CELL, y: Math.floor(cur / V) * CELL });
      cur = nxt;
      if (cur === s) break;
    }
    const a = polygonArea(ring);
    if (a > bestArea) { bestArea = a; best = ring; }
  }
  if (best.length < 4) return best;
  const closed = simplify(best.concat([best[0]]), POLY_TOL);
  closed.pop();
  return closed;
}

export function buildDistricts(
  seed: number, t: Terrain, water: Water, roads: RoadGraph, rail: { edges: RailEdge[] },
  centre: Vec2, gridPolygon: Vec2[],
): DistrictResult {
  const size = t.size;
  const W = Math.ceil(size / CELL);
  const N = W * W;
  const rng = makeRng(deriveSeed(seed, 'districts'));
  const cx = (c: number): number => ((c % W) + 0.5) * CELL;
  const cy = (c: number): number => (Math.floor(c / W) + 0.5) * CELL;

  const isWaterCell = new Uint8Array(N);
  for (let c = 0; c < N; c++) isWaterCell[c] = water.isWater(cx(c), cy(c)) ? 1 : 0;

  // Barriers: main/motorway roads, rails, river and canal centrelines.
  const barrier = new Uint8Array(N);
  const mark = (c: number): void => { barrier[c] = 1; };
  for (const e of roads.edges) {
    if ((e.cls !== 'main' && e.cls !== 'motorway') || roads.isRemoved(e.id)) continue;
    for (let i = 0; i + 1 < e.pts.length; i++) traverse(e.pts[i].x, e.pts[i].y, e.pts[i + 1].x, e.pts[i + 1].y, W, mark);
  }
  for (const e of rail.edges) {
    if (e.tunnel) continue; // underground track divides nothing
    for (let i = 0; i + 1 < e.pts.length; i++) traverse(e.pts[i].x, e.pts[i].y, e.pts[i + 1].x, e.pts[i + 1].y, W, mark);
  }
  for (const b of water.bodies) {
    if (b.kind !== 'river' && b.kind !== 'canal') continue;
    for (let i = 0; i + 1 < b.centreline.length; i++) {
      traverse(b.centreline[i].x, b.centreline[i].y, b.centreline[i + 1].x, b.centreline[i + 1].y, W, mark);
    }
  }

  // Proximity flags (stamped discs).
  const stamp = (flag: Uint8Array, pts: Vec2[], r: number): void => {
    const rc = Math.ceil(r / CELL);
    for (const p of pts) {
      const pi = Math.floor(p.x / CELL), pj = Math.floor(p.y / CELL);
      for (let j = Math.max(0, pj - rc); j <= Math.min(W - 1, pj + rc); j++) {
        for (let i = Math.max(0, pi - rc); i <= Math.min(W - 1, pi + rc); i++) {
          const c = j * W + i;
          const dx = cx(c) - p.x, dy = cy(c) - p.y;
          if (dx * dx + dy * dy <= r * r) flag[c] = 1;
        }
      }
    }
  };
  const nearRiver = new Uint8Array(N), nearRail = new Uint8Array(N);
  for (const b of water.bodies) if (b.kind === 'river') stamp(nearRiver, densify(b.centreline, 40), NEAR_R);
  for (const e of rail.edges) {
    if (e.tunnel) continue;
    stamp(nearRail, densify(e.pts, 40), NEAR_R);
  }
  // Dock contact: land cells within 2 cells of a cell inside a dock polygon.
  const nearDock = new Uint8Array(N);
  for (const b of water.bodies) {
    if (b.kind !== 'dock') continue;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of b.polygon) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
    for (let j = Math.max(0, Math.floor(y0 / CELL)); j <= Math.min(W - 1, Math.floor(y1 / CELL)); j++) {
      for (let i = Math.max(0, Math.floor(x0 / CELL)); i <= Math.min(W - 1, Math.floor(x1 / CELL)); i++) {
        if (!pointInPolygon({ x: (i + 0.5) * CELL, y: (j + 0.5) * CELL }, b.polygon)) continue;
        for (let dj = -2; dj <= 2; dj++) {
          for (let di = -2; di <= 2; di++) {
            const ii = i + di, jj = j + dj;
            if (ii >= 0 && jj >= 0 && ii < W && jj < W) nearDock[jj * W + ii] = 1;
          }
        }
      }
    }
  }

  // Labelling: centre first, then 4-connected components of free land.
  const label = new Int32Array(N).fill(-1);
  let nLabels = 0;
  const CENTRE = nLabels++;
  for (let c = 0; c < N; c++) {
    if (!isWaterCell[c] && pointInPolygon({ x: cx(c), y: cy(c) }, gridPolygon)) label[c] = CENTRE;
  }
  const cc = Math.min(N - 1, Math.max(0, Math.floor(centre.y / CELL) * W + Math.floor(centre.x / CELL)));
  if (!isWaterCell[cc]) label[cc] = CENTRE;

  const flood = (start: number, id: number, accept: (c: number) => boolean): void => {
    const stack = [start];
    label[start] = id;
    while (stack.length) {
      const c = stack.pop()!;
      const x = c % W, y = (c - x) / W;
      if (x > 0 && label[c - 1] < 0 && accept(c - 1)) { label[c - 1] = id; stack.push(c - 1); }
      if (x < W - 1 && label[c + 1] < 0 && accept(c + 1)) { label[c + 1] = id; stack.push(c + 1); }
      if (y > 0 && label[c - W] < 0 && accept(c - W)) { label[c - W] = id; stack.push(c - W); }
      if (y < W - 1 && label[c + W] < 0 && accept(c + W)) { label[c + W] = id; stack.push(c + W); }
    }
  };
  const free = (c: number): boolean => !isWaterCell[c] && !barrier[c];
  for (let c = 0; c < N; c++) if (label[c] < 0 && free(c)) flood(c, nLabels++, free);

  // Barrier cells join an adjacent district (multi-source BFS, row-major seeds).
  {
    let frontier: number[] = [];
    for (let c = 0; c < N; c++) if (label[c] >= 0) frontier.push(c);
    while (frontier.length) {
      const next: number[] = [];
      for (const c of frontier) {
        const x = c % W, y = (c - x) / W;
        const nb = [y > 0 ? c - W : -1, x > 0 ? c - 1 : -1, x < W - 1 ? c + 1 : -1, y < W - 1 ? c + W : -1];
        for (const n of nb) {
          if (n >= 0 && label[n] < 0 && !isWaterCell[n]) { label[n] = label[c]; next.push(n); }
        }
      }
      frontier = next;
    }
    // Land cut off from every district (enclosed by water): its own regions.
    const any = (c: number): boolean => !isWaterCell[c];
    for (let c = 0; c < N; c++) if (label[c] < 0 && any(c)) flood(c, nLabels++, any);
  }

  // Area bookkeeping helpers over the label raster.
  const cellsOf = (): Map<number, number[]> => {
    const m = new Map<number, number[]>();
    for (let c = 0; c < N; c++) {
      const l = label[c];
      if (l < 0) continue;
      const a = m.get(l);
      if (a) a.push(c); else m.set(l, [c]);
    }
    return m;
  };
  const sortedIds = (m: Map<number, number[]>): number[] => [...m.keys()].sort((a, b) => a - b);

  const medianDist = (cells: number[]): number => {
    const ds = cells.map((c) => (cx(c) - centre.x) * (cx(c) - centre.x) + (cy(c) - centre.y) * (cy(c) - centre.y));
    ds.sort((a, b) => a - b);
    return Math.sqrt(ds[Math.floor(ds.length / 2)]);
  };

  const mergeSmall = (minCells: number, strict: boolean, keepInner = false): void => {
    for (;;) {
      const m = cellsOf();
      const ids = sortedIds(m);
      // Shared border lengths.
      const border = new Map<number, number>();
      const addB = (a: number, b: number): void => {
        if (a === b || a < 0 || b < 0) return;
        const k = a * 1048576 + b;
        border.set(k, (border.get(k) ?? 0) + 1);
      };
      for (let c = 0; c < N; c++) {
        const x = c % W;
        if (x < W - 1) { addB(label[c], label[c + 1]); addB(label[c + 1], label[c]); }
        if (c + W < N) { addB(label[c], label[c + W]); addB(label[c + W], label[c]); }
      }
      // Diagonal contacts count only for a region with no side contact at all (a cell cut off by water
      // on four sides); they are counted only when such a region turns up.
      let diag: Map<number, number> | null = null;
      const diagonals = (): Map<number, number> => {
        if (diag) return diag;
        const d = new Map<number, number>();
        for (let c = 0; c + W < N; c++) {
          const x = c % W;
          for (const o of [x < W - 1 ? c + W + 1 : -1, x > 0 ? c + W - 1 : -1]) {
            const a = label[c], b = o >= 0 ? label[o] : -1;
            if (a === b || a < 0 || b < 0) continue;
            d.set(a * 1048576 + b, (d.get(a * 1048576 + b) ?? 0) + 1);
            d.set(b * 1048576 + a, (d.get(b * 1048576 + a) ?? 0) + 1);
          }
        }
        return (diag = d);
      };
      const small = ids.filter((id) => id !== CENTRE && m.get(id)!.length < minCells && !(keepInner && medianDist(m.get(id)!) < INNER_R))
        .sort((a, b) => m.get(a)!.length - m.get(b)!.length || a - b);
      let merged = false;
      for (const s of small) {
        const sc = m.get(s)!.length;
        let best = -1, bestLen = 0, bestFit = false;
        const touches = ids.some((o) => o !== s && border.has(s * 1048576 + o));
        const contact = touches ? border : diagonals();
        for (const o of ids) {
          if (o === s) continue;
          const bl = contact.get(s * 1048576 + o) ?? 0;
          if (!bl) continue;
          const fit = o !== CENTRE && m.get(o)!.length + sc <= MAX_CELLS;
          if (best < 0 || (fit && !bestFit) || (fit === bestFit && bl > bestLen)) { best = o; bestLen = bl; bestFit = fit; }
        }
        if (best < 0 || (strict && !bestFit)) continue;
        for (const c of m.get(s)!) label[c] = best;
        merged = true;
        break; // recompute adjacency after each merge
      }
      if (!merged) return;
    }
  };

  const splitLarge = (
    want: (cells: number[]) => boolean = (cells) => cells.length > MAX_CELLS,
    piece = SPLIT_CELLS,
  ): boolean => {
    const m = cellsOf();
    let did = false;
    for (const id of sortedIds(m)) {
      const cells = m.get(id)!;
      if (id === CENTRE || !want(cells)) continue;
      const k = Math.ceil(cells.length / piece);
      // Farthest-point seeding from a seeded start cell.
      const seeds: number[] = [cells[rng.int(0, cells.length - 1)]];
      const dmin = new Float64Array(cells.length).fill(Infinity);
      while (seeds.length < k) {
        const s = seeds[seeds.length - 1];
        let bi = 0, bd = -1;
        for (let i = 0; i < cells.length; i++) {
          const dx = cx(cells[i]) - cx(s), dy = cy(cells[i]) - cy(s);
          const d = dx * dx + dy * dy;
          if (d < dmin[i]) dmin[i] = d;
          if (dmin[i] > bd) { bd = dmin[i]; bi = i; }
        }
        seeds.push(cells[bi]);
      }
      let px = seeds.map(cx), py = seeds.map(cy);
      const asg = new Int32Array(cells.length);
      for (let it = 0; it < KMEANS_ITERS; it++) {
        const sx = new Float64Array(k), sy = new Float64Array(k), cnt = new Int32Array(k);
        for (let i = 0; i < cells.length; i++) {
          const x = cx(cells[i]), y = cy(cells[i]);
          let bj = 0, bd = Infinity;
          for (let j = 0; j < k; j++) {
            const d = (x - px[j]) * (x - px[j]) + (y - py[j]) * (y - py[j]);
            if (d < bd) { bd = d; bj = j; }
          }
          asg[i] = bj; sx[bj] += x; sy[bj] += y; cnt[bj]++;
        }
        px = px.map((v, j) => (cnt[j] ? sx[j] / cnt[j] : v));
        py = py.map((v, j) => (cnt[j] ? sy[j] / cnt[j] : v));
      }
      const base = nLabels;
      nLabels += k;
      for (let i = 0; i < cells.length; i++) label[cells[i]] = base + asg[i];
      // A k-means cluster can be disconnected: relabel by connected component.
      const ids2: number[] = [];
      for (let j = 0; j < k; j++) ids2.push(base + j);
      const cl = new Map<number, number[]>();
      for (let i = 0; i < cells.length; i++) {
        const l = label[cells[i]];
        const a = cl.get(l);
        if (a) a.push(cells[i]); else cl.set(l, [cells[i]]);
      }
      for (const l of ids2) {
        const part = cl.get(l);
        if (!part) continue;
        const inPart = new Set<number>(part);
        for (const c of part) label[c] = -2; // temporarily unlabelled
        for (const c of part) {
          if (label[c] === -2) {
            const nl = nLabels++;
            label[c] = -1;
            flood(c, nl, (q) => inPart.has(q) && label[q] === -2 ? (label[q] = -1, true) : false);
          }
        }
      }
      did = true;
    }
    return did;
  };

  mergeSmall(MIN_CELLS, false);
  for (let round = 0; round < 6; round++) {
    if (!splitLarge()) break;
    mergeSmall(MIN_CELLS, false);
  }
  // Close-in wedges become ~2 km2 pieces so the tenement ring has several districts.
  if (splitLarge((cells) => cells.length > INNER_MAX_CELLS && medianDist(cells) < INNER_R, INNER_PIECE)) {
    mergeSmall(MIN_CELLS, false);
  }
  // Too many districts: raise the merge threshold until the count is comfortably under 80
  // (close-in pieces are kept).
  for (let th = MIN_CELLS + 50; th <= MERGE_CAP && cellsOf().size > TARGET_MAX; th += 50) mergeSmall(th, true, true);

  // Final ids: order by lowest cell id; centre district first.
  const m = cellsOf();
  const order = sortedIds(m).sort((a, b) => (a === CENTRE ? -1 : b === CENTRE ? 1 : m.get(a)![0] - m.get(b)![0]));
  const remap = new Map<number, number>();
  order.forEach((l, i) => remap.set(l, i));
  const final = new Int32Array(N).fill(-1);
  for (let c = 0; c < N; c++) if (label[c] >= 0) final[c] = remap.get(label[c])!;
  const D = order.length;

  // Per-district attributes.
  const cellLists: number[][] = order.map((l) => m.get(l)!);
  const atEnd = new Uint8Array(D);
  const mark2 = (p: Vec2): void => {
    const c = Math.min(W - 1, Math.max(0, Math.floor(p.y / CELL))) * W + Math.min(W - 1, Math.max(0, Math.floor(p.x / CELL)));
    if (final[c] >= 0) atEnd[final[c]] = 1;
  };
  const nearEdge = (p: Vec2): boolean => p.x < 100 || p.y < 100 || p.x > size - 100 || p.y > size - 100;
  // Business parks sit at radial main-road ends on the boundary (motorway contact alone does not count).
  for (const e of roads.edges) {
    if (e.cls === 'main' && !roads.isRemoved(e.id)) {
      const a = e.pts[0], b = e.pts[e.pts.length - 1];
      if (nearEdge(a)) mark2(a);
      if (nearEdge(b)) mark2(b);
    }
  }

  const types: DistrictType[] = [];
  const lean: ('business' | 'housing')[] = [];
  const dCentre: number[] = [];
  const areas: number[] = [];
  const forced: boolean[] = [];
  const innerCells: number[] = [];
  const nearFrac: number[] = [];
  const u2s: number[] = [];
  const slopes: number[] = [];
  for (let i = 0; i < D; i++) {
    const cells = cellLists[i];
    let slope = 0;
    let nNear = 0, nRail = 0, dk = false;
    for (const c of cells) {
      slope += slopeAt(t, cx(c), cy(c));
      if (nearRiver[c] || nearRail[c]) nNear++;
      if (nearRail[c]) nRail++;
      if (nearDock[c]) dk = true;
    }
    const d = medianDist(cells);
    const near = nNear >= NEAR_SHARE * cells.length;
    nearFrac.push(nNear / cells.length);
    let inner = 0;
    for (const c of cells) if ((cx(c) - centre.x) ** 2 + (cy(c) - centre.y) ** 2 < 9e6) inner++;
    innerCells.push(inner);
    slope /= cells.length;
    slopes.push(slope);
    dCentre.push(d);
    areas.push(cells.length * CELL_AREA);
    const u1 = rng.next(), u2 = rng.next(), u3 = rng.next();
    u2s.push(u2);
    let type: DistrictType;
    let lb = false; // business lean
    let fixed = false;
    if (i === 0) { type = 'centre'; lb = true; fixed = true; }
    else if (dk) { type = 'docks'; lb = true; fixed = true; }
    else if (d < 3000) {
      if (near && u1 < 0.35) { type = 'industrial'; lb = true; fixed = true; }
      else { type = 'tenement'; lb = u2 < 0.3; }
    } else if (d < 6000) {
      if (nRail >= NEAR_SHARE * cells.length && u1 < 0.2) { type = u3 < 0.5 ? 'industrial' : 'business_park'; lb = true; fixed = true; }
      else {
        type = u2 < (slope > 0.06 ? 0.8 : 0.5) ? 'villa' : 'terrace';
        lb = type === 'terrace' && u3 < 0.1;
      }
    } else {
      if (atEnd[i] && u1 < 0.15) { type = 'business_park'; lb = true; fixed = true; }
      else { type = u2 < 0.5 ? 'scheme' : 'estate'; lb = u3 < 0.05; }
    }
    types.push(type);
    lean.push(lb ? 'business' : 'housing');
    forced.push(fixed);
  }

  // Industrial must not swamp the close-in ring (<= 25% of the land within 3 km): revert the
  // least river/rail-adjacent industrial districts there to tenement.
  {
    let innerTotal = 0, innerInd = 0;
    for (let i = 1; i < D; i++) {
      innerTotal += innerCells[i];
      if (types[i] === 'industrial') innerInd += innerCells[i];
    }
    const cand = [...Array(D).keys()].filter((i) => types[i] === 'industrial' && innerCells[i] > 0 && dCentre[i] < 3000)
      .sort((a, b) => nearFrac[a] - nearFrac[b] || a - b);
    for (const i of cand) {
      if (innerInd <= 0.25 * innerTotal) break;
      types[i] = 'tenement'; forced[i] = false; lean[i] = u2s[i] < 0.3 ? 'business' : 'housing';
      innerInd -= innerCells[i];
    }
    // Tenements should hold at least half of the close-in land: promote the terrace/villa
    // districts reaching furthest into the inner disc (most inner cells first).
    let innerTen = 0;
    for (let i = 1; i < D; i++) if (types[i] === 'tenement') innerTen += innerCells[i];
    const promo = [...Array(D).keys()].filter((i) => (types[i] === 'terrace' || types[i] === 'villa') && innerCells[i] > 0)
      .sort((a, b) => innerCells[b] - innerCells[a] || a - b);
    for (const i of promo) {
      if (innerTen >= 0.5 * innerTotal) break;
      types[i] = 'tenement'; lean[i] = u2s[i] < 0.3 ? 'business' : 'housing';
      innerTen += innerCells[i];
    }
  }

  // Terrace land within [TERRACE_MIN_KM2, TERRACE_MAX_KM2] (x k^2): the flattest villas become
  // terraces, then the steepest terraces become villas (by mean slope, then the type draw, then index).
  {
    const k = Math.min(1, size / 15000);
    const lo = TERRACE_MIN_KM2 * 1e6 * k * k, hi = TERRACE_MAX_KM2 * 1e6 * k * k;
    let terrace = 0, villa = 0;
    for (let i = 1; i < D; i++) {
      if (types[i] === 'terrace') terrace += areas[i];
      if (types[i] === 'villa') villa += areas[i];
    }
    const villaMin = VILLA_MIN_KM2 * 1e6 * k * k;
    const flattest = [...Array(D).keys()].filter((i) => types[i] === 'villa')
      .sort((a, b) => slopes[a] - slopes[b] || u2s[b] - u2s[a] || a - b);
    for (const i of flattest.slice(0, -1)) {
      if (terrace >= lo) break;
      if (villa - areas[i] < villaMin) continue;
      types[i] = 'terrace'; lean[i] = 'housing';
      terrace += areas[i]; villa -= areas[i];
    }
    const steepest = [...Array(D).keys()].filter((i) => types[i] === 'terrace')
      .sort((a, b) => slopes[b] - slopes[a] || u2s[a] - u2s[b] || a - b);
    for (const i of steepest) {
      if (terrace <= hi) break;
      if (terrace - areas[i] < lo) continue;
      types[i] = 'villa'; lean[i] = 'housing';
      terrace -= areas[i]; villa += areas[i];
    }
  }

  // Keep business-lean area within 22-33% of the districts' area (deterministic nudges).
  {
    const total = areas.reduce((a, b) => a + b, 0);
    const share = (): number => areas.reduce((s, a, i) => s + (lean[i] === 'business' ? a : 0), 0) / total;
    const byDist = [...Array(D).keys()].filter((i) => !forced[i]).sort((a, b) => dCentre[a] - dCentre[b] || a - b);
    for (const i of byDist) {
      if (share() >= 0.22) break;
      if (lean[i] === 'housing' && (types[i] === 'tenement' || types[i] === 'terrace')) lean[i] = 'business';
    }
    for (const i of [...byDist].reverse()) {
      if (share() <= 0.33) break;
      if (lean[i] === 'business') lean[i] = 'housing';
    }
  }

  const districts: District[] = [];
  for (let i = 0; i < D; i++) {
    districts.push({
      id: i, name: '', lean: lean[i], type: types[i],
      polygon: traceOutline(cellLists[i], W), cells: cellLists[i], area: areas[i],
    });
  }

  return {
    districts,
    districtAt(x: number, y: number): number {
      // the far edges (x or y == size, where rail lines end) belong to the last cell
      if (!(x >= 0 && y >= 0 && x <= W * CELL && y <= W * CELL)) return -1;
      return final[Math.min(W - 1, Math.floor(y / CELL)) * W + Math.min(W - 1, Math.floor(x / CELL))];
    },
  };
}
