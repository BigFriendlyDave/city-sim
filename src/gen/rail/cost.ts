import { dist, norm } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import { heightAt } from '../terrain';
import type { Mask } from '../geomutil';
import { routeCurved } from '../router';
import type { Water } from '../water';
import type { RiverFrame } from '../riverframe';
import type { Terrain } from '../../model/types';

/** A `square` route's steps over the river cross it at least this steeply (sine; 62 deg: the bridge chord, 60 deg, with slack). */
const SQUARE_SIN = 0.883;
/** Cost per metre of track is 1 + GRADE_W x gradient (rise over run). */
const GRADE_W = 30;
/** Extra cost per metre over water: long, oblique crossings cost more than short square ones. */
const WET_W = 5;
/** Extra cost of a routing segment that is part wet, part dry: each bank once, so one crossing beats running along a bank. */
const BANK_W = 150;
/** Extra cost per metre within ROAD_NEAR of a main road or motorway (existing land use). */
const ROAD_W = 1.5;
export const ROAD_NEAR = 25;
/** Track keeps this far outside the grid outline (m), except within `gridFree` of a route's start. */
export const GRID_CLEAR = 50;
/** No water within this distance of a route's (dry) ends (m): termini and junctions stand dry. */
export const START_DRY = 30;
/** Trunk 1 is pulled into the valley: cost per metre grows by (river distance - VALLEY_BAND x k) / VALLEY_SCALE. */
const VALLEY_BAND = 400;
const VALLEY_SCALE = 300;
/** Weighted A*: the straight-line heuristic is scaled by this (faster, slightly sub-optimal). */
const HEURISTIC_W = 1.6;
/** Routing cost samples a segment every SAMPLE metres (masks are geomutil Mask rasters, MASK_CELL there). */
const SAMPLE = 15;
/** Bisection steps locating a portal on a routing segment. */
const PORTAL_BISECT = 10;

/** The centre grid's rectangle: its frame, clearance tests and distances round it. */
export class GridFrame {
  readonly c: Vec2;
  /** Unit axes (u along the first side, v along the second) and half sizes. */
  readonly u: Vec2;
  readonly v: Vec2;
  readonly hu: number;
  readonly hv: number;
  constructor(gridPolygon: Vec2[]) {
    this.c = { x: (gridPolygon[0].x + gridPolygon[2].x) / 2, y: (gridPolygon[0].y + gridPolygon[2].y) / 2 };
    this.u = norm({ x: gridPolygon[1].x - gridPolygon[0].x, y: gridPolygon[1].y - gridPolygon[0].y });
    this.v = norm({ x: gridPolygon[3].x - gridPolygon[0].x, y: gridPolygon[3].y - gridPolygon[0].y });
    this.hu = dist(gridPolygon[0], gridPolygon[1]) / 2;
    this.hv = dist(gridPolygon[0], gridPolygon[3]) / 2;
  }

  /** Grid-local coordinates (along u, along v) of p. */
  local(p: Vec2): Vec2 {
    const dx = p.x - this.c.x, dy = p.y - this.c.y;
    return { x: dx * this.u.x + dy * this.u.y, y: dx * this.v.x + dy * this.v.y };
  }

  /** Within `clear` metres of the grid's rectangle (or inside it). */
  near(x: number, y: number, clear = GRID_CLEAR): boolean {
    const dx = x - this.c.x, dy = y - this.c.y;
    return Math.abs(dx * this.u.x + dy * this.u.y) <= this.hu + clear && Math.abs(dx * this.v.x + dy * this.v.y) <= this.hv + clear;
  }

