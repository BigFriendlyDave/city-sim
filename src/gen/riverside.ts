import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { WaterBody } from '../model/types';

const CELL = 25; // side raster resolution, metres
const BUCKET = 200; // centreline segment bucket size, metres

const MIN_REGION = 1_000_000; // m^2 at full size; scaled by k^2

export interface RiverSide {
  /** Land region: 0 is the anchor's, then 1, 2, ... in order of each region's first cell index. */
  region(p: Vec2): number;
  /** 1 on the anchor's (city) region, -1 elsewhere. */
  side(p: Vec2): 1 | -1;
  /** Distance in metres from p to the nearest river-kind centreline. */
  dist(p: Vec2): number;
}

/** Mark the cells whose centre lies inside the polygon (non-zero winding, scanline). */
function fillPolygon(mask: Uint8Array, n: number, poly: Vec2[]): void {
  let minY = Infinity, maxY = -Infinity;
  for (const p of poly) { if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
  const j0 = Math.max(0, Math.floor(minY / CELL)), j1 = Math.min(n - 1, Math.floor(maxY / CELL));
  const xs: number[] = [], dirs: number[] = [];
  for (let j = j0; j <= j1; j++) {
    const yc = j * CELL + CELL / 2;
    xs.length = 0;
    dirs.length = 0;
    for (let k = 0, m = poly.length; k < m; k++) {
      const a = poly[k], b = poly[(k + 1) % m];
      if ((a.y <= yc) === (b.y <= yc)) continue;
      xs.push(a.x + ((yc - a.y) / (b.y - a.y)) * (b.x - a.x));
      dirs.push(b.y > a.y ? 1 : -1);
    }
    const idx = xs.map((_, i) => i).sort((p, q) => xs[p] - xs[q] || p - q);
    let wind = 0;
    for (let t = 0; t < idx.length - 1; t++) {
      wind += dirs[idx[t]];
      if (wind === 0) continue;
      const i0 = Math.max(0, Math.ceil((xs[idx[t]] - CELL / 2) / CELL));
      const i1 = Math.min(n - 1, Math.ceil((xs[idx[t + 1]] - CELL / 2) / CELL) - 1);
      for (let i = i0; i <= i1; i++) mask[j * n + i] = 1;
    }
  }
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}

/**
 * Land regions cut out by the river bodies, valid for any course and where a river meanders back on
 * itself. A 25 m raster has every river-kind polygon as its barrier. Dry cells are flood-filled from
 * the anchor's cell (region 0), then from the remaining dry cells in index order (regions 1, 2, ...).
 * Wet cells take the region of the nearest dry cell, ties going to the lower region (so to region 0).
 * Regions under 1 km^2 x k^2 other than region 0 merge into their largest neighbour.
 */
export function buildRiverSide(size: number, rivers: WaterBody[], anchor: Vec2): RiverSide {
  const k = Math.min(1, size / 15000);
  const n = Math.max(1, Math.ceil(size / CELL));
  const N = n * n;
  const wet = new Uint8Array(N);
  for (const r of rivers) fillPolygon(wet, n, r.polygon);
  const cellOf = (p: Vec2): number => {
    const i = Math.min(n - 1, Math.max(0, Math.floor(p.x / CELL)));
    const j = Math.min(n - 1, Math.max(0, Math.floor(p.y / CELL)));
    return j * n + i;
  };
  const nbrs = (c: number, out: number[]): void => {
    const x = c % n, y = (c - x) / n;
    out.length = 0;
    if (x > 0) out.push(c - 1);
    if (x < n - 1) out.push(c + 1);
    if (y > 0) out.push(c - n);
    if (y < n - 1) out.push(c + n);
  };
  const nb: number[] = [];

  // Region 0's seed: the anchor's cell, or the nearest dry cell to it (breadth-first, neighbour order).
  let seed0 = cellOf(anchor);
  if (wet[seed0]) {
    const seen = new Uint8Array(N);
    seen[seed0] = 1;
    let q = [seed0], found = -1;
    while (q.length && found < 0) {
      const next: number[] = [];
      for (const c of q) {
        nbrs(c, nb);
        for (const d of nb) if (!seen[d]) { seen[d] = 1; if (!wet[d] && found < 0) found = d; next.push(d); }
      }
      q = next;
    }
    seed0 = found;
  }

  // Dry flood fill.
  const label = new Int32Array(N).fill(-1);
  const areas: number[] = [];
  const fill = (start: number, id: number): void => {
    label[start] = id;
    let count = 1;
    const stack = [start];
    while (stack.length) {
      nbrs(stack.pop()!, nb);
      for (const d of nb) if (!wet[d] && label[d] < 0) { label[d] = id; count++; stack.push(d); }
    }
    areas.push(count * CELL * CELL);
  };
  if (seed0 >= 0) fill(seed0, 0);
  else areas.push(0); // all wet: region 0 is empty
  for (let c = 0; c < N; c++) if (!wet[c] && label[c] < 0) fill(c, areas.length);

  // Wet cells: breadth-first from the dry cells, queued by region then index so ties go to the lower region.
  const byRegion: number[][] = areas.map(() => []);
  for (let c = 0; c < N; c++) if (label[c] >= 0) byRegion[label[c]].push(c);
  let queue: number[] = ([] as number[]).concat(...byRegion);
  while (queue.length) {
    const next: number[] = [];
    for (const c of queue) {
      nbrs(c, nb);
      for (const d of nb) if (label[d] < 0) { label[d] = label[c]; next.push(d); }
    }
    queue = next;
  }

  // Merge small regions (never region 0) into their largest neighbour, smallest first (ties by id).
  const R = areas.length;
  const root = areas.map((_, i) => i);
  const find = (r: number): number => { while (root[r] !== r) r = root[r]; return r; };
  if (R > 1) {
    const adj: Set<number>[] = areas.map(() => new Set<number>());
    for (let c = 0; c < N; c++) {
      const x = c % n, a = label[c];
      if (x < n - 1 && label[c + 1] !== a) { adj[a].add(label[c + 1]); adj[label[c + 1]].add(a); }
      if (c + n < N && label[c + n] !== a) { adj[a].add(label[c + n]); adj[label[c + n]].add(a); }
    }
    const area = areas.slice();
    const floor = MIN_REGION * k * k;
    const order = areas.map((_, i) => i).filter((i) => i > 0).sort((p, q) => areas[p] - areas[q] || p - q);
    for (const r0 of order) {
      const r = find(r0);
      if (r === 0 || area[r] >= floor) continue;
      let best = -1;
      for (const m0 of adj[r]) {
        const m = find(m0);
        if (m === r) continue;
        if (best < 0 || area[m] > area[best] || (area[m] === area[best] && m < best)) best = m;
      }
      if (best < 0) continue;
      // keep the lower id as the root so region 0 and seed order survive
      const [keep, gone] = best < r ? [best, r] : [r, best];
      root[gone] = keep;
      area[keep] += area[gone];
      for (const m of adj[gone]) adj[keep].add(m);
    }
  }
  // Renumber: surviving roots keep their order (region 0 first, then by first cell index).
  const ids = new Int32Array(R);
  let nextId = 0;
  for (let r = 0; r < R; r++) if (find(r) === r) ids[r] = nextId++;
  for (let r = 0; r < R; r++) ids[r] = ids[find(r)];
  for (let c = 0; c < N; c++) label[c] = ids[label[c]];

  const dist = makeDist(size, rivers);

  return {
    region(p) {
      return label[cellOf(p)];
    },
    side(p) {
      return label[cellOf(p)] === 0 ? 1 : -1;
    },
    dist,
  };
}

/** Exact distance to the nearest centreline segment of any of the bodies. */
function makeDist(size: number, rivers: WaterBody[]): (p: Vec2) => number {
  // Per bucket, the centreline segments that can be nearest to some point in it. With dc the exact
  // distance from the bucket centre to the centrelines and h the centre-to-corner distance, the
  // nearest segment is within dc + h of any point in the bucket, and a segment that is nearest to
  // such a point is within dc + 2h of the centre. Queries scan only those candidates (still exact).
  const segA: Vec2[] = [], segB: Vec2[] = [];
  for (const r of rivers) for (let i = 0; i + 1 < r.centreline.length; i++) { segA.push(r.centreline[i]); segB.push(r.centreline[i + 1]); }
  const nSeg = segA.length;
  const nbk = Math.max(1, Math.ceil(size / BUCKET));
  const h = (BUCKET * Math.SQRT2) / 2;
  const cand: Int32Array[] = new Array(nbk * nbk);
  const dSq = new Float64Array(nSeg);
  for (let by = 0; by < nbk; by++) {
    for (let bx = 0; bx < nbk; bx++) {
      const c = { x: (bx + 0.5) * BUCKET, y: (by + 0.5) * BUCKET };
      let dc = Infinity;
      for (let i = 0; i < nSeg; i++) {
        const d = segDist(c, segA[i], segB[i]);
        dSq[i] = d;
        if (d < dc) dc = d;
      }
      const lim = dc + 2 * h;
      const list: number[] = [];
      for (let i = 0; i < nSeg; i++) if (dSq[i] <= lim) list.push(i);
      cand[by * nbk + bx] = Int32Array.from(list);
    }
  }
  const clampB = (v: number): number => Math.min(nbk - 1, Math.max(0, Math.floor(v / BUCKET)));

  return (p) => {
    // inside the map the bucket candidates are exact; outside it the clamped bucket is used
    const list = cand[clampB(p.y) * nbk + clampB(p.x)];
    let best = Infinity;
    for (let i = 0; i < list.length; i++) {
      const d = segDist(p, segA[list[i]], segB[list[i]]);
      if (d < best) best = d;
    }
    return best;
  };
}

/**
 * Interim (removed once Tasks 4-7 of the rivers-follow-the-land plan read regions): the stage-1 side
 * test. Dry cells reached by a flood fill from the top edge are 1 ("north"), the rest -1; wet cells
 * take the side of the nearest dry cell, ties going to 1. The compass-based water, rail, road and
 * centre rules still assume this meaning.
 */
export function buildNorthSide(size: number, river: WaterBody): { side(p: Vec2): 1 | -1; dist(p: Vec2): number } {
  const n = Math.max(1, Math.ceil(size / CELL));
  const wet = new Uint8Array(n * n);
  fillPolygon(wet, n, river.polygon);
  // 1 = north, 2 = south, 0 = unlabelled
  const label = new Uint8Array(n * n);
  const stack: number[] = [];
  for (let i = 0; i < n; i++) if (!wet[i]) { label[i] = 1; stack.push(i); }
  while (stack.length) {
    const c = stack.pop()!;
    const x = c % n, y = (c - x) / n;
    if (x > 0 && !wet[c - 1] && !label[c - 1]) { label[c - 1] = 1; stack.push(c - 1); }
    if (x < n - 1 && !wet[c + 1] && !label[c + 1]) { label[c + 1] = 1; stack.push(c + 1); }
    if (y > 0 && !wet[c - n] && !label[c - n]) { label[c - n] = 1; stack.push(c - n); }
    if (y < n - 1 && !wet[c + n] && !label[c + n]) { label[c + n] = 1; stack.push(c + n); }
  }
  for (let c = 0; c < n * n; c++) if (!wet[c] && !label[c]) label[c] = 2;
  let queue: number[] = [];
  for (let c = 0; c < n * n; c++) if (label[c] === 1) queue.push(c);
  for (let c = 0; c < n * n; c++) if (label[c] === 2) queue.push(c);
  while (queue.length) {
    const next: number[] = [];
    for (const c of queue) {
      const x = c % n, y = (c - x) / n;
      const nb = [x > 0 ? c - 1 : -1, x < n - 1 ? c + 1 : -1, y > 0 ? c - n : -1, y < n - 1 ? c + n : -1];
      for (const q of nb) if (q >= 0 && wet[q] && !label[q]) { label[q] = label[c]; next.push(q); }
    }
    queue = next;
  }
  return {
    side(p) {
      const i = Math.min(n - 1, Math.max(0, Math.floor(p.x / CELL)));
      const j = Math.min(n - 1, Math.max(0, Math.floor(p.y / CELL)));
      return label[j * n + i] === 2 ? -1 : 1;
    },
    dist: makeDist(size, [river]),
  };
}
