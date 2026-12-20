import { bbox, dist, pointAtChainage } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { datan2, dcos, dsin } from '../core/dmath';
import { SpatialGrid } from '../core/spatial';
import { heightAt } from '../gen/terrain';
import type { City, GEdge, Plot } from '../model/types';
import type { PlaceLabel, Step, Viewpoint } from './types';

export const EYE_HEIGHT = 1.7;
export const STEP_LENGTH = 10;
export const SNAP_DIST = 150;
const LABEL_RADIUS = 30;
const FACING_SNAP = 60;
const CELL = 100;
const TWO_PI = 2 * Math.PI;

interface EdgeInfo { e: GEdge; cum: number[]; len: number }
interface Seg { info: EdgeInfo; i: number }
interface Ctx {
  grid: SpatialGrid<Seg>;
  edges: Map<number, EdgeInfo>;
  /** node id -> ids of edges with an end there, ascending (a loop appears once). */
  atNode: Map<number, number[]>;
  streetName: Map<string, string>;
  plotGrid: SpatialGrid<Plot> | null;
}
const cache = new WeakMap<City, Ctx>();

function ctxOf(city: City): Ctx {
  let c = cache.get(city);
  if (c) return c;
  const grid = new SpatialGrid<Seg>(city.size, CELL);
  const edges = new Map<number, EdgeInfo>();
  const atNode = new Map<number, number[]>();
  const edgeList = [...city.roads.edges].sort((p, q) => p.id - q.id);
  for (const e of edgeList) {
    const cum = [0];
    for (let i = 1; i < e.pts.length; i++) cum.push(cum[i - 1] + dist(e.pts[i - 1], e.pts[i]));
    const info: EdgeInfo = { e, cum, len: cum[cum.length - 1] };
    edges.set(e.id, info);
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      grid.insert({ info, i }, { minX: Math.min(a.x, b.x), minY: Math.min(a.y, b.y), maxX: Math.max(a.x, b.x), maxY: Math.max(a.y, b.y) });
    }
    for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) {
      const l = atNode.get(n);
      if (l) l.push(e.id); else atNode.set(n, [e.id]);
    }
  }
  const streetName = new Map<string, string>();
  for (const s of city.streets) streetName.set(s.id, s.name);
  c = { grid, edges, atNode, streetName, plotGrid: null };
  cache.set(city, c);
  return c;
}

function deckZ(city: City, e: GEdge, pos: Vec2): number {
  if (e.bridge) {
    const a = e.pts[0], b = e.pts[e.pts.length - 1];
    return Math.max(heightAt(city.terrain, a.x, a.y), heightAt(city.terrain, b.x, b.y)) + EYE_HEIGHT;
  }
  return heightAt(city.terrain, pos.x, pos.y) + EYE_HEIGHT;
}

/** Viewpoint on `info` at chainage s, facing along (dir 1) or against (dir -1) the edge. */
function make(city: City, info: EdgeInfo, s: number, dir: 1 | -1): Viewpoint {
  const ss = s < 0 ? 0 : s > info.len ? info.len : s;
  const { pt, dir: d } = pointAtChainage(info.e.pts, ss);
  return { pos: pt, z: deckZ(city, info.e, pt), edgeId: info.e.id, s: ss, heading: datan2(d.y * dir, d.x * dir) };
}

interface Hit { info: EdgeInfo; s: number; d2: number }
function nearest(ctx: Ctx, p: Vec2, maxDist: number, accept?: (e: GEdge) => boolean): Hit | null {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  let best: Hit | null = null;
  for (const { info, i } of ctx.grid.query({ minX: p.x - maxDist, minY: p.y - maxDist, maxX: p.x + maxDist, maxY: p.y + maxDist })) {
    if (accept && !accept(info.e)) continue;
    const a = info.e.pts[i - 1], b = info.e.pts[i];
    const dx = b.x - a.x, dy = b.y - a.y;
    const l2 = dx * dx + dy * dy;
    let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const ex = p.x - (a.x + dx * t), ey = p.y - (a.y + dy * t);
    const d2 = ex * ex + ey * ey;
    // strict <: the first segment in insertion order (edge id, then index) wins ties
    if (d2 < (best ? best.d2 : maxDist * maxDist + 1e-9)) best = { info, s: info.cum[i - 1] + Math.sqrt(l2) * t, d2 };
  }
  return best;
}

/** Eye on the nearest road point within maxDist (default 150 m) of p, facing along the edge (a to b); null if none. */
export function viewpointAt(city: City, p: Vec2, maxDist: number = SNAP_DIST): Viewpoint | null {
  const ctx = ctxOf(city);
  const h = nearest(ctx, p, maxDist);
  return h ? make(city, h.info, h.s, 1) : null;
}