  /** True when the segment a-b (grid-local) passes through the inside of the grid rectangle. */
  private through(a: Vec2, b: Vec2): boolean {
    const { hu, hv } = this;
    let t0 = 0, t1 = 1;
    const dx = b.x - a.x, dy = b.y - a.y;
    for (const [q, r] of [[-dx, a.x + hu], [dx, hu - a.x], [-dy, a.y + hv], [dy, hv - a.y]]) {
      if (q === 0) { if (r < 0) return false; continue; }
      const t = r / q;
      if (q < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
      if (t0 > t1) return false;
    }
    const m = (t0 + t1) / 2, mx = a.x + dx * m, my = a.y + dy * m;
    return t1 - t0 > 1e-9 && Math.abs(mx) < hu - 1e-6 && Math.abs(my) < hv - 1e-6;
  }

  /** Shortest distance to goal going round the grid rectangle (a lower bound for routes that may not cross it). */
  around(goal: Vec2): (p: Vec2) => number {
    const g = this.local(goal);
    const { hu, hv } = this;
    const cs = [{ x: -hu, y: -hv }, { x: hu, y: -hv }, { x: hu, y: hv }, { x: -hu, y: hv }];
    const dc = cs.map((c) => (this.through(c, g) ? Infinity : dist(c, g)));
    for (let it = 0; it < 4; it++) {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) if (!this.through(cs[i], cs[j])) dc[i] = Math.min(dc[i], dist(cs[i], cs[j]) + dc[j]);
    }
    return (p: Vec2): number => {
      const q = this.local(p);
      if (!this.through(q, g)) return dist(q, g);
      let best = Infinity;
      for (let i = 0; i < 4; i++) if (!this.through(q, cs[i])) best = Math.min(best, dist(q, cs[i]) + dc[i]);
      return best;
    };
  }
}

export interface RouteOpts {
  radius: number;
  startHeading?: number;
  endHeading?: number;
  /** Pull the route into the river valley (trunk 1). */
  valley?: boolean;
  /** The grid clearance is waived within this distance of the start (m). */
  gridFree: number;
  /** Earlier track is not avoided within this distance of the start (m). */
  railFree: number;
  /** The goal stands dry too (a junction), not only the start. */
  dryGoal?: boolean;
  /** Estimate the distance to go round the grid (a route whose ends lie on different sides of it). */
  aroundGrid?: boolean;
  maxExpand?: number;
  /** Over the river, every step crosses it square-on (>= SQUARE_SIN to the river frame): the connector. */
  square?: boolean;
  /**
   * A route that starts underground: inside `inside` it is in tunnel (any ground, cost by length alone); it
   * comes up once, at a point `portalOk` accepts, and never goes back down.
   */
  tunnel?: { inside(p: Vec2): boolean; portalOk(p: Vec2): boolean };
}

/** What a route is costed against: terrain, water, grid and the road and earlier-rail masks. */
export interface CostCtx {
  size: number;
  k: number;
  t: Terrain;
  water: Water;
  grid: GridFrame;
  roadMask: Mask;
  railMask: Mask;
}

/** A main river's frame and how far from its centreline wet means that river (not a canal or dock beside it). */
export interface RiverReach {
  frame: RiverFrame;
  /** Half the river's width at chainage s, plus START_DRY (interpolated between centreline vertices). */
  reachAt(s: number): number;
  /** The largest reachAt anywhere. */
  maxReach: number;
}

/** 'river' first, then 'river-b' (Pittsburgh-like; its frame stops at the main river's water). */
export function riverReaches(water: Water): RiverReach[] {
  const out: RiverReach[] = [];
  for (const [id, frame] of [['river', water.frame], ['river-b', water.frameB]] as const) {
    const body = water.bodies.find((b) => b.id === id);
    if (!body || !frame) continue;
    const cl = body.centreline, cum = [0];
    for (let i = 1; i < cl.length; i++) cum.push(cum[i - 1] + dist(cl[i - 1], cl[i]));
    const reachAt = (s: number): number => {
      let lo = 0, hi = cum.length - 1;
      if (s <= 0) return body.width[0] / 2 + START_DRY;
      if (s >= cum[hi]) return body.width[hi] / 2 + START_DRY;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (cum[mid] <= s) lo = mid; else hi = mid;
      }
      const t = cum[hi] > cum[lo] ? (s - cum[lo]) / (cum[hi] - cum[lo]) : 0;
      return (body.width[lo] + (body.width[hi] - body.width[lo]) * t) / 2 + START_DRY;
    };
    out.push({ frame, reachAt, maxReach: Math.max(...body.width) / 2 + START_DRY });
  }
  return out;
}

/**
 * A curved route from start to goal (hybrid A*): grade, metres over water, river banks, main roads and the
 * valley costed; the grid surround and earlier track forbidden. The heuristic adds the least cost of a river
 * crossing when the goal is across the river.
 */
