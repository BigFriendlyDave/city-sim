import { bbox, dist } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import { heightAt } from '../gen/terrain';
import type { City, GEdge, Plot, RailEdge, RailNode, RoadClass, TransitMode, WaterBody } from '../model/types';
import { lookOf } from './looks';
import type { Scene, SceneBuilding, SceneLine, SceneMarker, SceneRoad, SceneWater } from './types';

export const SCENE_RADIUS = 250;
const GROUND_STEP = 10;
const CELL = 100;
/** Pavement width per side by road class (m). */
const PAVEMENT: Record<RoadClass, number> = { motorway: 0, main: 2.5, local: 2, lane: 1.2, footpath: 0 };

interface Ctx {
  plots: SpatialGrid<Plot>;
  roads: SpatialGrid<GEdge>;
  rail: SpatialGrid<RailEdge>;
  water: { body: WaterBody; box: BBox }[];
  streetName: Map<string, string>;
  roadNodes: Map<number, Vec2>;
  railNodeById: Map<number, RailNode>;
  /** rail/underground station entrance by rail node id */
  entrance: Map<number, Vec2>;
}
const cache = new WeakMap<City, Ctx>();
const boxOf = (pts: Vec2[]): BBox => bbox(pts);

function ctxOf(city: City): Ctx {
  let c = cache.get(city);
  if (c) return c;
  const plots = new SpatialGrid<Plot>(city.size, CELL);
  for (const p of city.plots) if (p.type !== 'gap_site' && p.type !== 'car_park') plots.insert(p, boxOf(p.footprint));
  const roads = new SpatialGrid<GEdge>(city.size, CELL);
  for (const e of city.roads.edges) roads.insert(e, boxOf(e.pts));
  const rail = new SpatialGrid<RailEdge>(city.size, CELL);
  for (const e of city.rail.edges) rail.insert(e, boxOf(e.pts));
  const streetName = new Map<string, string>();
  for (const s of city.streets) streetName.set(s.id, s.name);
  const roadNodes = new Map<number, Vec2>();
  for (const n of city.roads.nodes) roadNodes.set(n.id, { x: n.x, y: n.y });
  const railNodeById = new Map<number, RailNode>();
  for (const n of city.rail.nodes) railNodeById.set(n.id, n);
  const entrance = new Map<number, Vec2>();
  for (const t of city.transfers) {
    if (t.kind !== 'station_entrance' || t.railNode === undefined || entrance.has(t.railNode)) continue;
    const r = roadNodes.get(t.roadNode);
    if (r) entrance.set(t.railNode, r);
  }
  c = { plots, roads, rail, water: city.water.map((body) => ({ body, box: boxOf(body.polygon) })), streetName, roadNodes, railNodeById, entrance };
  cache.set(city, c);
  return c;
}

const ground = (city: City, p: Vec2): number => heightAt(city.terrain, p.x, p.y);
/** Deck height of a bridge: the higher of the two end heights. */
function deck(city: City, pts: Vec2[]): number {
  return Math.max(ground(city, pts[0]), ground(city, pts[pts.length - 1]));
}
const overlaps = (a: BBox, b: BBox): boolean => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
const centroid = (f: Vec2[]): Vec2 => {
  let x = 0, y = 0;
  for (const q of f) { x += q.x; y += q.y; }
  return { x: x / f.length, y: y / f.length };
};

/**
 * Water surface level for a body, near the scene centre. Rivers carry a level per centreline vertex: take the nearest
 * vertex. Canals, docks and tributaries have none: take the terrain height at the nearest centreline vertex (they are
 * cut level into the ground there), so a bridge deck (higher of its ends) is never below it.
 */
function waterLevel(city: City, w: WaterBody, at: Vec2): number {
  let bi = 0, bd = Infinity;
  const line = w.centreline.length > 0 ? w.centreline : w.polygon;
  for (let i = 0; i < line.length; i++) {
    const d = dist(line[i], at);
    if (d < bd) { bd = d; bi = i; }
  }
  if (w.level && w.level[bi] !== undefined) return w.level[bi];
  return ground(city, line[bi]);
}

/** Sutherland-Hodgman: a polygon (convex or not) clipped to an axis-aligned box. */
function clipToBox(poly: Vec2[], b: BBox): Vec2[] {
  const edges: [(p: Vec2) => boolean, (p: Vec2, q: Vec2) => Vec2][] = [
    [(p) => p.x >= b.minX, (p, q) => { const t = (b.minX - p.x) / (q.x - p.x); return { x: b.minX, y: p.y + t * (q.y - p.y) }; }],
    [(p) => p.x <= b.maxX, (p, q) => { const t = (b.maxX - p.x) / (q.x - p.x); return { x: b.maxX, y: p.y + t * (q.y - p.y) }; }],
    [(p) => p.y >= b.minY, (p, q) => { const t = (b.minY - p.y) / (q.y - p.y); return { x: p.x + t * (q.x - p.x), y: b.minY }; }],
    [(p) => p.y <= b.maxY, (p, q) => { const t = (b.maxY - p.y) / (q.y - p.y); return { x: p.x + t * (q.x - p.x), y: b.maxY }; }],
  ];
  let out = poly;
  for (const [inside, cut] of edges) {
    const src = out;
    out = [];
    for (let i = 0; i < src.length; i++) {
      const p = src[i], q = src[(i + 1) % src.length];
      const pi = inside(p), qi = inside(q);
      if (pi) out.push(p);
      if (pi !== qi) out.push(cut(p, q));
    }
    if (!out.length) break;
  }
  return out;
}

