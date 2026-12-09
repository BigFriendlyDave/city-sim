import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { WaterBody } from '../model/types';

const CELL = 25; // side raster resolution, metres
const BUCKET = 200; // centreline segment bucket size, metres

export interface RiverSide {
  /** 1 for the north side of the river, -1 for the south side. */
  side(p: Vec2): 1 | -1;
  /** Distance in metres from p to the river centreline. */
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
 * Which side of the river a point is on, valid even where the river meanders back on itself.
 * A 25 m raster is flood-filled from the top edge with the river polygon as the barrier: reached
 * dry cells are north (1), the rest south (-1). Cells inside the river take the side of the
 * nearest dry cell, ties going north.
 */
export function buildRiverSide(size: number, river: WaterBody): RiverSide {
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

  // Wet cells: breadth-first from dry cells, north sources queued first so ties go north.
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

  // Per bucket, the centreline segments that can be nearest to some point in it. With dc the exact
  // distance from the bucket centre to the centreline and h the centre-to-corner distance, the
  // nearest segment is within dc + h of any point in the bucket, and a segment that is nearest to
  // such a point is within dc + 2h of the centre. Queries scan only those candidates (still exact).
  const cl = river.centreline;
  const nb = Math.max(1, Math.ceil(size / BUCKET));
  const nSeg = Math.max(0, cl.length - 1);
  const h = (BUCKET * Math.SQRT2) / 2;
  const cand: Int32Array[] = new Array(nb * nb);
  const dSq = new Float64Array(nSeg);
  for (let by = 0; by < nb; by++) {
    for (let bx = 0; bx < nb; bx++) {
      const c = { x: (bx + 0.5) * BUCKET, y: (by + 0.5) * BUCKET };
      let dc = Infinity;
      for (let i = 0; i < nSeg; i++) {
        const d = segDist(c, cl[i], cl[i + 1]);
        dSq[i] = d;
        if (d < dc) dc = d;
      }
      const lim = dc + 2 * h;
      const list: number[] = [];
      for (let i = 0; i < nSeg; i++) if (dSq[i] <= lim) list.push(i);
      cand[by * nb + bx] = Int32Array.from(list);
    }
  }
  const clampB = (v: number): number => Math.min(nb - 1, Math.max(0, Math.floor(v / BUCKET)));

  return {
    side(p) {
      const i = Math.min(n - 1, Math.max(0, Math.floor(p.x / CELL)));
      const j = Math.min(n - 1, Math.max(0, Math.floor(p.y / CELL)));
      return label[j * n + i] === 2 ? -1 : 1;
    },
    dist(p) {
      // inside the map the bucket candidates are exact; outside it the clamped bucket is used
      const list = cand[clampB(p.y) * nb + clampB(p.x)];
      let best = Infinity;
      for (let k = 0; k < list.length; k++) {
        const d = segDist(p, cl[list[k]], cl[list[k] + 1]);
        if (d < best) best = d;
      }
      return best;
    },
  };
}
