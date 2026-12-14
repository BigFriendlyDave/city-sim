import { makeRng, deriveSeed } from '../core/rng';
import { datan2, dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';
import { slopeAt } from './terrain';
import type { Water } from './water';
import type { Terrain } from '../model/types';
import type { RoadGraph } from './roadgraph';
import { GRID_DU, GRID_DV, gridDims, gridHalf } from './courses';

const DEG = 3.141592653589793 / 180;
/** Grid street spacing along the grid axis and across it (metres). */
const DU = GRID_DU;
const DV = GRID_DV;
const MAX_GRID_SLOPE = 0.12;
/** If the 12% rule drops fewer than MIN_DROP of the sides, sides over 6% go too, up to TARGET_DROP. */
const SOFT_GRID_SLOPE = 0.06;
const MIN_DROP = 0.03;
const TARGET_DROP = 0.05;
const GRID_WIDTH = 9;

function axes(angle: number): { u: Vec2; v: Vec2 } {
  const c = dcos(angle), s = dsin(angle);
  return { u: { x: c, y: s }, v: { x: -s, y: c } };
}

const at = (c: Vec2, u: Vec2, v: Vec2, a: number, b: number): Vec2 =>
  ({ x: c.x + u.x * a + v.x * b, y: c.y + u.y * a + v.y * b });

/** The centre's search: chainage steps (x k) either side of the anchor's, and offsets from the river (x k), metres. */
const CENTRE_S_STEP = 100;
const CENTRE_S_STEPS = 12;
const CENTRE_D: [number, number] = [780, 980];
const CENTRE_D_STEP = 40;
/** Clear gap between the grid's near edge and the river bank, metres (sets the band where the grid is too deep for it). */
const CENTRE_BANK_GAP = 40;

/**
 * The centre's distance band from the river centreline: 780-980 m x k, unless on a small map the grid (whose size
 * shrinks less than k, and has a floor) would then reach the river: the band then starts at the grid's half depth (plus what a 5 deg turn
 * brings a corner in by) + the river's half width + CENTRE_BANK_GAP, and keeps its width.
 */
export function centreBand(size: number, riverHalf: number): [number, number] {
  const k = Math.min(1, size / 15000);
  // the grid turns up to 5 deg off the river: a corner comes in by hu sin(5 deg) (0.1 hu, rounded up)
  const { hu, hv } = gridHalf(size);
  const lo = k < 1 ? Math.max(CENTRE_D[0] * k, hv + 0.1 * hu + riverHalf + CENTRE_BANK_GAP) : CENTRE_D[0];
  return [lo, lo + (CENTRE_D[1] - CENTRE_D[0]) * k];
}
/** The local river bearing is the chord of the river this far (x k) either side of the centre's chainage. */
const BEARING_SPAN = 600;

/**
 * Centre point on the city bank (region 0) 780-980 m (x k) from the river, within 1.2 km (x k) of river chainage of
 * the courses' anchor; the grid rotation (local river bearing +-5 deg) and the grid outline. Candidates step along
 * the river frame and out along its normal (towards the city bank); the cheapest has a dry grid on the city bank
 * (wet lattice points x 10), gentle ground, and lies near the anchor (with a seeded tiebreak).
 */
/** The grid keeps at least this far (x k) from a Pittsburgh-like link canal, metres. */
const CENTRE_LINK_GAP = 100;

export function placeCentre(seed: number, t: Terrain, water: Water): { centre: Vec2; gridAngle: number; gridPolygon: Vec2[] } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'centre'));
  const jitter = rng.range(-5, 5) * DEG;
  const { nu, nv } = gridDims(size);
  const hu = (nu * DU) / 2, hv = (nv * DV) / 2;
  const f = water.frame;
  const anchor = t.courses.anchor;
  const s0 = f.project(anchor).s;
  // the widest river reach sets the band (the grid must clear it wherever the centre lands)
  const riverHalf = Math.max(...water.bodies.filter((b) => b.kind === 'river').flatMap((b) => b.width)) / 2;
  const bearing = (s: number): number => {
    const p0 = f.pointAt(Math.max(0, s - BEARING_SPAN * k)), p1 = f.pointAt(Math.min(f.length, s + BEARING_SPAN * k));
    return datan2(p1.y - p0.y, p1.x - p0.x);
  };

  // a Pittsburgh-like link canal runs upstream of the city: the grid (and a margin) keeps off it altogether (a
  // Glasgow-like grid may cross its canal with bridges)
  const link = water.canalLink ? water.bodies.find((b) => b.kind === 'canal')!.centreline : [];
  let best: { cost: number; c: Vec2; angle: number } | null = null;
  for (let si = -CENTRE_S_STEPS; si <= CENTRE_S_STEPS; si++) {
    const s = s0 + si * CENTRE_S_STEP * k;
    if (s < 0 || s > f.length) continue;
    const base = f.pointAt(s), nrm = f.normalAt(s);
    const [dLo, dHi] = centreBand(size, riverHalf);
    const nd = Math.round((dHi - dLo) / (CENTRE_D_STEP * k));
    for (let i = 0; i <= nd; i++) {
      const d = dLo + ((dHi - dLo) * i) / nd;
      const c = { x: base.x + nrm.x * d, y: base.y + nrm.y * d };
      // another reach of a meandering river (or a second river) can come nearer than the one stepped out from
      const rd = water.riverDist(c);
      const offBand = rd < dLo - 1e-6 || rd > dHi + 1e-6;
      // the grid squares to the river at the centre's own chainage (the nearest reach may not be the one stepped from)
      const angle = bearing(f.project(c).s) + jitter;
      const { u, v } = axes(angle);
      let wet = 0, slope = 0, ns = 0;
      for (let a = -hu - 30; a <= hu + 30; a += 50) {
        for (let b = -hv - 30; b <= hv + 30; b += 50) {
          const p = at(c, u, v, a, b);
          if (p.x < 0 || p.y < 0 || p.x > size || p.y > size || water.isOpenWater(p.x, p.y) || water.region(p) !== 0) wet++;
        }
      }
      for (let a = -hu; a <= hu; a += 110) {
        for (let b = -hv; b <= hv; b += 140) {
          const p = at(c, u, v, a, b);
          slope += slopeAt(t, p.x, p.y);
          ns++;
        }
      }
      let onLink = 0;
      for (const p of link) {
        const a = (p.x - c.x) * u.x + (p.y - c.y) * u.y, b = (p.x - c.x) * v.x + (p.y - c.y) * v.y;
        if (Math.abs(a) <= hu + CENTRE_LINK_GAP * k && Math.abs(b) <= hv + CENTRE_LINK_GAP * k) onLink++;
      }
      const da = c.x - anchor.x, db = c.y - anchor.y;
      const cost = (offBand ? 1e6 : 0) + (onLink ? 1e5 : 0) + wet * 10 + (100 * slope) / ns + 0.0005 * Math.sqrt(da * da + db * db) + rng.next();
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
 * Block sides touching open water (Water.isOpenWater) are left out; sides over the canal stay, and become
 * bridges when the main roads mark water crossings. Hills break the grid: every side steeper than 12% is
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
