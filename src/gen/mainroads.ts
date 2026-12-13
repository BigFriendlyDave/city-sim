import { makeRng, deriveSeed } from '../core/rng';
import { makeNoise } from '../core/noise';
import { datan2, dcos, dsin } from '../core/dmath';
import { dist, segIntersect, simplify } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { heightAt } from './terrain';
import type { Water } from './water';
import type { Terrain } from '../model/types';
import type { RoadGraph } from './roadgraph';

const DEG = 3.141592653589793 / 180;
const STEP = 50;
const MAIN_WIDTH = 14;
/** Radial headings tried each step, relative to the bearing to the target (degrees, preferred first). */
const OFFSETS = [0, -10, 10, -20, 20];
/** Steering costs: grade in percent, deviation 0.5 per degree, water entry/continuation. */
const DEV_COST = 0.5;
const WATER_ENTER = 30;
const WATER_STAY = 15; // above the full 20 deg deviation cost, so roads leave water by the shortest way
/** Per metre of water still ahead on a wet step: crossings pick the shortest way over. */
const WATER_AHEAD = 0.25;
/** Distance from the river centreline within which water ahead counts as the river (m). */
const RIVER_NEAR = 250;
/** While committed to a crossing a radial may also turn up to 60 deg, to cross square-on. */
const CROSSING_OFFSETS = [0, -10, 10, -20, 20, -40, 40, -60, 60];
const MIN_RADIAL_GAP = 20; // degrees between nominal bearings
/** Ring radius changes tried each step (metres), preferred first. */
const RING_DR = [0, -7.5, 7.5, -15, 15];
const RING_PULL = 0.02; // cost per metre off the deformed target radius
const RING_EXT = 60; // degrees traced beyond each nominal end to look for a radial to snap to

type IsWater = (x: number, y: number) => boolean;

function segPolyDist(p: Vec2, poly: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, dist(p, { x: a.x + dx * t, y: a.y + dy * t }));
  }
  return best;
}

/** First point where the ray from c along d leaves the polygon (c inside). */
function rayExitPolygon(c: Vec2, d: Vec2, poly: Vec2[]): Vec2 {
  let bestT = Infinity;
  const far = { x: c.x + d.x * 1e6, y: c.y + d.y * 1e6 };
  for (let i = 0; i < poly.length; i++) {
    const r = segIntersect(c, far, poly[i], poly[(i + 1) % poly.length]);
    if (r && r.t < bestT) bestT = r.t;
  }
  return bestT === Infinity ? c : { x: c.x + d.x * 1e6 * bestT, y: c.y + d.y * 1e6 * bestT };
}

/** Point where the ray from c along d leaves [0,size]^2 (c inside). */
export function rayExitSquare(c: Vec2, d: Vec2, size: number): Vec2 {
  let t = Infinity;
  if (d.x > 0) t = Math.min(t, (size - c.x) / d.x);
  if (d.x < 0) t = Math.min(t, -c.x / d.x);
  if (d.y > 0) t = Math.min(t, (size - c.y) / d.y);
  if (d.y < 0) t = Math.min(t, -c.y / d.y);
  return { x: Math.max(0, Math.min(size, c.x + d.x * t)), y: Math.max(0, Math.min(size, c.y + d.y * t)) };
}

/**
 * Move a boundary point along the boundary to the nearest spot (within 3 km) whose
 * surroundings (250 m along the boundary and inland) are dry, so radials do not end in or
 * along the river mouth.
 */
export function dryBoundaryPoint(p: Vec2, size: number, isWater: IsWater): Vec2 {
  const onV = p.x <= 0 || p.x >= size; // on a vertical (west/east) side
  const inward = onV ? { x: p.x <= 0 ? 1 : -1, y: 0 } : { x: 0, y: p.y <= 0 ? 1 : -1 };
  const along = onV ? { x: 0, y: 1 } : { x: 1, y: 0 };
  const clear = (q: Vec2): boolean => {
    for (let a = -250; a <= 250; a += 25) {
      for (let b = 1; b <= 251; b += 25) {
        const x = q.x + along.x * a + inward.x * b, y = q.y + along.y * a + inward.y * b;
        if (x < 0 || y < 0 || x > size || y > size) continue;
        if (isWater(x, y)) return false;
      }
    }
    return true;
  };
  if (clear(p)) return p;
  for (let o = 25; o <= 3000; o += 25) {
    for (const sg of [1, -1]) {
      const q = { x: p.x + along.x * sg * o, y: p.y + along.y * sg * o };
      if (q.x < 0 || q.y < 0 || q.x > size || q.y > size) continue;
      if (clear(q)) return q;
    }
  }
  return p;
}

