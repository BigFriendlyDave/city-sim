import type { Vec2 } from '../core/geom';
import { heightAt } from '../gen/terrain';
import type { City, Grade } from '../model/types';

// The ground as every scene's mesh draws it: a grid in step with the world's, each cell in two triangles. Railway
// cuttings and water are cut into it elsewhere. Where a big station stands on a slope it is levelled, with grass banks.
export const GROUND_STEP = 10;

/** Metres out for each metre up a grass bank, and the furthest a bank may reach (m). */
const BANK = 2;
export const BANK_REACH = 24;

const graded = new WeakMap<City, Map<number, Grade[]> | null>();
/** The strips that may change the ground in a cell of the grid. */
export function gradesIn(city: City, i: number, j: number): Grade[] | undefined {
  let m = graded.get(city);
  if (m === undefined) {
    m = null;
    for (const n of city.rail.nodes) for (const g of n.hall?.grades ?? []) {
      m ??= new Map();
      const r = Math.max(g.wa, g.wb) * (g.square ? 1.5 : 1) + BANK_REACH, lo = (v: number): number => Math.floor((v - r) / GROUND_STEP), hi = (v: number): number => Math.floor((v + r) / GROUND_STEP);
      for (let x = lo(Math.min(g.a.x, g.b.x)); x <= hi(Math.max(g.a.x, g.b.x)); x++) for (let y = lo(Math.min(g.a.y, g.b.y)); y <= hi(Math.max(g.a.y, g.b.y)); y++) {
        const l = m.get(x * 1e6 + y);
        if (l) l.push(g); else m.set(x * 1e6 + y, [g]);
      }
    }
    graded.set(city, m);
  }
  return m?.get(i * 1e6 + j);
}
/** Height z at p once the ground is levelled: as it was, but no further from a strip than its banks allow. */
export function levelled(list: Grade[], p: Vec2, z: number): number {
  let lo = -Infinity, hi = Infinity, least = -Infinity, most = Infinity;
  for (const g of list) {
    const dx = g.b.x - g.a.x, dy = g.b.y - g.a.y, l = Math.sqrt(dx * dx + dy * dy) || 1, ex = p.x - g.a.x, ey = p.y - g.a.y;
    const s = (ex * dx + ey * dy) / l, t = Math.max(0, Math.min(1, s / l)), past = s - t * l, off = Math.abs(ex * dy - ey * dx) / l, wide = g.wa + (g.wb - g.wa) * t;
    const beside = g.square ? Math.max(0, off - wide) : off, d = Math.max(0, Math.sqrt(past * past + beside * beside) - (g.square ? 0 : wide));
    if (d > BANK_REACH) continue;
    const h = g.za + (g.zb - g.za) * t;
    if (g.square) { least = Math.max(least, h - d / BANK); most = Math.min(most, h + d / BANK); } else { lo = Math.max(lo, h - d / BANK); hi = Math.min(hi, h + d / BANK); }
  }
  // between two strips too close for a bank: half way; and under the building always level
  return Math.max(least, Math.min(most, lo > hi ? (lo + hi) / 2 : Math.max(lo, Math.min(hi, z))));
}
const level = (city: City, p: Vec2, z: number): number => {
  const list = gradesIn(city, Math.floor(p.x / GROUND_STEP), Math.floor(p.y / GROUND_STEP));
  return list ? levelled(list, p, z) : z;
};

export const ground = (city: City, p: Vec2): number => level(city, p, heightAt(city.terrain, p.x, p.y));

/** `h`, or higher where a ground cell with these corners is drawn above it at (u, v). */
export function overCell(h: number, u: number, v: number, z00: number, z10: number, z01: number, z11: number): number {
  const bil = z00 + u * (z10 - z00) + v * (z01 - z00) + u * v * (z11 - z10 - z01 + z00);
  const tri = inCell(u, v, z00, z10, z01, z11);
  if (bil > h) h = bil;
  if (tri > h) h = tri;
  return h;
}
/** The height of a cell's two triangles at (u, v). */
export const inCell = (u: number, v: number, z00: number, z10: number, z01: number, z11: number): number =>
  (u >= v ? z00 + u * (z10 - z00) + v * (z11 - z10) : z00 + u * (z11 - z01) + v * (z01 - z00));

/** The world grid's ground heights, before any levelling, as the mesh stores them, kept as they are asked for. */
const corners = new WeakMap<City, Map<number, number>>();
export function corner(city: City, i: number, j: number): number {
  let known = corners.get(city);
  if (!known) { known = new Map(); corners.set(city, known); }
  const key = i * 1e6 + j;
  let z = known.get(key);
  if (z === undefined) { z = Math.fround(heightAt(city.terrain, i * GROUND_STEP, j * GROUND_STEP)); known.set(key, z); }
  return z;
}

/** The drawn ground at p before anything is cut into it, from the one cell of the world grid around it. */
export function uncut(city: City, p: Vec2): number {
  const fx = p.x / GROUND_STEP, fy = p.y / GROUND_STEP;
  const i = Math.floor(fx), j = Math.floor(fy);
  return level(city, p, overCell(heightAt(city.terrain, p.x, p.y), fx - i, fy - j, corner(city, i, j), corner(city, i + 1, j), corner(city, i, j + 1), corner(city, i + 1, j + 1)));
}