export function routeRail(ctx: CostCtx, start: Vec2, goal: Vec2, o: RouteOpts): Vec2[] | null {
  const { size, k, t, water, grid, roadMask, railMask } = ctx;
  const isWater = water.isWater;
  const band = VALLEY_BAND * k;
  const g2 = o.gridFree * o.gridFree, r2 = o.railFree * o.railFree;
  const d2 = START_DRY * START_DRY;
  const river = water.bodies.find((b) => b.kind === 'river')!;
  const frames = riverReaches(water);
  const surface = (a: Vec2, b: Vec2): number => {
    const l = dist(a, b);
    if (l === 0) return 0;
    const n = Math.max(1, Math.ceil(l / SAMPLE));
    let wet = 0, near = 0;
    for (let i = 0; i <= n; i++) {
      const x = a.x + ((b.x - a.x) * i) / n, y = a.y + ((b.y - a.y) * i) / n;
      if (x < 0 || y < 0 || x > size || y > size) return Infinity;
      const ds = (x - start.x) * (x - start.x) + (y - start.y) * (y - start.y);
      const dg = (x - goal.x) * (x - goal.x) + (y - goal.y) * (y - goal.y);
      if (isWater(x, y)) {
        if (ds < d2 || (o.dryGoal && dg < d2)) return Infinity;
        wet++;
      }
      if (ds >= g2 && grid.near(x, y)) return Infinity;
      if (ds >= r2 && railMask.at(x, y)) return Infinity;
      if (roadMask.at(x, y)) near++;
    }
    if (o.square) {
      // a step over a main river, even a bank sliver that falls between samples, is judged against the nearer
      // main river within its reach
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      let best: (typeof frames)[number] | null = null, bestS = 0, bestD = Infinity;
      for (const f of frames) {
        // the ends only when the midpoint is within reach of them (most steps are far from both rivers)
        const pm = f.frame.project(m);
        if (Math.abs(pm.d) > f.maxReach + l / 2) continue;
        for (const pr of [f.frame.project(a), pm, f.frame.project(b)]) {
          const d = Math.abs(pr.d);
          if (d <= f.reachAt(pr.s) && d < bestD) { best = f; bestS = pr.s; bestD = d; }
        }
      }
      if (best && (wet > 0 || water.segmentWet(a, b))) {
        const tg = best.frame.tangentAt(bestS);
        if (Math.abs(tg.x * (b.y - a.y) - tg.y * (b.x - a.x)) / l < SQUARE_SIN) return Infinity;
      }
    }
    const grade = Math.abs(heightAt(t, b.x, b.y) - heightAt(t, a.x, a.y)) / l;
    let c = l * (1 + GRADE_W * grade) + (l * (WET_W * wet + ROAD_W * near)) / (n + 1) + (wet > 0 && wet <= n ? BANK_W : 0);
    if (o.valley) {
      const rd = water.riverDist({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
      if (rd > band) c += (l * (rd - band)) / VALLEY_SCALE;
    }
    return c;
  };
  const tn = o.tunnel;
  const cost = !tn ? surface : (a: Vec2, b: Vec2): number => {
    const ia = tn.inside(a), ib = tn.inside(b);
    if (ia && ib) return dist(a, b);
    if (!ia && !ib) return surface(a, b);
    if (!ia) return Infinity;
    // the portal: where a-b leaves the tunnel zone
    let lo = 0, hi = 1;
    for (let i = 0; i < PORTAL_BISECT; i++) {
      const m = (lo + hi) / 2;
      if (tn.inside({ x: a.x + (b.x - a.x) * m, y: a.y + (b.y - a.y) * m })) lo = m; else hi = m;
    }
    const q = { x: a.x + (b.x - a.x) * hi, y: a.y + (b.y - a.y) * hi };
    if (!tn.portalOk(q)) return Infinity;
    return dist(a, q) + surface(q, b);
  };
  const crossMin = WET_W * Math.min(...river.width) + 2 * BANK_W;
  const goalSide = water.side(goal);
  const around = o.aroundGrid ? grid.around(goal) : null;
  return routeCurved(start, goal, {
    minRadius: o.radius, startHeading: o.startHeading, endHeading: o.endHeading, maxExpand: o.maxExpand, cost,
    heuristic: (p) => HEURISTIC_W * (around ? around(p) : dist(p, goal)) + (water.side(p) !== goalSide ? crossMin : 0),
  });
}
