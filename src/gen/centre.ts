import { makeRng, deriveSeed } from '../core/rng';
import { datan2, dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';
import { slopeAt } from './terrain';
import type { Water } from './water';
import type { Terrain } from '../model/types';
import type { RoadGraph } from './roadgraph';

const DEG = 3.141592653589793 / 180;
/** Grid street spacing along the grid axis and across it (metres). */
const DU = 110;
const DV = 140;
const MAX_GRID_SLOPE = 0.12;
const GRID_WIDTH = 9;

/** Grid cell counts: 14 x 11 at full size (1540 m x 1540 m), scaled down for small cities. */
function gridDims(size: number): { nu: number; nv: number } {
  const k = Math.min(1, size / 15000);
  return { nu: Math.max(4, Math.round(14 * k)), nv: Math.max(3, Math.round(11 * k)) };
}

/** River centreline y at x (linear interpolation; clamped to the map). */
export function riverYAt(water: Water, x: number): number {
  const cl = water.bodies.find((b) => b.kind === 'river')!.centreline;
  let best = cl[0].y, bd = Infinity;
  for (let i = 1; i < cl.length; i++) {
    const a = cl[i - 1], b = cl[i];
    if ((a.x - x) * (b.x - x) <= 0 && a.x !== b.x) return a.y + ((x - a.x) / (b.x - a.x)) * (b.y - a.y);
    const d = Math.abs(a.x - x);
    if (d < bd) { bd = d; best = a.y; }
  }
  return best;
}

function axes(angle: number): { u: Vec2; v: Vec2 } {
  const c = dcos(angle), s = dsin(angle);
  return { u: { x: c, y: s }, v: { x: -s, y: c } };
}

const at = (c: Vec2, u: Vec2, v: Vec2, a: number, b: number): Vec2 =>
  ({ x: c.x + u.x * a + v.x * b, y: c.y + u.y * a + v.y * b });

/**
 * Centre point north of the river near the middle of the map, the grid rotation
 * (local river bearing +-5 deg) and the grid outline.
 */
export function placeCentre(seed: number, t: Terrain, water: Water): { centre: Vec2; gridAngle: number; gridPolygon: Vec2[] } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'centre'));
  const jitter = rng.range(-5, 5) * DEG;
  const { nu, nv } = gridDims(size);
  const hu = (nu * DU) / 2, hv = (nv * DV) / 2;
  const span = 600 * k;
  const bearing = (x: number): number => {
    const x1 = Math.max(0, x - span), x2 = Math.min(size, x + span);
    return datan2(riverYAt(water, x2) - riverYAt(water, x1), x2 - x1);
  };

  let best: { cost: number; c: Vec2; angle: number } | null = null;
  for (let xi = -12; xi <= 12; xi++) {
    const x = size / 2 + xi * 100 * k;
    const angle = bearing(x) + jitter;
    const { u, v } = axes(angle);
    for (let d = 780; d <= 980; d += 40) {
      const c = { x, y: riverYAt(water, x) - d * k };
      let wet = 0, slope = 0, ns = 0;
      for (let a = -hu - 30; a <= hu + 30; a += 50) {
        for (let b = -hv - 30; b <= hv + 30; b += 50) {
          const p = at(c, u, v, a, b);
          if (p.x < 0 || p.y < 0 || p.x > size || p.y > size || water.isWater(p.x, p.y)) wet++;
        }
      }
      for (let a = -hu; a <= hu; a += 110) {
        for (let b = -hv; b <= hv; b += 140) {
          const p = at(c, u, v, a, b);
          slope += slopeAt(t, p.x, p.y);
          ns++;
        }
      }
      const cost = wet * 10 + (100 * slope) / ns + 0.0005 * Math.abs(x - size / 2) + rng.next();
      if (!best || cost < best.cost) best = { cost, c, angle };
    }
  }
  const { c, angle } = best!;
  const { u, v } = axes(angle);
  return {
    centre: c,
    gridAngle: angle,
    gridPolygon: [at(c, u, v, -hu, -hv), at(c, u, v, hu, -hv), at(c, u, v, hu, hv), at(c, u, v, -hu, hv)],
  };
}

/**
 * Centre street grid, 110 m along the grid axis x 140 m across, rotated by angle, as local roads.
 * Blocks sides steeper than 12% are dropped (the hills that break the grid), as are any that touch
 * water when isWater is given.
 */
export function buildCentreGrid(
  seed: number, t: Terrain, centre: Vec2, angle: number, g: RoadGraph,
  isWater?: (x: number, y: number) => boolean,
): void {
  void seed; // the grid is fully determined by the placement; kept for the stage signature
  const { nu, nv } = gridDims(t.size);
  const hu = (nu * DU) / 2, hv = (nv * DV) / 2;
  const { u, v } = axes(angle);
  const node = (i: number, j: number): Vec2 => at(centre, u, v, -hu + i * DU, -hv + j * DV);
  const ok = (p: Vec2, q: Vec2): boolean => {
    const L = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y));
    const n = Math.ceil(L / 5);
    for (let s = 0; s <= n; s++) {
      const x = p.x + ((q.x - p.x) * s) / n, y = p.y + ((q.y - p.y) * s) / n;
      if (x < 0 || y < 0 || x > t.size || y > t.size) return false;
      if (isWater && isWater(x, y)) return false;
      if (s > 0 && s < n && s % 5 === 0 && slopeAt(t, x, y) > MAX_GRID_SLOPE) return false;
    }
    return slopeAt(t, (p.x + q.x) / 2, (p.y + q.y) / 2) <= MAX_GRID_SLOPE;
  };
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      const p = node(i, j);
      if (i < nu) { const q = node(i + 1, j); if (ok(p, q)) g.addPolyline([p, q], 'local', GRID_WIDTH, { snap: 1 }); }
      if (j < nv) { const q = node(i, j + 1); if (ok(p, q)) g.addPolyline([p, q], 'local', GRID_WIDTH, { snap: 1 }); }
    }
  }
}
