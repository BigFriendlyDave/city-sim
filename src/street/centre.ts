// The outside of a shopping centre: an entrance in the middle of each side, its shops' windows between them, with one shop
// round each corner, and paving round it. Its own seed, so that no other draw for the building changes.
import { deriveSeed, makeRng } from '../core/rng';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { Business, City, Plot } from '../model/types';
import { frontNormal } from './looks';
import { paintFor } from './shops';
import type { Centre } from './types';

/** An entrance's width, the post at each corner, how far the paving reaches out (under the pavement's edge), and the
 * size of its pieces (m). */
const WAY = 10, CORNER = 0.3, PAVED = 5, PIECE = 2;
/** The windows of a shop round a corner share a floor if it is no more than this above the ground under either (m). */
const SHARED = 2;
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

  const ways: Centre['ways'] = [];
  /** Each side's entrance, along it; null where it is too short for one. */
  const middles = F.map((p, i) => {
    const len = dist(p, F[(i + 1) % n]);
    if (len < WAY + 2 * CORNER) return null;
    ways.push(stretch(i, len / 2 - WAY / 2, len / 2 + WAY / 2));
    return { from: len / 2 - WAY / 2, to: len / 2 + WAY / 2, len };
  });
  // the walls from each entrance round the corner to the next
  type Face = { i: number; from: number; to: number };
  const runs: { faces: Face[]; long: number; count: number }[] = [];
  F.forEach((_, i) => {
    const k = (i + 1) % n, a = middles[i], b = middles[k], faces: Face[] = [];
    if (a) faces.push({ i, from: a.to, to: a.len - CORNER });
    if (b) faces.push({ i: k, from: CORNER, to: b.from });
    if (faces.length) runs.push({ faces, long: faces.reduce((t, f) => t + f.to - f.from, 0), count: 0 });
  });
  // the shops, one at a time to where each would have the most room
  if (runs.length) for (let k = 0; k < shops.length; k++) {
    let best = runs[0];
    for (const r of runs) if (r.long / (r.count + 1) > best.long / (best.count + 1) + 1e-6) best = r;
    best.count++;
  }
  const order = shops.slice();
  for (let k = order.length - 1; k > 0; k--) { const j = rng.int(0, k); [order[k], order[j]] = [order[j], order[k]]; }
  const units: Centre['units'] = [];
  let next = 0;
  const shop = (...faces: Face[]): void => {
    const b = order[next++], look = { name: b.name, trade: b.trade, turn: rng.int(0, 3), ...paintFor(b.trade, rng) };
    const all = faces.map((f) => stretch(f.i, f.from, f.to)), floor = Math.max(...all.map((f) => f.floor)), level = all.every((f) => floor - f.foot <= SHARED);
    for (const f of all) units.push({ ...f, ...(level ? { floor } : {}), ...look });
  };
  const row = ({ i, from, to }: Face, count: number): void => { for (let k = 0; k < count; k++) shop({ i, from: from + ((to - from) * k) / count, to: from + ((to - from) * (k + 1)) / count }); };
  for (const { faces: [a, b], long, count } of runs) {
    if (!count) continue;
    if (!b) { row(a, count); continue; }
    // one has the corner, with a window on each side and twice the room of the others, which share out the rest
    const wide = long / (count + 1), before = Math.max(0, Math.min(count - 1, Math.round((a.to - a.from) / wide) - 1)), after = count - 1 - before;
    const turn = a.from + before * wide, end = b.to - after * wide;
    row({ ...a, to: turn }, before);
    shop({ ...a, from: turn }, { ...b, to: end });
    row({ ...b, from: end }, after);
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