/** Metres of water ahead of p along unit direction d (probed every 10 m up to 600 m). */
function waterAhead(p: Vec2, d: Vec2, isWater: IsWater): number {
  let l = 0;
  while (l < 600 && isWater(p.x + d.x * (l + 5), p.y + d.y * (l + 5))) l += 10;
  return l;
}

/** Clip step p->q to the map square; returns the clipped point and whether it was clipped. */
function clipStep(p: Vec2, q: Vec2, size: number): { q: Vec2; out: boolean } {
  if (q.x >= 0 && q.y >= 0 && q.x <= size && q.y <= size) return { q, out: false };
  const d = { x: q.x - p.x, y: q.y - p.y };
  return { q: rayExitSquare(p, d, size), out: true };
}

/**
 * Steered march from start towards target (on the city boundary) in 50 m steps.
 * Headings are the target bearing + {0, +-10, +-20} deg, costed by grade (%) + 0.5 per degree.
 * Entering water is penalised unless the target lies across the river. Once the straight step
 * would enter water on the way across the river, or while already in water, the radial commits
 * to crossing: it may turn up to 60 deg and prefers the heading with the least water ahead, so
 * bridges go square-on instead of the road running along the bank or in the river.
 * Other users (railways) can weight the grade term and add a position cost via opts.
 */
export interface TraceOpts {
  /** Multiplier on the grade (%) cost; default 1. */
  gradeW?: number;
  /** Extra cost of stepping to q (same units as the grade cost), e.g. attraction to a valley. */
  extra?: (q: Vec2) => number;
}

export function traceRadial(t: Terrain, water: Water, start: Vec2, target: Vec2, opts: TraceOpts = {}): Vec2[] {
  const gradeW = opts.gradeW ?? 1, extra = opts.extra;
  const size = t.size;
  const isWater = water.isWater;
  /** The land region (bank) q is on: a radial crosses the river only to reach a target in another region. */
  const side = (q: Vec2): number => water.region(q);
  const targetBank = side(target);
  const nearRiver = (q: Vec2): boolean => water.riverDist(q) < RIVER_NEAR;
  /** Metres along d from p to the first dry point on the target's bank (probed every 10 m, max 600). */
  const toFarBank = (q: Vec2, d: Vec2): number => {
    let l = 0;
    for (; l < 600; l += 10) {
      const x = q.x + d.x * (l + 5), y = q.y + d.y * (l + 5);
      if (!isWater(x, y) && side({ x, y }) === targetBank) break;
    }
    return l;
  };
  const pts: Vec2[] = [start];
  let p = start, wetPrev = false, crossing = false;
  for (let it = 0; it < 2000; it++) {
    if (dist(p, target) <= STEP) { pts.push(target); break; }
    const tb = datan2(target.y - p.y, target.x - p.x);
    const hp = heightAt(t, p.x, p.y);
    const needCross = side(p) !== targetBank;
    const sm = { x: p.x + (STEP / 2) * dcos(tb), y: p.y + (STEP / 2) * dsin(tb) };
    if (!crossing && needCross && isWater(sm.x, sm.y) && nearRiver(sm)) crossing = true;
    const offsets: number[] = wetPrev || crossing ? CROSSING_OFFSETS : OFFSETS;
    let best: { cost: number; q: Vec2; wet: boolean; out: boolean } | null = null;
    for (let strict = 1; strict >= 0 && !best; strict--) {
      for (const off of offsets) {
        const h = tb + off * DEG;
        const d = { x: dcos(h), y: dsin(h) };
        const c = clipStep(p, { x: p.x + STEP * d.x, y: p.y + STEP * d.y }, size);
        const l = dist(p, c.q);
        if (l < 1) continue;
        const wet = isWater((p.x + c.q.x) / 2, (p.y + c.q.y) / 2);
        // once committed to a river crossing, never step back onto the near bank
        if (strict && crossing && !wet && side(c.q) !== targetBank) continue;
        const grade = (100 * Math.abs(heightAt(t, c.q.x, c.q.y) - hp)) / l;
        const ahead: number = crossing ? toFarBank(p, d) : waterAhead(p, d, isWater);
        const wcost: number = wet ? (wetPrev || crossing ? WATER_STAY : WATER_ENTER) + WATER_AHEAD * ahead : 0;
        const cost: number = gradeW * grade + DEV_COST * Math.abs(off) + wcost + (extra ? extra(c.q) : 0);
        if (!best || cost < best.cost) best = { cost, q: c.q, wet, out: c.out };
      }
    }
    if (!best) break;
    pts.push(best.q);
    p = best.q;
    wetPrev = best.wet;
    if (crossing && !best.wet) crossing = false;
    if (best.out) break;
  }
  return pts;
}