function frontMid(pl: Plot): Vec2 {
  const a = pl.footprint[0], b = pl.footprint[1];
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

/** Eye on the street in front of the plot (nearest point to the middle of its front edge), facing the building; null if no road is near. */
export function viewpointFacing(city: City, plot: Plot): Viewpoint | null {
  const ctx = ctxOf(city);
  const m = frontMid(plot);
  const h = nearest(ctx, m, FACING_SNAP, (e) => e.streetId === plot.streetId) ?? nearest(ctx, m, FACING_SNAP);
  if (!h) return null;
  const vp = make(city, h.info, h.s, 1);
  let cx = 0, cy = 0;
  for (const q of plot.footprint) { cx += q.x; cy += q.y; }
  cx /= plot.footprint.length; cy /= plot.footprint.length;
  vp.heading = datan2(cy - vp.pos.y, cx - vp.pos.x);
  return vp;
}

/** Destinations reached by walking `d` metres from chainage s of `info` in direction dir; branches at a junction onto every other edge. */
function walk(city: City, ctx: Ctx, info: EdgeInfo, s: number, dir: 1 | -1, d: number): Viewpoint[] {
  const target = s + dir * d;
  if (target >= 0 && target <= info.len) return [make(city, info, target, dir)];
  const node = dir > 0 ? info.e.b : info.e.a;
  const rem = d - (dir > 0 ? info.len - s : s);
  const out: Viewpoint[] = [];
  for (const id of ctx.atNode.get(node) ?? []) {
    if (id === info.e.id) continue;
    const f = ctx.edges.get(id)!;
    if (f.e.a === node) out.push(make(city, f, Math.min(rem, f.len), 1));
    else out.push(make(city, f, Math.max(f.len - rem, 0), -1));
  }
  return out;
}

const turn = (h: number): number => (h < 0 ? h + TWO_PI : h);

/** The steps (about 10 m) available from a viewpoint, ordered by heading then edge then chainage. Never leaves the road graph. */
export function stepsFrom(city: City, vp: Viewpoint): Step[] {
  const ctx = ctxOf(city);
  const info = ctx.edges.get(vp.edgeId);
  if (!info) return [];
  const steps: Step[] = [];
  for (const dir of [1, -1] as const) {
    const along = vp.s + dir * STEP_LENGTH;
    const sameEdge = along >= 0 && along <= info.len;
    for (const to of walk(city, ctx, info, vp.s, dir, STEP_LENGTH)) {
      let heading: number;
      if (sameEdge) {
        const t = pointAtChainage(info.e.pts, vp.s).dir;
        heading = datan2(t.y * dir, t.x * dir);
      } else if (dist(vp.pos, to.pos) > 1e-6) heading = datan2(to.pos.y - vp.pos.y, to.pos.x - vp.pos.x);
      else heading = to.heading;
      const sid = ctx.edges.get(to.edgeId)!.e.streetId;
      steps.push({ to, heading, streetName: sid !== undefined ? ctx.streetName.get(sid) ?? null : null });
    }
  }
  steps.sort((p, q) => turn(p.heading) - turn(q.heading) || p.to.edgeId - q.to.edgeId || p.to.s - q.to.s);
  return steps;
}

/** The street name and the house numbers on each side (plots of that street within 30 m). */
export function placeLabel(city: City, vp: Viewpoint): PlaceLabel {
  const ctx = ctxOf(city);
  const info = ctx.edges.get(vp.edgeId);
  const sid = info?.e.streetId;
  if (!info || sid === undefined) return { street: null, left: null, right: null };
  const street = ctx.streetName.get(sid) ?? null;
  if (!ctx.plotGrid) {
    const g = new SpatialGrid<Plot>(city.size, CELL);
    for (const pl of city.plots) g.insert(pl, bbox(pl.footprint));
    ctx.plotGrid = g;
  }
  // left of travel in y-south coordinates is (dy, -dx) of the heading, as in geom.projectToPolyline
  const dx = dcos(vp.heading), dy = dsin(vp.heading);
  const r = LABEL_RADIUS;
  const lo = { left: Infinity, right: Infinity }, hi = { left: -Infinity, right: -Infinity };
  for (const pl of ctx.plotGrid.query({ minX: vp.pos.x - r, minY: vp.pos.y - r, maxX: vp.pos.x + r, maxY: vp.pos.y + r })) {
    if (pl.streetId !== sid || pl.address.number === undefined) continue;
    const m = frontMid(pl);
    if (dist(m, vp.pos) > r) continue;
    const side = (m.x - vp.pos.x) * dy - (m.y - vp.pos.y) * dx >= 0 ? 'left' : 'right';
    const a = pl.address.number, b = pl.address.numberTo ?? a;
    lo[side] = Math.min(lo[side], a, b);
    hi[side] = Math.max(hi[side], a, b);
  }
  const range = (k: 'left' | 'right'): string | null => (lo[k] === Infinity ? null : lo[k] === hi[k] ? `${lo[k]}` : `${lo[k]}–${hi[k]}`);
  return { street, left: range('left'), right: range('right') };
}
