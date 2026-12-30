import type { Vec2 } from '../core/geom';
import { heightAt } from '../gen/terrain';
import type { City } from '../model/types';

// The ground as every scene's mesh draws it: a grid in step with the world's, each cell in two triangles. Railway
// cuttings and water are cut into it elsewhere.
export const GROUND_STEP = 10;

export const ground = (city: City, p: Vec2): number => heightAt(city.terrain, p.x, p.y);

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

/** The world grid's ground heights as the mesh stores them, kept as they are asked for. */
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
  return overCell(ground(city, p), fx - i, fy - j, corner(city, i, j), corner(city, i + 1, j), corner(city, i, j + 1), corner(city, i + 1, j + 1));
}