/** Nominal radial bearings (degrees), evenly spread with +-10 deg jitter, at least 20 deg apart. */
function radialBearings(n: number, rng: ReturnType<typeof makeRng>): number[] {
  const base = rng.range(0, 360);
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    let b = base + (i * 360) / n + rng.range(-10, 10);
    if (i > 0) b = Math.max(b, out[i - 1] + MIN_RADIAL_GAP);
    if (i === n - 1) b = Math.min(b, out[0] + 360 - MIN_RADIAL_GAP);
    out.push(b);
  }
  return out;
}

interface RingTrace { pts: Vec2[]; i0: number; i1: number }

/** Deformed circular arc around centre; i0/i1 index the nominal ends within pts. */
function traceRing(
  t: Terrain, isWater: IsWater, centre: Vec2, R: number, a0: number, span: number,
  fbm: (x: number, y: number, o: number) => number,
): RingTrace {
  const size = t.size;
  const ext = Math.min(RING_EXT, (360 - span) / 2 - 1);
  const dA = (STEP / R) / DEG; // degrees per step
  const nPre = Math.max(0, Math.floor(ext / dA));
  const nMain = Math.max(1, Math.ceil(span / dA));
  const total = nPre * 2 + nMain;
  const target = (a: number): number => R * (1 + 0.08 * fbm(dcos(a * DEG) * 1.3 + 0.37, dsin(a * DEG) * 1.3 + 0.71, 2));
  const point = (a: number, r: number): Vec2 => ({ x: centre.x + r * dcos(a * DEG), y: centre.y + r * dsin(a * DEG) });
  const aStart = a0 - nPre * dA;
  let r = target(aStart);
  let p = point(aStart, r);
  const pts: Vec2[] = [p];
  let wetPrev = isWater(p.x, p.y);
  for (let i = 1; i <= total; i++) {
    const a = aStart + i * dA;
    const rt = target(a);
    const hp = heightAt(t, p.x, p.y);
    let best: { cost: number; r: number; q: Vec2; wet: boolean } | null = null;
    for (const dr of RING_DR) {
      const rr = r + dr;
      const q = point(a, rr);
      const l = dist(p, q);
      const grade = (100 * Math.abs(heightAt(t, q.x, q.y) - hp)) / l;
      const wet = isWater((p.x + q.x) / 2, (p.y + q.y) / 2);
      const cost = grade + RING_PULL * Math.abs(rr - rt) + (wet ? (wetPrev ? WATER_STAY : WATER_ENTER) : 0);
      if (!best || cost < best.cost) best = { cost, r: rr, q, wet };
    }
    r = best!.r;
    p = best!.q;
    wetPrev = best!.wet;
    pts.push(p);
  }
  // keep the longest run of points inside the map (only matters for small cities)
  const m = 20;
  const inside = (q: Vec2): boolean => q.x >= m && q.y >= m && q.x <= size - m && q.y <= size - m;
  let bs = 0, be = -1, s = -1;
  for (let i = 0; i <= pts.length; i++) {
    if (i < pts.length && inside(pts[i])) { if (s < 0) s = i; continue; }
    if (s >= 0 && i - 1 - s > be - bs) { bs = s; be = i - 1; }
    s = -1;
  }
  if (be < bs) return { pts: [], i0: 0, i1: 0 };
  let i0 = Math.min(be, Math.max(bs, nPre)) - bs;
  let i1 = Math.min(be, Math.max(bs, nPre + nMain)) - bs;
  const out = pts.slice(bs, be + 1);
  // a run cut where the ring leaves the map goes on to the map edge, so the ring does not end just short of it
  const toEdge = (from: Vec2, next: Vec2): Vec2 => rayExitSquare(from, { x: next.x - from.x, y: next.y - from.y }, size);
  if (be < pts.length - 1) {
    if (i1 === out.length - 1) i1++;
    out.push(toEdge(pts[be], pts[be + 1]));
  }
  if (bs > 0) {
    out.unshift(toEdge(pts[bs], pts[bs - 1]));
    i1++;
    if (i0 > 0) i0++;
  }
  return { pts: out, i0, i1 };
}

