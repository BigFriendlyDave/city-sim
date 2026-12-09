import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist, pointInPolygon, polygonArea } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { slopeAt } from './terrain';
import { segDist2 } from './plotgeom';
import { HOUSING, PARK_MARGIN, PARK_MIN_AREA, PARK_RAYS, PARK_STEP, PARK_TRIES, PCELL, TAU } from './plotspec';
import type { PlotWorld } from './plotworld';
import type { District, OpenSpace } from '../model/types';

/**
 * Parks and playing fields: star-shaped blobs grown by ray marching on an 8 m free-ground raster
 * (not water, rail, or a local/main road corridor plus margin), at least 2 ha. Housing districts get
 * one park attempt, steep ground gets extras, and sparse scheme/estate interiors get playing fields.
 */
export function placeOpenSpaces(w: PlotWorld): void {
  const { ctx } = w;
  const { size, roads, districtAt, terrain } = ctx;
  const PN = Math.ceil(size / PCELL);
  const pfree = new Uint8Array(PN * PN); // 0 unknown, 1 free, 2 not free
  const openMask = new Uint8Array(PN * PN);

  const parkFree = (x: number, y: number): boolean => {
    if (!(x >= 0 && y >= 0 && x < size && y < size)) return false;
    const i = Math.floor(x / PCELL), j = Math.floor(y / PCELL);
    const k = j * PN + i;
    let v = pfree[k];
    if (v === 0) {
      const cx = (i + 0.5) * PCELL, cy = (j + 0.5) * PCELL;
      let ok = !w.natural(cx, cy);
      if (ok) {
        w.segsIn(cx - 25, cy - 25, cx + 25, cy + 25, (m) => {
          const e = roads.edges[w.sEdge[m]];
          if (e.cls === 'lane' || e.cls === 'footpath') return false;
          const lim = e.width / 2 + PARK_MARGIN + PCELL * 0.71;
          if (segDist2(cx, cy, w.sx0[m], w.sy0[m], w.sx1[m], w.sy1[m]) < lim * lim) { ok = false; return true; }
          return false;
        });
      }
      v = ok ? 1 : 2;
      pfree[k] = v;
    }
    return v === 1;
  };
  const stampOpen = (poly: Vec2[]): void => {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of poly) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); }
    for (let j = Math.max(0, Math.floor(minY / PCELL) - 1); j <= Math.min(PN - 1, Math.floor(maxY / PCELL) + 1); j++) {
      for (let i = Math.max(0, Math.floor(minX / PCELL) - 1); i <= Math.min(PN - 1, Math.floor(maxX / PCELL) + 1); i++) {
        if (pointInPolygon({ x: (i + 0.5) * PCELL, y: (j + 0.5) * PCELL }, poly)) openMask[j * PN + i] = 1;
      }
    }
    // cells the outline passes through are taken too, so no later outline vertex can land inside this space
    for (let k = 0; k < poly.length; k++) {
      const p = poly[k], q = poly[(k + 1) % poly.length];
      const n = Math.max(1, Math.ceil(dist(p, q) / (PCELL / 4)));
      for (let m = 0; m <= n; m++) {
        const i = Math.floor((p.x + ((q.x - p.x) * m) / n) / PCELL), j = Math.floor((p.y + ((q.y - p.y) * m) / n) / PCELL);
        if (i >= 0 && j >= 0 && i < PN && j < PN) openMask[j * PN + i] = 1;
      }
    }
  };
  const free = (x: number, y: number): boolean =>
    parkFree(x, y) && openMask[Math.floor(y / PCELL) * PN + Math.floor(x / PCELL)] === 0;

  /** Star-shaped blob grown from (x, y) inside district `did`; null when under the minimum area. */
  const growBlob = (x: number, y: number, did: number, rMax0: number, rot: number, r0: Rng): Vec2[] | null => {
    if (!free(x, y)) return null;
    // Irregular outline: smooth low-order harmonics plus a little per-ray jitter modulate the reach.
    const p1 = r0.range(0, TAU), p2 = r0.range(0, TAU), p3 = r0.range(0, TAU);
    const a1 = r0.range(0.1, 0.22), a2 = r0.range(0.06, 0.14), a3 = r0.range(0.03, 0.09);
    const rad: number[] = [];
    for (let k = 0; k < PARK_RAYS; k++) {
      const a = rot + (k * TAU) / PARK_RAYS;
      const dx = dcos(a), dy = dsin(a);
      const rMax = rMax0 * (1 + a1 * dsin(2 * a + p1) + a2 * dsin(3 * a + p2) + a3 * dsin(5 * a + p3) + r0.range(-0.05, 0.05));
      let r = 0;
      while (r + PARK_STEP <= rMax) {
        const nx = x + dx * (r + PARK_STEP), ny = y + dy * (r + PARK_STEP);
        if (!free(nx, ny) || districtAt(nx, ny) !== did) break;
        r += PARK_STEP;
      }
      rad.push(r);
    }
    for (let pass = 0; pass < 8; pass++) {
      const poly: Vec2[] = rad.map((r, k) => {
        const a = rot + (k * TAU) / PARK_RAYS;
        return { x: x + dcos(a) * r, y: y + dsin(a) * r };
      });
      // chords between rays must stay on free ground too
      let ok = true;
      for (let k = 0; k < PARK_RAYS && ok; k++) {
        const p = poly[k], q = poly[(k + 1) % PARK_RAYS];
        const n = Math.max(1, Math.ceil(dist(p, q) / 5));
        for (let m = 1; m < n; m++) {
          const f = m / n;
          if (!free(p.x + (q.x - p.x) * f, p.y + (q.y - p.y) * f)) { ok = false; break; }
        }
      }
      if (ok) return Math.abs(polygonArea(poly)) >= PARK_MIN_AREA ? poly : null;
      for (let k = 0; k < PARK_RAYS; k++) rad[k] *= 0.9;
    }
    return null;
  };

  const W = Math.ceil(size / 50);
  const slopeCells = (d: District): number[] => {
    const out: number[] = [];
    for (const c of d.cells) {
      if (slopeAt(terrain, ((c % W) + 0.5) * 50, (Math.floor(c / W) + 0.5) * 50) > 0.1) out.push(c);
    }
    return out;
  };
  const cellPoint = (c: number, r: Rng): Vec2 => ({ x: ((c % W) + r.next()) * 50, y: (Math.floor(c / W) + r.next()) * 50 });
  const addSpace = (poly: Vec2[], kind: OpenSpace['kind'], d: District, n: number): void => {
    stampOpen(poly);
    w.registerOpen(poly, w.openSpaces.length);
    const id = `${kind === 'park' ? 'park' : 'field'}-${w.openSpaces.length}`;
    w.openSpaces.push({ id, kind, polygon: poly, name: `${d.name} ${kind === 'park' ? (n > 0 ? `Park ${n + 1}` : 'Park') : 'Playing Fields'}` });
  };
  const tryBlob = (d: District, cells: number[], rMax: number, tries: number, r: Rng): Vec2[] | null => {
    let best: Vec2[] | null = null, bestA = 0;
    for (let k = 0; k < tries; k++) {
      const p = cellPoint(cells[r.int(0, cells.length - 1)], r);
      if (districtAt(p.x, p.y) !== d.id) continue;
      const poly = growBlob(p.x, p.y, d.id, rMax, r.range(0, TAU), r);
      if (!poly) continue;
      const a = Math.abs(polygonArea(poly));
      if (a > bestA) { bestA = a; best = poly; }
    }
    return best;
  };

  for (const d of ctx.districts) {
    const r = makeRng(deriveSeed(w.base, `park${d.id}`));
    const steep = slopeCells(d);
    let nPark = 0;
    if (HOUSING.has(d.type) && d.lean === 'housing') {
      const poly = tryBlob(d, d.cells, 260, PARK_TRIES, r);
      if (poly) addSpace(poly, 'park', d, nPark++);
    }
    if (steep.length > 20 && nPark === 0 && d.type !== 'centre') {
      const poly = tryBlob(d, steep, 200, 14, r);
      if (poly) addSpace(poly, 'park', d, nPark++);
    }
    if (d.type === 'scheme' || d.type === 'estate') {
      const n = Math.floor(d.area / 1.5e6 + 0.5); // up to 1 playing field per 1.5 km2
      for (let k = 0; k < n; k++) {
        const poly = tryBlob(d, d.cells, 170, 10, r);
        if (poly) addSpace(poly, 'playing_field', d, k);
      }
    }
  }
}
