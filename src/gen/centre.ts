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
/** If the 12% rule drops fewer than MIN_DROP of the sides, sides over 6% go too, up to TARGET_DROP. */
const SOFT_GRID_SLOPE = 0.06;
const MIN_DROP = 0.03;
const TARGET_DROP = 0.05;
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
          if (p.x < 0 || p.y < 0 || p.x > size || p.y > size || water.isWater(p.x, p.y) || water.side(p) !== 1) wet++;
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
 * Block sides touching water are left out. Hills break the grid: every side steeper than 12% is
 * dropped; if that drops fewer than 3% of the sides, the steepest remaining sides over 6% are
 * dropped too until about 5% are gone (steepest first, ties by index). A side is never dropped if
 * that would disconnect its two ends from each other.
 */
export function buildCentreGrid(
  seed: number, t: Terrain, centre: Vec2, angle: number, g: RoadGraph,
  isWater: (x: number, y: number) => boolean,
): void {
  void seed; // the grid is fully determined by the placement and terrain; kept for the stage signature
  const { nu, nv } = gridDims(t.size);
  const hu = (nu * DU) / 2, hv = (nv * DV) / 2;
  const { u, v } = axes(angle);
  const nodeId = (i: number, j: number): number => j * (nu + 1) + i;
  const pos = (id: number): Vec2 => at(centre, u, v, -hu + (id % (nu + 1)) * DU, -hv + Math.floor(id / (nu + 1)) * DV);

  // Block sides: water test and steepness (max slope at the midpoint and every 25 m).
  const sides: { a: number; b: number; slope: number; keep: boolean }[] = [];
  for (let j = 0; j <= nv; j++) {
    for (let i = 0; i <= nu; i++) {
      if (i < nu) sides.push({ a: nodeId(i, j), b: nodeId(i + 1, j), slope: 0, keep: true });
      if (j < nv) sides.push({ a: nodeId(i, j), b: nodeId(i, j + 1), slope: 0, keep: true });
    }
  }
  for (const sd of sides) {
    const p = pos(sd.a), q = pos(sd.b);
    const L = Math.sqrt((q.x - p.x) * (q.x - p.x) + (q.y - p.y) * (q.y - p.y));
    const n = Math.ceil(L / 5);
    let slope = slopeAt(t, (p.x + q.x) / 2, (p.y + q.y) / 2);
    for (let k = 0; k <= n; k++) {
      const x = p.x + ((q.x - p.x) * k) / n, y = p.y + ((q.y - p.y) * k) / n;
      if (x < 0 || y < 0 || x > t.size || y > t.size || isWater(x, y)) sd.keep = false;
      if (k > 0 && k < n && k % 5 === 0) slope = Math.max(slope, slopeAt(t, x, y));
    }
    sd.slope = slope;
  }

  // Drop steep sides without disconnecting the grid.
  const adj: number[][] = Array.from({ length: (nu + 1) * (nv + 1) }, () => []);
  sides.forEach((sd, k) => { if (sd.keep) { adj[sd.a].push(k); adj[sd.b].push(k); } });
  const stillLinked = (k: number): boolean => {
    const { a, b } = sides[k];
    const seen = new Uint8Array(adj.length);
    const stack = [a];
    seen[a] = 1;
    while (stack.length) {
      const x = stack.pop()!;
      if (x === b) return true;
      for (const e of adj[x]) {
        if (e === k || !sides[e].keep) continue;
        const y = sides[e].a === x ? sides[e].b : sides[e].a;
        if (!seen[y]) { seen[y] = 1; stack.push(y); }
      }
    }
    return false;
  };
  const order = sides.map((_, k) => k).filter((k) => sides[k].keep)
    .sort((p, q) => sides[q].slope - sides[p].slope || p - q);
  let dropped = 0;
  const drop = (k: number): void => { if (stillLinked(k)) { sides[k].keep = false; dropped++; } };
  for (const k of order) if (sides[k].slope > MAX_GRID_SLOPE) drop(k);
  if (dropped < MIN_DROP * sides.length) {
    const target = Math.round(TARGET_DROP * sides.length);
    for (const k of order) {
      if (dropped >= target) break;
      if (sides[k].keep && sides[k].slope > SOFT_GRID_SLOPE) drop(k);
    }
  }

  for (const sd of sides) if (sd.keep) g.addPolyline([pos(sd.a), pos(sd.b)], 'local', GRID_WIDTH, { snap: 1 });
}