/** Trim/extend a traced ring to the radial crossings just outside its nominal ends. */
function snapRingToRadials(ring: RingTrace, radials: Vec2[][]): Vec2[] {
  const { pts, i0, i1 } = ring;
  const hits: { pos: number; pt: Vec2 }[] = []; // pos = segment index + t
  for (let i = 1; i < pts.length; i++) {
    for (const rad of radials) {
      for (let j = 1; j < rad.length; j++) {
        const r = segIntersect(pts[i - 1], pts[i], rad[j - 1], rad[j]);
        if (r) hits.push({ pos: i - 1 + r.t, pt: r.pt });
      }
    }
  }
  hits.sort((a, b) => a.pos - b.pos || a.pt.x - b.pt.x || a.pt.y - b.pt.y);
  let start: { pos: number; pt: Vec2 } = { pos: i0, pt: pts[i0] };
  let end: { pos: number; pt: Vec2 } = { pos: i1, pt: pts[i1] };
  for (const h of hits) if (h.pos <= i0) start = h;
  for (let k = hits.length - 1; k >= 0; k--) if (hits[k].pos >= i1) end = hits[k];
  const out: Vec2[] = [start.pt];
  for (let i = Math.floor(start.pos) + 1; i <= Math.ceil(end.pos) - 1; i++) out.push(pts[i]);
  out.push(end.pt);
  return out;
}

/**
 * Barrier test for markCrossings: true if any point of segment a-b (sampled every 2 m,
 * ends included) satisfies inside, so narrow streams and clipped mask cells are not missed.
 * Used with isWater for rivers and with the rail corridor for railways.
 */
export function waterBarrier(inside: IsWater): (a: Vec2, b: Vec2) => boolean {
  return (a, b) => {
    const n = Math.max(1, Math.ceil(dist(a, b) / 2));
    for (let i = 0; i <= n; i++) {
      if (inside(a.x + ((b.x - a.x) * i) / n, a.y + ((b.y - a.y) * i) / n)) return true;
    }
    return false;
  };
}

/**
 * Radial main roads from the edge of the centre grid out to the city boundary, 1-2 partial ring
 * roads snapped to the radials, then bridges wherever any road crosses water.
 * gridPolygon (from placeCentre) locates radial starts; edge ids per route include split pieces.
 */
export function buildMainRoads(
  seed: number, t: Terrain, water: Water, centre: Vec2, g: RoadGraph, gridPolygon: Vec2[],
): { radials: number[][]; rings: number[][] } {
  const size = t.size;
  const k = Math.min(1, size / 15000);
  const rng = makeRng(deriveSeed(seed, 'mainroads'));
  const { fbm } = makeNoise(deriveSeed(seed, 'mainroads.rings'));
  const isWater = water.isWater;

  // Radial starts: centre-component grid nodes on the grid outline.
  const cNode = g.nearestNode(centre, size);
  const comp = cNode >= 0 ? g.componentOf(cNode) : new Set<number>();
  const compIds = [...comp].sort((a, b) => a - b);
  let edgeNodes = compIds.filter((id) => segPolyDist(g.nodes[id], gridPolygon) <= 60);
  if (!edgeNodes.length) edgeNodes = compIds;

  const n = rng.int(8, 12);
  const bearings = radialBearings(n, rng);
  const radialPts: Vec2[][] = [];
  const radialIds: number[][] = [];
  for (const b of bearings) {
    const d = { x: dcos(b * DEG), y: dsin(b * DEG) };
    const hit = rayExitPolygon(centre, d, gridPolygon);
    let start: Vec2 = hit;
    let bd = Infinity;
    for (const id of edgeNodes) {
      const dd = dist(g.nodes[id], hit);
      if (dd < bd) { bd = dd; start = g.nodes[id]; }
    }
    const target = dryBoundaryPoint(rayExitSquare(centre, d, size), size, isWater);
    const pts = simplify(traceRadial(t, water, { x: start.x, y: start.y }, target), 1);
    radialPts.push(pts);
    radialIds.push(g.addPolyline(pts, 'main', MAIN_WIDTH, { snap: 12 }));
  }

  // Rings at 2.5 km and 5.5 km.
  const radii = rng.int(1, 2) === 2 ? [2500, 5500] : [rng.chance(0.5) ? 2500 : 5500];
  const ringIds: number[][] = [];
  for (const R of radii) {
    const span = rng.range(150, 270);
    const a0 = rng.range(0, 360);
    const tr = traceRing(t, isWater, centre, R * k, a0, span, fbm);
    if (tr.pts.length < 2) continue;
    const pts = simplify(snapRingToRadials(tr, radialPts), 1);
    const ids = g.addPolyline(pts, 'main', MAIN_WIDTH, { snap: 12 });
    if (ids.length) ringIds.push(ids);
  }

  g.markCrossings(waterBarrier(isWater));

  return { radials: radialIds.map((ids) => g.lineage(ids)), rings: ringIds.map((ids) => g.lineage(ids)) };
}
