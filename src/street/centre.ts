// The outside of a shopping centre: an entrance in the middle of each side, its shops' windows between them, and paving
// round it. Its own seed, so that no other draw for the building changes.
import { deriveSeed, makeRng } from '../core/rng';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { Business, City, Plot } from '../model/types';
import { frontNormal } from './looks';
import { paintFor } from './shops';
import type { Centre } from './types';

/** An entrance's width, the plain wall at each corner, how far the paving reaches out (under the pavement's edge), and the
 * size of its pieces (m). */
const WAY = 10, CORNER = 1.2, PAVED = 5, PIECE = 2;
/** The ground is looked at this often along a window or an entrance (m). */
const LOOK = 1;
const ACCENTS = ['#1f5f73', '#7a2f4a', '#2f5a43', '#8a4a1f', '#3a3f6b'];

const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** `surface` is the drawn ground at a point. */
export function centreOf(city: City, plot: Plot, shops: readonly Business[], surface: (p: Vec2) => number): Centre {
  const rng = makeRng(deriveSeed(plot.seed ^ deriveSeed(city.seed, 'street'), 'centre'));
  const F = plot.footprint, n = F.length;
  const accent = rng.pick(ACCENTS);
  /** A stretch of wall, with the lowest and the highest ground along it. */
  const stretch = (i: number, s0: number, s1: number): { a: Vec2; b: Vec2; n: Vec2; foot: number; floor: number } => {
    const p = F[i], q = F[(i + 1) % n], len = dist(p, q);
    const a = lerp(p, q, s0 / len), b = lerp(p, q, s1 / len);
    let foot = Infinity, floor = -Infinity;
    const count = Math.max(1, Math.ceil((s1 - s0) / LOOK));
    for (let k = 0; k <= count; k++) {
      const z = surface(lerp(a, b, k / count));
      if (z < foot) foot = z;
      if (z > floor) floor = z;
    }
    return { a, b, n: normals[i], foot, floor };
  };
  const normals = F.map((_, i) => frontNormal([...F.slice(i), ...F.slice(0, i)]));

  // each side's wall on either side of its entrance
  const ways: Centre['ways'] = [], walls: { i: number; from: number; to: number; count: number }[] = [];
  F.forEach((p, i) => {
    const len = dist(p, F[(i + 1) % n]);
    if (len < WAY + 2 * CORNER) return;
    const m = len / 2;
    ways.push(stretch(i, m - WAY / 2, m + WAY / 2));
    walls.push({ i, from: CORNER, to: m - WAY / 2, count: 0 }, { i, from: m + WAY / 2, to: len - CORNER, count: 0 });
  });
  // the shops, one at a time to the wall where each would have the most room
  if (walls.length) for (let k = 0; k < shops.length; k++) {
    let best = walls[0];
    for (const w of walls) if ((w.to - w.from) / (w.count + 1) > (best.to - best.from) / (best.count + 1) + 1e-6) best = w;
    best.count++;
  }
  const order = shops.slice();
  for (let k = order.length - 1; k > 0; k--) { const j = rng.int(0, k); [order[k], order[j]] = [order[j], order[k]]; }
  const units: Centre['units'] = [];
  for (const w of walls) for (let k = 0; k < w.count; k++) {
    const b = order[units.length], wide = (w.to - w.from) / w.count;
    units.push({ ...stretch(w.i, w.from + k * wide, w.from + (k + 1) * wide), name: b.name, trade: b.trade, turn: rng.int(0, 3), ...paintFor(b.trade, rng) });
  }

  // paving out to the pavement, in pieces that follow the ground
  const outer = F.map((p, i) => {
    const u = normals[(i + n - 1) % n], v = normals[i], k = PAVED / (1 + u.x * v.x + u.y * v.y);
    return { x: p.x + (u.x + v.x) * k, y: p.y + (u.y + v.y) * k };
  });
  const paving: Centre['paving'] = F.map((p, i) => {
    const q = F[(i + 1) % n], across = Math.ceil(PAVED / PIECE) + 1, along = Math.ceil(dist(outer[i], outer[(i + 1) % n]) / PIECE) + 1;
    const pts: Vec2[] = [];
    for (let r = 0; r < across; r++) for (let c = 0; c < along; c++) pts.push(lerp(lerp(p, q, c / (along - 1)), lerp(outer[i], outer[(i + 1) % n], c / (along - 1)), r / (across - 1)));
    return { along, pts, z: pts.map(surface) };
  });
  return { accent, ways, units, paving };
}