function clipRuns(pts: Vec2[], at: Vec2, r: number): Vec2[][] {
  // keep runs of points within r of `at`, plus one neighbour either side so the line meets the edge of the scene
  const keep = pts.map((p) => dist(p, at) <= r);
  const runs: Vec2[][] = [];
  let cur: Vec2[] = [];
  for (let i = 0; i < pts.length; i++) {
    const nearby = keep[i] || (i > 0 && keep[i - 1]) || (i + 1 < pts.length && keep[i + 1]);
    if (nearby) cur.push(pts[i]);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  return runs.filter((run) => run.length >= 2);
}

/**
 * Everything within `radius` of the viewpoint as plain data. Pure: the same city and viewpoint always give the same
 * scene, and a building's look never depends on the viewpoint.
 */
export function buildScene(city: City, vp: { pos: Vec2 }, radius: number = SCENE_RADIUS): Scene {
  const ctx = ctxOf(city);
  const c = vp.pos;
  const box: BBox = { minX: c.x - radius, minY: c.y - radius, maxX: c.x + radius, maxY: c.y + radius };

  // ground
  const n = Math.round((2 * radius) / GROUND_STEP) + 1;
  const z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) z[j * n + i] = heightAt(city.terrain, box.minX + i * GROUND_STEP, box.minY + j * GROUND_STEP);

  // buildings
  const buildings: SceneBuilding[] = [];
  for (const pl of ctx.plots.query(box)) {
    if (dist(centroid(pl.footprint), c) > radius) continue;
    const look = lookOf(city, pl);
    if (!look) continue;
    let lo = Infinity, hi = -Infinity;
    for (const q of pl.footprint) {
      const h = ground(city, q);
      if (h < lo) lo = h;
      if (h > hi) hi = h;
    }
    buildings.push({ plotId: pl.id, footprint: pl.footprint, base: lo, plinth: hi - lo, ...look });
  }
  buildings.sort((a, b) => (a.plotId < b.plotId ? -1 : a.plotId > b.plotId ? 1 : 0));

  // roads and street signs
  const roads: SceneRoad[] = [];
  const markers: SceneMarker[] = [];
  const signed = new Set<string>();
  for (const e of [...ctx.roads.query(box)].sort((a, b) => a.id - b.id)) {
    const eb = boxOf(e.pts);
    if (!overlaps(eb, box)) continue;
    const name = e.streetId !== undefined ? ctx.streetName.get(e.streetId) ?? null : null;
    const dk = e.bridge ? deck(city, e.pts) : 0;
    const zs = e.pts.map((p) => (e.bridge ? dk : ground(city, p)));
    roads.push({ pts: e.pts, z: zs, width: e.width, pavement: PAVEMENT[e.cls], bridge: e.bridge, name });
    if (name === null) continue;
    for (const nid of e.a === e.b ? [e.a] : [e.a, e.b]) {
      const p = ctx.roadNodes.get(nid);
      const key = `${nid}|${name}`;
      if (!p || signed.has(key) || dist(p, c) > radius) continue;
      signed.add(key);
      markers.push({ kind: 'street_sign', at: { x: p.x, y: p.y }, z: ground(city, p), text: name });
    }
  }

  // rail: tunnels are underground and are not drawn
  const lines: SceneLine[] = [];
  for (const e of [...ctx.rail.query(box)].sort((a, b) => a.id - b.id)) {
    if (e.tunnel || !overlaps(boxOf(e.pts), box)) continue;
    const dk = e.bridge ? deck(city, e.pts) : 0;
    for (const run of clipRuns(e.pts, c, radius)) lines.push({ kind: 'rail', pts: run, z: run.map((p) => (e.bridge ? dk : ground(city, p))) });
  }
  const transit = city.transit;
  if (transit) {
    for (const r of transit.routes) {
      if (r.mode !== 'tram') continue;
      for (const run of clipRuns(r.track, c, radius)) lines.push({ kind: 'tram', pts: run, z: run.map((p) => ground(city, p)) });
    }
  }

  // stations: an underground station is marked at its street entrance, never at its (underground) node
  for (const nd of city.rail.nodes) {
    if (!nd.station) continue;
    const at = nd.station.underground ? ctx.entrance.get(nd.id) : { x: nd.x, y: nd.y };
    if (!at || dist(at, c) > radius) continue;
    markers.push({ kind: 'station', at: { x: at.x, y: at.y }, z: ground(city, at), text: nd.station.name });
  }
  if (transit) {
    const modeOf = new Map<string, TransitMode>();
    for (const r of transit.routes) modeOf.set(r.id, r.mode);
    for (const s of transit.stops) {
      if (s.railNode !== undefined && ctx.railNodeById.get(s.railNode)?.station) continue; // marked from its station above
      const modes = s.routeIds.map((id) => modeOf.get(id));
      let kind: SceneMarker['kind'];
      let at: Vec2 | undefined = s.at;
      if (modes.includes('underground') || modes.includes('rail')) {
        kind = 'station';
        at = modes.includes('underground') ? ctx.roadNodes.get(s.entrance) : s.at;
      } else kind = modes.includes('tram') ? 'tram_stop' : 'bus_stop';
      if (!at || dist(at, c) > radius) continue;
      markers.push({ kind, at: { x: at.x, y: at.y }, z: ground(city, at), text: s.name });
    }
  }

  // water
  const water: SceneWater[] = [];
  for (const { body, box: wb } of ctx.water) {
    if (!overlaps(wb, box)) continue;
    // clipped to the scene square: a whole river is kilometres long, and its single level is only right near here
    const polygon = clipToBox(body.polygon, box);
    if (polygon.length >= 3) water.push({ id: body.id, polygon, level: waterLevel(city, body, c) });
  }

  return { centre: { x: c.x, y: c.y }, radius, ground: { x0: box.minX, y0: box.minY, step: GROUND_STEP, n, z }, buildings, roads, lines, water, markers };
}
