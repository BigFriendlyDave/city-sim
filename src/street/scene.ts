import { clocksOf } from './clocks';
import { bbox, dist, pointAtChainage, pointInPolygon, projectToPolyline, polylineLength } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, Plot, RailEdge, RailNode, RoadClass, TransitMode, WaterBody } from '../model/types';
import { crossoversOf } from './crossovers';
import { YARD, depotPoint, depotsOf, inDepot } from './depots';
import { RAIL_BED, RAIL_TRACK, cutAt, dipAt, fineCell, sunkBy, sunkIn, surfaceAt } from './cuttings';
import type { Span } from './cuttings';
import { CUT_BELOW_BANK, deckAt, waterInfo } from './deck';
import { GROUND_STEP, gradesIn, ground, overCell, uncut } from './ground';
import { furnitureOf } from './furniture';
import { fences, trees } from './greenery';
import type { World } from './greenery';
import { centreOf } from './centre';
import { officeOf } from './office';
import { businessesAt, DOOR_W, frontNormal, loadingWidth, lookOf } from './looks';
import type { Look } from './looks';
import { cornerPiece, furtherOut, insideOf, offsetRoad } from './offset';
import type { Corner, Ends } from './offset';
import type { Scene, SceneBuilding, SceneCar, SceneFootbridge, SceneHall, SceneLamp, SceneLine, SceneMarker, SceneMast, ScenePlatform, SceneRoad, SceneSpan, SceneSteps, SceneThing, SceneWater, Viewpoint } from './types';
import { EYE_HEIGHT, STEP_LENGTH } from './walk';
import { passagesOf } from './passages';
import { STATION, waysAt } from './bridgeways';
import { ROOF, hallOf, inHall } from './hall';
import { decksBy, overhead } from './raised';
import { STAIR, awningsOf, stairPoint, wallsOf as pitWallsOf } from './sunken';
import { PLATFORM, onPlatform, platformsOf } from './platforms';
import { heldOf } from './masts';
import { footbridgeOf, underBridge } from './footbridges';
import { SPREAD, islandOf, islandsAt, wideBy } from './islands';
import { signOf, spansOf, stopPostOf } from './poles';
import type { PlacedPost } from './poles';
import { dcos, dsin } from '../core/dmath';

export const SCENE_RADIUS = 250;
/** A step arrow lies this far above the ground. */
const ARROW_LIFT = 0.12;
const CELL = 100;
/** Roads and lines get a point at least this often, so their height follows rising ground. */
const ROAD_STEP = 5;
/** The middle of the roof over an island platform: this many of its points from the end that people come in at. */
const ROOFED = 5;
/** Ground inside water is cut this far below the water surface. */
const BED = 0.5;
/** A floor is never further than this below the building's highest corner. */
const FLOOR_DROP = 2;
/** Steps lead down from a door this far above the ground (m). */
const STEPS_FROM = 0.25, STEPS_TO = 2;
const STEP_RISE = 0.18;
/** A tread is this deep, or shallower, down to the least, where the carriageway is near. */
const TREAD = 0.28, TREAD_MIN = 0.15;
/** No steps at a door closer to a station's way in than this plus half the steps' width: its doorway stays clear. */
const WAY_CLEAR = 0.8;
/** How far above its heights a carriageway and a pavement are drawn (m), and the least either may stand above the ground. */
export const ROAD_LIFT = 0.1, PAVEMENT_LIFT = ROAD_LIFT + 0.12;
const CLEARANCE = 0.05;
export { RAIL_BED, RAIL_TRACK };
/** From the middle of the railway to its bed's foot (m). */
export const RAIL_FOOT = 4;
/** From the middle of the street to the middle of each tram track, and to its outer rail (m). */
export const TRAM_TRACK = 1.5, TRAM_REACH = TRAM_TRACK + 0.72;
/** Trams take a corner in a curve that starts this far before it (m), where the street turns more than this (its cosine). */
const TRAM_CURVE = 8, TRAM_TURN = 0.966;
const ARC = 0.5523;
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
  /** underground station entrance doors by stop id */
  doors: Map<string, Vec2>;
  /** water level per centreline vertex by body id */
  levels: Map<string, number[]>;
  /** what the trees and fences are worked out from */
  world: World;
  /** where one road runs on as another: by edge id, by node id, and the outer corners of their carriageways */
  ends: Map<number, Ends>;
  joints: Map<number, Joint>;
  mouths: SpatialGrid<Vec2[]>;
  /** The bridges that are made longer, over stations below the street. */
  spans: Map<number, Span>;
  /** What is drawn round those stations, by node. */
  pits: Map<number, NonNullable<Scene['pits']>[number]>;
}

/** The two roads that meet in one mitre at a node; `lead` is the one it is worked out along. */
interface Joint { lead: GEdge; other: GEdge; heights?: JointHeights }
/** The heights both take at the node, left and right as the lead road arrives there. */
interface JointHeights { z: number; edge: [number, number] | null; kerb: [number, number] | null }
/** Roads that come back on each other more closely than this (the cosine between them) keep their square ends. */
const DOUBLED_BACK = 0.978;
/** Nor is there a corner where a road's first segment is shorter than this (m). */
const SHORTEST = 1;

/**
 * Where exactly two streets of one width and class meet, neither a bridge (footpaths apart), each gets a corner. It
 * goes by the city's graph, so it is the same from any viewpoint, whatever roads a scene holds.
 */
function cornersOf(city: City): Pick<Ctx, 'ends' | 'joints'> & { quads: { walk: Vec2[][]; road: Vec2[][] } } {
  const at = new Map<number, GEdge[]>();
  for (const e of city.roads.edges) {
    if (e.cls === 'footpath') continue;
    for (const id of e.a === e.b ? [e.a, e.a] : [e.a, e.b]) {
      const l = at.get(id);
      if (l) l.push(e); else at.set(id, [e]);
    }
  }
  const joints = new Map<number, Joint>();
  for (const [id, l] of at) {
    if (l.length !== 2) continue;
    const [p, q] = l;
    if (p === q || p.bridge || q.bridge || p.width !== q.width || p.cls !== q.cls) continue;
    joints.set(id, p.id < q.id ? { lead: p, other: q } : { lead: q, other: p });
  }
  const ends = new Map<number, Ends>();
  const quads = { walk: [] as Vec2[][], road: [] as Vec2[][] };
  const next = (e: GEdge, id: number): Vec2 => (e.a === id ? e.pts[1] : e.pts[e.pts.length - 2]);
  for (const [id, { lead, other }] of [...joints].sort((a, b) => a[0] - b[0])) {
    const node = lead.a === id ? lead.pts[0] : lead.pts[lead.pts.length - 1];
    const f = next(lead, id), g = next(other, id);
    const fl = dist(node, f), gl = dist(node, g);
    // a kink right at the node says nothing of the way the road goes
    if (fl < SHORTEST || gl < SHORTEST) continue;
    const ux = (f.x - node.x) / fl, uy = (f.y - node.y) / fl, vx = (g.x - node.x) / gl, vy = (g.y - node.y) / gl;
    const along = ux * vx + uy * vy;
    if (along > DOUBLED_BACK) continue;
    // the inside of the mitre reaches this far back along each road (the tangent of half the turn)
    const back = (lead.width / 2 + PAVEMENT[lead.cls]) * (Math.abs(ux * vy - uy * vx) / (1 - along));
    // a road with one straight segment may have a corner at its far end too: half of it each
    const room = (e: GEdge, length: number): number => (e.pts.length === 2 && joints.has(e.a === id ? e.b : e.a) ? length / 2 : length);
    const inner = back <= room(lead, fl) && back <= room(other, gl);
    const mine: Corner = { from: f, next: g, lead: true, inner }, theirs: Corner = { from: g, next: f, lead: false, inner };
    for (const [e, c] of [[lead, mine], [other, theirs]] as const) {
      let l = ends.get(e.id);
      if (!l) { l = [null, null]; ends.set(e.id, l); }
      l[e.a === id ? 0 : 1] = c;
    }
    for (const [list, reach] of [[quads.walk, lead.width / 2 + PAVEMENT[lead.cls]], [quads.road, lead.width / 2]] as const) {
      list.push(cornerPiece(mine, node, reach));
    }
  }
  return { ends, joints, quads };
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
  const generated = city.generated ? new SpatialGrid<RailEdge>(city.size, CELL) : rail;
  for (const e of city.generated?.edges ?? []) generated.insert(e, boxOf(e.pts));
  const streetName = new Map<string, string>();
  for (const s of city.streets) streetName.set(s.id, s.name);
  const roadNodes = new Map<number, Vec2>();
  for (const n of city.roads.nodes) roadNodes.set(n.id, { x: n.x, y: n.y });
  const railNodeById = new Map<number, RailNode>();
  for (const n of city.rail.nodes) railNodeById.set(n.id, n);
  const doors = new Map<string, Vec2>();
  for (const p of city.plots) if (p.entrance) doors.set(p.entrance.stop, p.entrance.door);
  const levels = new Map<string, number[]>();
  for (const wi of waterInfo(city)) levels.set(wi.body.id, wi.levels);
  const { ends, joints, quads } = cornersOf(city);
  const corners = new SpatialGrid<Vec2[]>(city.size, CELL), mouths = new SpatialGrid<Vec2[]>(city.size, CELL);
  for (const q of quads.walk) corners.insert(q, boxOf(q));
  for (const q of quads.road) mouths.insert(q, boxOf(q));
  const world: World = {
    city, plots, roads, rail, generated, corners,
    surface: (p) => surfaceAt(city, p),
    reach: (e) => e.width / 2 + PAVEMENT[e.cls],
    stand: (p) => { const look = lookOf(city, p); return look && standOf(city, p, look); },
  };
  c = { plots, roads, rail, water: city.water.map((body) => ({ body, box: boxOf(body.polygon) })), streetName, roadNodes, railNodeById, doors, levels, world, ends, joints, mouths, pits: new Map(), spans: new Map([...sunkIn(city).values()].flatMap((s) => s.spans ?? []).map((s) => [s.edge, s])) };
  cache.set(city, c);
  return c;
}

/** What placing things along the roads needs to know of the city. */
export const worldOf = (city: City): World => ctxOf(city).world;

/** On a slope that needs a taller footing than this (m), an awning would hang too low at one end or too high at the other. */
const AWNING_STEEP = 0.5;

const overlaps = (a: BBox, b: BBox): boolean => a.minX <= b.maxX && a.maxX >= b.minX && a.minY <= b.maxY && a.maxY >= b.minY;
const centroid = (f: Vec2[]): Vec2 => {
  let x = 0, y = 0;
  for (const q of f) { x += q.x; y += q.y; }
  return { x: x / f.length, y: y / f.length };
};

/**
 * Water surface level for a body in this scene: at or below its lowest bank inside the square. Take the lowest vertex
 * level (see deck.ts) over the centreline inside the square, or the nearest vertex's if none is inside, and the lowest
 * clipped-polygon corner (less CUT_BELOW_BANK unless it is a river, which keeps its own level).
 */
function waterLevel(city: City, w: WaterBody, levels: number[], clipped: Vec2[], box: BBox, at: Vec2): number {
  const line = w.centreline.length > 0 ? w.centreline : w.polygon;
  let lvl = Infinity, inside = false, bi = 0, bd = Infinity;
  for (let i = 0; i < line.length; i++) {
    const p = line[i];
    if (p.x >= box.minX && p.x <= box.maxX && p.y >= box.minY && p.y <= box.maxY) { inside = true; lvl = Math.min(lvl, levels[i]); }
    const d = dist(p, at);
    if (d < bd) { bd = d; bi = i; }
  }
  if (!inside) lvl = levels[bi];
  if (w.kind === 'river' && w.level?.[bi] !== undefined) lvl = Math.min(lvl, w.level[bi]);
  let bank = Infinity;
  for (const q of clipped) bank = Math.min(bank, ground(city, q));
  return Math.min(lvl, bank - (w.kind === 'river' ? 0 : CUT_BELOW_BANK));
}

/** `pts` with extra points so no two neighbours are more than `maxStep` apart wherever the segment meets `box`. Original vertices are kept. */
function resample(pts: Vec2[], box: BBox, maxStep: number): Vec2[] {
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const near = Math.max(a.x, b.x) >= box.minX && Math.min(a.x, b.x) <= box.maxX && Math.max(a.y, b.y) >= box.minY && Math.min(a.y, b.y) <= box.maxY;
    const k = near ? Math.ceil(dist(a, b) / maxStep) : 1;
    for (let j = 1; j < k; j++) out.push({ x: a.x + ((b.x - a.x) * j) / k, y: a.y + ((b.y - a.y) * j) / k });
    out.push(b);
  }
  return out;
}

/** How far along a line each of its points is. */
function chainages(pts: Vec2[]): number[] {
  let s = 0;
  return pts.map((p, i) => (s += i ? dist(pts[i - 1], p) : 0));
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

/** `pts` with its sharp corners rounded off. */
export function rounded(pts: Vec2[]): Vec2[] {
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1], v = pts[i], b = pts[i + 1], l = dist(a, v), m = dist(v, b);
    if (l < 1e-6 || m < 1e-6 || ((v.x - a.x) * (b.x - v.x) + (v.y - a.y) * (b.y - v.y)) / (l * m) > TRAM_TURN) { out.push(v); continue; }
    const t = Math.min(TRAM_CURVE, l / 2, m / 2);
    const p = { x: v.x + ((a.x - v.x) * t) / l, y: v.y + ((a.y - v.y) * t) / l }, q = { x: v.x + ((b.x - v.x) * t) / m, y: v.y + ((b.y - v.y) * t) / m };
    // as near as makes no matter to part of a circle
    for (let k = 0; k <= 12; k++) {
      const u = k / 12, w = 1 - u, f = w * w * w + 3 * w * w * u * (1 - ARC), g = u * u * u + 3 * w * u * u * (1 - ARC), h = 3 * w * u * ARC;
      out.push({ x: f * p.x + h * v.x + g * q.x, y: f * p.y + h * v.y + g * q.y });
    }
  }
  out.push(pts[pts.length - 1]);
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

/** Height for a road or line point: the true ground, and never under the drawn ground mesh (its triangles and the bilinear surface). */
function drawnHeight(city: City, g: Scene['ground'], p: Vec2): number {
  const { x0, y0, step, n, z } = g;
  if (gradesIn(city, Math.floor(p.x / step), Math.floor(p.y / step))) return surfaceAt(city, p);
  let h = ground(city, p);
  const fx = (p.x - x0) / step, fy = (p.y - y0) / step;
  if (fx < 0 || fy < 0 || fx > n - 1 || fy > n - 1) return h;
  const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fy));
  const u = fx - i, v = fy - j;
  const z00 = z[j * n + i], z10 = z[j * n + i + 1], z01 = z[(j + 1) * n + i], z11 = z[(j + 1) * n + i + 1];
  return overCell(h, u, v, z00, z10, z01, z11);
}

/** Distance from the segment a→b to the rectangle |u| ≤ half, 0 ≤ v ≤ depth, in the rectangle's own axes. */
function segmentToRect(a: Vec2, b: Vec2, half: number, depth: number): number {
  // does the segment meet the rectangle?
  let t0 = 0, t1 = 1, meets = true;
  const du = b.x - a.x, dv = b.y - a.y;
  for (const [p, q] of [[-du, a.x + half], [du, half - a.x], [-dv, a.y], [dv, depth - a.y]]) {
    if (p === 0) { if (q < 0) meets = false; continue; }
    if (p < 0) t0 = Math.max(t0, q / p); else t1 = Math.min(t1, q / p);
  }
  if (meets && t0 <= t1) return 0;
  const toRect = (p: Vec2): number => dist(p, { x: Math.max(-half, Math.min(half, p.x)), y: Math.max(0, Math.min(depth, p.y)) });
  let best = Math.min(toRect(a), toRect(b));
  const l2 = du * du + dv * dv;
  for (const c of [{ x: -half, y: 0 }, { x: half, y: 0 }, { x: -half, y: depth }, { x: half, y: depth }]) {
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((c.x - a.x) * du + (c.y - a.y) * dv) / l2));
    best = Math.min(best, dist(c, { x: a.x + du * t, y: a.y + dv * t }));
  }
  return best;
}

/** The tread depth for `count` steps out of a door without reaching a carriageway, or null if there is no room. */
function fitTread(ctx: Ctx, at: Vec2, out: Vec2, width: number, count: number): number | null {
  const reach = count * TREAD + width;
  const roads = ctx.roads.query({ minX: at.x - reach - CELL / 4, minY: at.y - reach - CELL / 4, maxX: at.x + reach + CELL / 4, maxY: at.y + reach + CELL / 4 });
  // into the door's own axes: x along the front, y out from it
  const local = (p: Vec2): Vec2 => ({ x: (p.x - at.x) * -out.y + (p.y - at.y) * out.x, y: (p.x - at.x) * out.x + (p.y - at.y) * out.y });
  const mouths = [...ctx.mouths.query({ minX: at.x - reach, minY: at.y - reach, maxX: at.x + reach, maxY: at.y + reach })].map((q) => q.map(local));
  const clear = (depth: number): boolean => roads.every((e) => e.pts.every((p, i) => i === 0 || segmentToRect(local(e.pts[i - 1]), local(p), width / 2, depth) >= e.width / 2))
    && mouths.every((q) => !pointInPolygon({ x: 0, y: 0 }, q) && q.every((p, i) => segmentToRect(p, q[(i + 1) % q.length], width / 2, depth) > 0));
  if (clear(count * TREAD)) return TREAD;
  let lo = count * TREAD_MIN, hi = count * TREAD;
  if (!clear(lo)) return null;
  for (let k = 0; k < 16; k++) {
    const m = (lo + hi) / 2;
    if (clear(m)) lo = m; else hi = m;
  }
  return lo / count;
}

/** How a building stands on the ground: its floor, the ground at its doors and the steps down from them. */
export function standOf(city: City, plot: Plot, look: Look): Pick<SceneBuilding, 'base' | 'doors' | 'entrance' | 'steps'> & { floor: number } {
  const F = plot.footprint;
  let lo = Infinity, hi = -Infinity;
  for (const q of F) {
    const h = ground(city, q);
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  const doors = look.doors.map((d) => ({ ...d, z: surfaceAt(city, d.at) }));
  const wayZ = look.entrance ? surfaceAt(city, look.entrance.at) : null;
  // the floor is at the highest ground at a door (a station's doorway is one), else at the front corners
  const at = doors.length ? doors.map((d) => d.z) : [surfaceAt(city, F[0]), surfaceAt(city, F[1])];
  const floor = Math.max(lo, hi - FLOOR_DROP, ...at, ...(wayZ === null ? [] : [wayZ]));
  // a station's doorway is at street level, not up at the floor
  const entrance = look.entrance && { ...look.entrance, z: Math.max(lo, wayZ!) };

  const ctx = ctxOf(city);
  const front = dist(F[0], F[1]) || 1;
  const along = (p: Vec2): number => ((p.x - F[0].x) * (F[1].x - F[0].x) + (p.y - F[0].y) * (F[1].y - F[0].y)) / front;
  const width = (look.loading ? loadingWidth(front) : DOOR_W) + 0.4;
  const out = frontNormal(F);
  const steps: SceneSteps[] = [];
  for (const d of doors) {
    const h = floor - d.z;
    if (h < STEPS_FROM || h > STEPS_TO) continue;
    if (entrance && Math.abs(along(d.at) - along(entrance.at)) <= WAY_CLEAR + width / 2) continue;
    const count = Math.ceil(h / STEP_RISE - 1e-9);
    const tread = fitTread(ctx, d.at, out, width, count);
    if (tread !== null) steps.push({ at: d.at, z: d.z, width, count, rise: STEP_RISE, tread });
  }
  return { base: lo, floor, doors, entrance, steps };
}

/** The drawn ground at the points `off` metres to the side of the road (+ is left), where it is drawn. */
function edgeHeights(pts: Vec2[], z: number[], off: number, surface: (p: Vec2) => number, ends?: Ends, wide?: number[]): number[] {
  const line = offsetRoad(pts, off, ends), { into, out } = wide ? furtherOut(pts, line, wide, Math.sign(off)) : line;
  return z.map((h, i) => (into[i] === pts[i] && off !== 0 ? h : into[i] === out[i] ? surface(into[i]) : Math.max(surface(into[i]), surface(out[i]))));
}

/** A strip of a road as drawn: between two side offsets (+ is left), with each side's height per point, `lift` above it. */
interface Strip { off0: number; z0: number[]; off1: number; z1: number[]; lift: number }

/**
 * Ground that bends up between the corners of a strip's quad (a ridge of the ground mesh) would show through it: raise
 * the quad's corners until its middle is CLEARANCE above the ground, whichever way it is split into triangles.
 */
function settle(pts: Vec2[], strips: Strip[], surface: (p: Vec2) => number, ends?: Ends): void {
  const raise = new Map<number[], number[]>();
  for (const s of strips) for (const z of [s.z0, s.z1]) if (!raise.has(z)) raise.set(z, z.map(() => 0));
  for (const { off0, z0, off1, z1, lift } of strips) {
    const a = offsetRoad(pts, off0, ends), b = offsetRoad(pts, off1, ends);
    /** The quad from the points p (side 0) and q (side 1) of vertex i to those of vertex k. */
    const quad = (p0: Vec2, q0: Vec2, i: number, p1: Vec2, q1: Vec2, k: number): void => {
      let d = 0;
      for (const [p, hp, q, hq] of [[p0, z0[i], q1, z1[k]], [p1, z0[k], q0, z1[i]]] as const) {
        d = Math.max(d, surface({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }) + CLEARANCE - lift - (hp + hq) / 2);
      }
      if (d <= 0) return;
      for (const [z, v] of [[z0, i], [z0, k], [z1, i], [z1, k]] as const) raise.get(z)![v] = Math.max(raise.get(z)![v], d);
    };
    for (let i = 0; i + 1 < pts.length; i++) {
      // the wedge across a bevel, then the segment
      if (a.into[i] !== a.out[i] || b.into[i] !== b.out[i]) quad(a.into[i], b.into[i], i, a.out[i], b.out[i], i);
      if (dist(pts[i], pts[i + 1]) >= 1e-6) quad(a.out[i], b.out[i], i, a.into[i + 1], b.into[i + 1], i + 1);
    }
    // the wedge of a bevelled corner at the last point
    const n = pts.length - 1;
    if (a.into[n] !== a.out[n] || b.into[n] !== b.out[n]) quad(a.into[n], b.into[n], n, a.out[n], b.out[n], n);
  }
  for (const [z, by] of raise) by.forEach((d, i) => { z[i] += d; });
}

/** The part of a line from so far along it to so far. */
function stretch(pts: Vec2[], from: number, to: number): Vec2[] {
  const at = chainages(pts);
  return [pointAtChainage(pts, from).pt, ...pts.filter((_, i) => at[i] > from + 0.01 && at[i] < to - 0.01), pointAtChainage(pts, to).pt];
}

type Profile = Pick<SceneRoad, 'pts' | 'z' | 'edgeZ' | 'kerbZ'>;

/** A road's points, with one at least every ROAD_STEP inside `grid`, and its heights: centre, edges and kerbs. */
function profileOf(city: City, e: GEdge, grid: BBox, drawn: (p: Vec2) => number, ends?: Ends): Profile {
  // by a station below the street a road is at the top of the wall, where the ground behind is cut away; no road goes down into a cutting
  const surface = (p: Vec2): number => Math.max(drawn(p), uncut(city, p)) + (e.to === undefined ? 0 : 0.02);
  const pts = resample(e.pts, grid, ROAD_STEP);
  const z = e.bridge ? chainages(pts).map((s) => deckAt(city, e.pts, s)) : pts.map((p) => surface(p));
  const pavement = PAVEMENT[e.cls];
  const sides = (off: number): { left: number[]; right: number[] } => ({ left: edgeHeights(pts, z, off, surface, ends), right: edgeHeights(pts, z, -off, surface, ends) });
  const half = e.width / 2, out = half + pavement;
  const edgeZ = e.bridge ? null : sides(half), kerbZ = e.bridge || pavement === 0 ? null : sides(out);
  if (edgeZ) {
    const strips: Strip[] = [{ off0: -half, z0: edgeZ.right, off1: 0, z1: z, lift: ROAD_LIFT }, { off0: 0, z0: z, off1: half, z1: edgeZ.left, lift: ROAD_LIFT }];
    if (kerbZ) strips.push({ off0: half, z0: edgeZ.left, off1: out, z1: kerbZ.left, lift: PAVEMENT_LIFT }, { off0: -out, z0: kerbZ.right, off1: -half, z1: edgeZ.right, lift: PAVEMENT_LIFT });
    settle(pts, strips, surface, ends);
  }
  return { pts, z, edgeZ, kerbZ };
}

/** What is drawn round a station below the street, worked out once. */
function pitOf(c: Ctx, n: RailNode): NonNullable<Scene['pits']>[number] {
  let p = c.pits.get(n.id);
  if (!p) {
    const held = c.world.city.rail.edges.filter((e) => e.a === n.id || e.b === n.id).flatMap((e) => heldOf(c.world, e).masts.map((m) => m.at));
    p = { walls: pitWallsOf(c.world, n), stairs: n.down?.stairs ?? [], awnings: awningsOf(c.world, n, held) };
    c.pits.set(n.id, p);
  }
  return p;
}

/** A bridge over a station below the street that is made longer, on to the streets it runs on as. */
function longer(city: City, c: Ctx, e: GEdge, { pts, z }: Profile): { span?: { pts: Vec2[]; z: number[] } } {
  const s = c.spans.get(e.id);
  if (!s) return {};
  const more = s.pts.filter((p) => !e.pts.some((q) => dist(p, q) < 0.01)), first = s.pts.findIndex((p) => dist(p, e.pts[0]) < 0.01), before = more.slice(0, first), after = more.slice(first), up = (p: Vec2): number => uncut(city, p);
  return { span: { pts: [...before, ...pts, ...after], z: [...before.map(up), ...z, ...after.map(up)] } };
}

/** The height a road or its pavement is drawn at, at a point `off` metres to the side of its line (+ is left). */
export function heightOn(e: Pick<GEdge, 'width' | 'cls'>, r: Profile, p: Vec2, off: number): number {
  let { s } = projectToPolyline(r.pts, p), i = 0;
  while (i + 2 < r.pts.length && s > dist(r.pts[i], r.pts[i + 1])) { s -= dist(r.pts[i], r.pts[i + 1]); i++; }
  const t = Math.min(1, s / (dist(r.pts[i], r.pts[i + 1]) || 1));
  const at = (z: number[]): number => z[i] + (z[i + 1] - z[i]) * t;
  const side = off > 0 ? 'left' : 'right', half = e.width / 2, far = Math.abs(off);
  const edge = at(r.edgeZ ? r.edgeZ[side] : r.z);
  if (far <= half) return at(r.z) + ((edge - at(r.z)) * far) / half + ROAD_LIFT;
  return edge + ((at(r.kerbZ ? r.kerbZ[side] : r.z) - edge) * Math.min(1, (far - half) / PAVEMENT[e.cls])) + PAVEMENT_LIFT;
}

/** How far along and across a car its heights are taken, about where its wheels are (m). */
const AXLE = 1.3, TRACK = 0.7;

const EVERYWHERE: BBox = { minX: -Infinity, minY: -Infinity, maxX: Infinity, maxY: Infinity };

/** The heights at a corner: the higher of what the two roads need there, each worked out over its whole length. */
function jointHeights(city: City, ctx: Ctx, id: number, surface: (p: Vec2) => number): JointHeights {
  const joint = ctx.joints.get(id)!;
  if (joint.heights) return joint.heights;
  /** A road's heights at the node, left and right as it arrives there. */
  const at = (e: GEdge): JointHeights => {
    const p = profileOf(city, e, EVERYWHERE, surface, ctx.ends.get(e.id));
    const last = e.a !== id, i = last ? p.pts.length - 1 : 0;
    const side = (s: Profile['edgeZ']): [number, number] | null => s && (last ? [s.left[i], s.right[i]] : [s.right[i], s.left[i]]);
    return { z: p.z[i], edge: side(p.edgeZ), kerb: side(p.kerbZ) };
  };
  const a = at(joint.lead), b = at(joint.other);
  // the other road comes the other way: its left is the lead's right
  const both = (p: [number, number] | null, q: [number, number] | null): [number, number] | null => p && q && [Math.max(p[0], q[1]), Math.max(p[1], q[0])];
  joint.heights = { z: Math.max(a.z, b.z), edge: both(a.edge, b.edge), kerb: both(a.kerb, b.kerb) };
  return joint.heights;
}

/** Gives a road the shared heights at its corners, on the sides where the two roads' points are the same. */
function join(city: City, ctx: Ctx, e: GEdge, p: Profile, surface: (p: Vec2) => number): void {
  const ends = ctx.ends.get(e.id);
  ends?.forEach((c, k) => {
    if (!c) return;
    const h = jointHeights(city, ctx, k === 0 ? e.a : e.b, surface);
    const i = k === 0 ? 0 : p.pts.length - 1, step = k === 0 ? 1 : -1;
    p.z[i] = h.z;
    for (const [list, values, off] of [[p.edgeZ, h.edge, e.width / 2], [p.kerbZ, h.kerb, e.width / 2 + PAVEMENT[e.cls]]] as const) {
      if (!list || !values) continue;
      for (const sign of [1, -1]) {
        // as the road arrives at this end: at its first point that is the other way about
        const arriving = k === 0 ? -sign : sign;
        if (!c.inner && insideOf(c, p.pts[i], arriving)) continue;
        const side = sign > 0 ? list.left : list.right;
        const line = offsetRoad(p.pts, sign * off, ends);
        const own = k === 0 ? line.out[0] : line.into[i];
        // the lead road's left, as it arrives, is the other's right
        const value = values[(arriving > 0) === c.lead ? 0 : 1];
        side[i] = value;
        for (let v = i + step; v > 0 && v < p.pts.length - 1 && line.into[v] === own; v += step) side[v] = value;
      }
    }
  });
}

/** The flat arrow's outline about its centre: along, across (m). */
const ARROW_POINTS = [[0, 0], [1.6, 0], [-1.1, 1.3], [-1.1, -1.3]] as const;

/**
 * Height for the arrow of a step, drawn `ahead` metres from the viewer. A step along the road is about 10 m, so its
 * height is that fraction of the way to the step's end. The step from open ground, or through a station,
 * can be much longer, over ground that rises in between: its arrow lies on the ground under it.
 */
export function arrowHeight(city: City, g: Scene['ground'], vp: Viewpoint, step: { heading: number; to: Viewpoint }, ahead: number): number {
  if (!vp.open && dist(vp.pos, step.to.pos) <= STEP_LENGTH * 1.5) return vp.z - EYE_HEIGHT + (step.to.z - vp.z) * (ahead / STEP_LENGTH) + ARROW_LIFT;
  const cos = dcos(step.heading), sin = dsin(step.heading);
  let top = -Infinity;
  for (const [a, b] of ARROW_POINTS) {
    top = Math.max(top, drawnHeight(city, g, { x: vp.pos.x + cos * (ahead + a) - sin * b, y: vp.pos.y + sin * (ahead + a) + cos * b }));
  }
  return top + ARROW_LIFT;
}

/**
 * Everything within `radius` of the viewpoint as plain data. Pure: the same city and viewpoint always give the same
 * scene, and a building's look never depends on the viewpoint.
 */
export function buildScene(city: City, vp: { pos: Vec2 }, radius: number = SCENE_RADIUS): Scene {
  const ctx = ctxOf(city);
  const c = vp.pos;
  const box: BBox = { minX: c.x - radius, minY: c.y - radius, maxX: c.x + radius, maxY: c.y + radius };

  // ground, on a grid in step with the world's, so that it lies the same from any viewpoint
  const x0 = Math.floor(box.minX / GROUND_STEP) * GROUND_STEP, y0 = Math.floor(box.minY / GROUND_STEP) * GROUND_STEP;
  const n = Math.ceil((2 * radius) / GROUND_STEP) + 2;
  const z = new Float32Array(n * n);
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const p = { x: x0 + i * GROUND_STEP, y: y0 + j * GROUND_STEP };
    z[j * n + i] = ground(city, p) - Math.max(0, cutAt(city, p));
  }
  const grid: BBox = { minX: x0, minY: y0, maxX: x0 + (n - 1) * GROUND_STEP, maxY: y0 + (n - 1) * GROUND_STEP };

  // water: each body's level, and the ground inside it cut below that so the water is seen
  const water: SceneWater[] = [];
  for (const { body, box: wb } of ctx.water) {
    if (!overlaps(wb, box)) continue;
    // clipped to the scene square: a whole river is kilometres long, and its single level is only right near here
    const polygon = clipToBox(body.polygon, box);
    if (polygon.length < 3) continue;
    const level = waterLevel(city, body, ctx.levels.get(body.id)!, polygon, box, c);
    water.push({ id: body.id, polygon, level });
    const cut = clipToBox(body.polygon, grid);
    const pb = boxOf(cut);
    const i0 = Math.max(0, Math.floor((pb.minX - x0) / GROUND_STEP)), i1 = Math.min(n - 1, Math.ceil((pb.maxX - x0) / GROUND_STEP));
    const j0 = Math.max(0, Math.floor((pb.minY - y0) / GROUND_STEP)), j1 = Math.min(n - 1, Math.ceil((pb.maxY - y0) / GROUND_STEP));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = j * n + i;
      if (z[k] > level - BED && pointInPolygon({ x: x0 + i * GROUND_STEP, y: y0 + j * GROUND_STEP }, cut)) z[k] = level - BED;
    }
  }

  // the cells a cutting goes through are drawn finer
  const fine: Scene['ground']['fine'] = [];
  for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) {
    const cell = fineCell(city, x0 / GROUND_STEP + i, y0 / GROUND_STEP + j);
    if (cell) fine.push({ i, j, z: cell });
  }

  const surface = (p: Vec2): number => surfaceAt(city, p);

  // buildings
  const buildings: SceneBuilding[] = [];
  for (const pl of ctx.plots.query(box)) {
    if (dist(centroid(pl.footprint), c) > radius) continue;
    const look = lookOf(city, pl);
    if (!look) continue;
    const { base, floor, doors, entrance, steps } = standOf(city, pl, look);
    // a shopping centre has panelled walls, and entrances of its own at the level of the ground
    const centre = pl.type === 'shopping_centre' ? { centre: centreOf(city, pl, businessesAt(city).get(pl.id) ?? [], surface), sign: pl.address.name ?? null, steps: [], surface: 'metal' as const, windows: { perStorey: 0, spacing: 0 } } : { centre: null };
    const office = pl.type === 'office' ? officeOf(city, pl, businessesAt(city).get(pl.id) ?? [], base, floor, surface) : { office: null };
    const passages = (passagesOf(city).doors.get(pl.id) ?? []).map((p) => ({ ...p, z: Math.max(base, surface({ x: p.at.x + p.out.x, y: p.at.y + p.out.y })) }));
    const clear = steps.filter((s) => !passages.some((p) => p.wall === 0 && dist(p.at, s.at) < WAY_CLEAR + s.width / 2));
    buildings.push({ plotId: pl.id, footprint: pl.footprint, base, plinth: floor - base, ...look, doors, entrance, steps: clear, ...(passages.length ? { passages } : {}), shop: look.shop && { ...look.shop, flat: look.shop.flat && { at: look.shop.flat.at, z: surfaceAt(city, look.shop.flat.at) }, awning: floor - base > AWNING_STEEP ? null : look.shop.awning }, ...centre, ...office });
  }
  buildings.sort((a, b) => (a.plotId < b.plotId ? -1 : a.plotId > b.plotId ? 1 : 0));
  const inView = new Map(ctx.plots.query(box).map((p) => [p.id, p]));
  const runs = buildings.flatMap((b) => fences(ctx.world, inView.get(b.plotId)!));

  // roads and street signs
  const roads: SceneRoad[] = [];
  const profiles: { e: GEdge; profile: Profile; box: BBox }[] = [];
  const lamps: SceneLamp[] = [];
  const cars: SceneCar[] = [];
  const benches: SceneThing[] = [];
  const bins: SceneThing[] = [];
  const clocks: SceneThing[] = [];
  const markers: SceneMarker[] = [];
  const spans: SceneSpan[] = [];
  /** A post on a pavement, with the height there. */
  const standing = (p: PlacedPost | null): Pick<SceneMarker, 'post'> => {
    if (!p) return {};
    const ends = ctx.ends.get(p.e.id), profile = profileOf(city, p.e, EVERYWHERE, surface, ends);
    if (ends) join(city, ctx, p.e, profile, surface);
    return { post: { at: p.at, z: heightOn(p.e, profile, p.at, p.off) } };
  };
  const signed = new Set<string>();
  // at a station the paths end before the rails, and others go on from there to its platforms
  const left = new Map<number, [number, number]>(), ways: GEdge[] = [];
  for (const n of ctx.railNodeById.values()) if (n.station && dist(n, c) < radius + STATION) { const at = waysAt(city, n); for (const [id, l] of at.left) left.set(id, l); ways.push(...at.ground); }
  for (const e of ways) if (overlaps(boxOf(e.pts), box)) roads.push({ ...profileOf(city, e, grid, surface), width: e.width, pavement: 0, cls: e.cls, bridge: false, name: null });
  for (const e of [...ctx.roads.query(box)].sort((a, b) => a.id - b.id)) {
    if (e.within) continue; // a floor of the building's own
    const eb = boxOf(e.pts);
    if (!overlaps(eb, box)) continue;
    const name = e.streetId !== undefined ? ctx.streetName.get(e.streetId) ?? null : null;
    const ends = ctx.ends.get(e.id);
    const kept = left.get(e.id), profile = profileOf(city, kept ? { ...e, pts: stretch(e.pts, kept[0], kept[1]) } : e, grid, surface, ends);
    /** Whether there is a path by this place still. */
    const there = (p: Vec2): boolean => { if (!kept) return true; const { s } = projectToPolyline(e.pts, p); return s >= kept[0] && s <= kept[1]; };
    if (ends) join(city, ctx, e, profile, surface);
    if (e.cls !== 'footpath') profiles.push({ e, profile, box: eb });
    roads.push({ edge: e.id, ...profile, width: e.width, pavement: PAVEMENT[e.cls], cls: e.cls, bridge: e.bridge, name, ...(ends ? { ends } : {}), ...(e.bridge ? longer(city, ctx, e, profile) : {}) });
    const placed = furnitureOf(ctx.world, e);
    for (const l of placed.lamps) {
      if (dist(l.at, c) <= radius && there(l.at) && overhead(ctx.world, l.at, 2) === null) lamps.push({ at: l.at, z: heightOn(e, profile, l.at, l.off), toRoad: l.toRoad, tall: l.tall });
    }
    for (const { at, facing } of placed.benches) if (dist(at, c) <= radius && there(at)) benches.push({ at, z: surface(at), facing });
    for (const { at, facing, off } of placed.bins) if (dist(at, c) <= radius && there(at)) bins.push({ at, z: heightOn(e, profile, at, off), facing });
    for (const { at, facing, off } of clocksOf(ctx.world, e)) if (dist(at, c) <= radius) clocks.push({ at, z: heightOn(e, profile, at, off), facing });
    for (const { id, at, along, way, off, shape, colour } of placed.cars) {
      if (dist(at, c) > radius) continue;
      /** The road under a wheel: `f` metres ahead of the middle and `r` to the car's right. */
      const under = (f: number, r: number): number => {
        const p = { x: at.x + along.x * f - along.y * r, y: at.y + along.y * f + along.x * r };
        return heightOn(e, profile, p, off + way * r);
      };
      const fr = under(AXLE, TRACK), fl = under(AXLE, -TRACK), br = under(-AXLE, TRACK), bl = under(-AXLE, -TRACK);
      cars.push({ id, at, z: (fr + fl + br + bl) / 4, along, rise: (fr + fl - br - bl) / (4 * AXLE), lean: (fr + br - fl - bl) / (4 * TRACK), shape, colour });
    }
    for (const s of spansOf(ctx.world, e)) {
      const poles = s.poles.filter((p) => overhead(ctx.world, p.at, 1.5) === null);
      if (dist(s.mid, c) <= radius && poles.length && overhead(ctx.world, s.mid, 1.5) === null) spans.push({ mid: s.mid, z: heightOn(e, profile, s.mid, 0), left: s.left, poles: poles.map((p) => ({ at: p.at, z: heightOn(e, profile, p.at, p.off) })) });
    }
    if (name === null) continue;
    for (const nid of e.a === e.b ? [e.a] : [e.a, e.b]) {
      const p = ctx.roadNodes.get(nid);
      const key = `${nid}|${name}`;
      if (!p || signed.has(key) || dist(p, c) > radius) continue;
      signed.add(key);
      markers.push({ kind: 'street_sign', at: { x: p.x, y: p.y }, z: ground(city, p), text: name, ...standing(signOf(ctx.world, nid, p)) });
    }
  }

  // rail: tunnels are underground and are not drawn
  const lines: SceneLine[] = [], masts: SceneMast[] = [];
  for (const e of [...ctx.rail.query(box)].sort((a, b) => a.id - b.id)) {
    if (e.tunnel || !overlaps(boxOf(e.pts), box)) continue;
    const held = heldOf(ctx.world, e);
    for (const run of clipRuns(e.pts, c, radius)) {
      const pts = resample(run, grid, ROAD_STEP);
      let from = 0;
      for (let i = 1; e.pts[i - 1] !== run[0]; i++) from += dist(e.pts[i - 1], e.pts[i]);
      const along = chainages(pts).map((s) => from + s);
      const flat = pts.map((p, i) => (e.bridge ? deckAt(city, e.pts, along[i]) : uncut(city, p)));
      const islands = islandsAt(ctx.world, e), total = polylineLength(e.pts), more = along.map((s) => wideBy(ctx.world, e, s)), wide = more.some((x) => x > 0) ? more : undefined;
      const beside = (off: number): number[] => (e.bridge ? flat : edgeHeights(pts, flat, off, (p) => uncut(city, p), undefined, wide));
      /** The ground at the foot of its bed, down in a cutting too. */
      const foot = (off: number): number[] => (e.bridge ? flat : edgeHeights(pts, flat, off, surface, undefined, wide).map((h, i) => (dip[i] < -0.3 ? z[i] : h)));
      const bed = [beside(RAIL_BED), beside(-RAIL_BED)];
      const dip = along.map((s) => dipAt(city, e, s));
      // level across, on the higher side's ground
      const z = flat.map((h, i) => Math.max(h, bed[0][i], bed[1][i]) - dip[i]);
      for (const m of held.masts) {
        const i = along.findIndex((s, k) => k > 0 && m.s >= along[k - 1] && m.s < s);
        if (i < 0 || dist(m.at, c) > radius) continue;
        const line = z[i - 1] + ((z[i] - z[i - 1]) * (m.s - along[i - 1])) / (along[i] - along[i - 1]), { pt, dir } = pointAtChainage(e.pts, m.s), side = Math.sign(m.off), T = RAIL_TRACK + wideBy(ctx.world, e, m.s);
        const over = (m.both ? [side, -side] : [side]).map((k) => ({ x: pt.x - dir.y * k * T, y: pt.y + dir.x * k * T }));
        masts.push({ at: m.at, z: m.on === 'platform' ? line + PLATFORM.top : e.bridge || dipAt(city, e, m.s) < 0 ? line : surface(m.at), line, over });
      }
      const cross = crossoversOf(ctx.world).filter((x) => x.edge === e.id).map((x): [number, number] => { const l = polylineLength(e.pts); return x.back ? [l - x.to, l - x.from] : [x.from, x.to]; });
      for (const d of depotsOf(city)) if (d.edge === e.id) cross.push(d.cross);
      lines.push({ kind: 'rail', ...(cross.length ? { cross } : {}), held: held.at, hung: held.hung, pts, z, sides: { left: foot(RAIL_FOOT), right: foot(-RAIL_FOOT) }, from, route: `${e.id}`, ...(wide ? { wide } : {}), ...(islands.length ? { laid: [Math.max(0, ...islands.map((i) => (i.back ? 0 : i.start))), Math.min(total, ...islands.map((i) => (i.back ? total - i.start : total)))] as [number, number] } : {}), ...(e.bridge ? { bridge: true as const } : {}) });
    }
  }
  const transit = city.transit;
  if (transit) {
    /** The road that a point of a tram line is on: the one whose middle is nearest. */
    const roadAt = (p: Vec2): { e: GEdge; profile: Profile } | null => {
      let best: { e: GEdge; profile: Profile } | null = null, near = Infinity;
      for (const { e, profile, box: b } of profiles) {
        const half = e.width / 2;
        if (p.x < b.minX - half || p.x > b.maxX + half || p.y < b.minY - half || p.y > b.maxY + half) continue;
        const d = projectToPolyline(profile.pts, p).dist;
        if (d < near && d <= half) { near = d; best = { e, profile }; }
      }
      return best;
    };
    /** The height that the road there is drawn from at p, or the ground's if there is none. */
    const onRoad = (on: ReturnType<typeof roadAt>, p: Vec2): number => {
      if (!on) return surface(p);
      const pr = projectToPolyline(on.profile.pts, p), { pt, dir } = pointAtChainage(on.profile.pts, pr.s);
      const off = dir.x * (p.y - pt.y) - dir.y * (p.x - pt.x) >= 0 ? pr.dist : -pr.dist;
      return heightOn(on.e, on.profile, p, Math.max(-on.e.width / 2, Math.min(on.e.width / 2, off))) - ROAD_LIFT;
    };
    for (const r of transit.routes) {
      if (r.mode !== 'tram') continue;
      const track = rounded(r.track), along = chainages(track);
      for (const run of clipRuns(track, c, radius)) {
        const pts = resample(run, grid, ROAD_STEP), from = along[track.indexOf(run[0])];
        const on = pts.map(roadAt);
        /** The heights `off` metres to the side, each on the road that the middle is on there. */
        const beside = (off: number): number[] => offsetRoad(pts, off).into.map((p, i) => onRoad(on[i], p));
        lines.push({ kind: 'tram', pts, z: beside(0), sides: { left: beside(TRAM_REACH), right: beside(-TRAM_REACH) }, from, route: r.id });
      }
    }
  }

  // stations: an underground station is marked at its entrance door, never at its (underground) node
  const station = (at: Vec2 | undefined, text: string, door: boolean): void => {
    if (!at || dist(at, c) > radius) return;
    markers.push({ kind: 'station', at: { x: at.x, y: at.y }, z: ground(city, at), text, ...(door ? { entrance: true as const } : {}) });
  };
  const depots = depotsOf(city).filter((d) => dist(depotPoint(d, (YARD.from + YARD.to) / 2, d.wide / 2), c) <= radius * 1.45 + YARD.end / 2);
  const pits: NonNullable<Scene['pits']> = [];
  const platforms: ScenePlatform[] = [], buffers: Scene['buffers'] = [], halls: SceneHall[] = [], inside: RailNode[] = [], footbridges: SceneFootbridge[] = [];
  for (const nd of city.rail.nodes) {
    if (!nd.station) continue;
    if (dist(nd, c) <= radius) platforms.push(...platformsOf(ctx.world, nd.id));
    const over = dist(nd, c) <= radius + 40 && footbridgeOf(ctx.world, nd);
    if (over && dist(over.at, c) <= radius) footbridges.push(over);
    if (nd.hall && dist(nd, c) <= radius + ROOF) { inside.push(nd); halls.push(hallOf(city, nd)); }
    // where its lines all end, each track stops at a pair of buffers
    for (const { edge, end } of (dist(nd, c) <= radius && nd.hall?.lanes) || []) {
      const { along } = nd.hall!, at = city.rail.edges.find((e) => e.id === edge)!.pts[0], dir = { x: along.x * end, y: along.y * end };
      const beside = (o: number): number => uncut(city, { x: at.x - dir.y * o, y: at.y + dir.x * o });
      buffers.push({ at, dir, z: nd.hall!.up?.z ?? Math.max(beside(0), beside(RAIL_BED), beside(-RAIL_BED)) });
    }
    const island = islandOf(ctx.world, nd);
    if (island) {
      if (dist(nd, c) > radius + 60) continue;
      const e = city.rail.edges.find((x) => x.id === island.edge)!, pts = island.back ? [...e.pts].reverse() : e.pts, { pt, dir } = pointAtChainage(pts, island.start), out = RAIL_BED + SPREAD;
      const [f] = platformsOf(ctx.world, nd.id), at = island.pts[ROOFED], on = island.pts[ROOFED + 1], l = dist(at, on);
      if (dist(pt, c) <= radius) buffers.push({ at: pt, dir: { x: -dir.x, y: -dir.y }, half: RAIL_TRACK + SPREAD, z: Math.max(...[0, out, -out].map((o) => uncut(city, { x: pt.x - dir.y * o, y: pt.y + dir.x * o }))) });
      if (dist(at, c) <= radius) markers.push({ kind: 'station', at, z: f.z[ROOFED] + PLATFORM.top, text: nd.station.name, island: { x: (on.x - at.x) / l, y: (on.y - at.y) / l } });
      continue;
    }
    const under = nd.station.underground;
    if (sunkBy(city, nd.id) > 0 && dist(nd, c) <= radius + 200) pits.push(pitOf(ctx, nd));
    if (sunkBy(city, nd.id) > 0) {
      // the name is on a post beside the top of the stairs; the platforms have roofs of their own
      const t = nd.down?.stairs[0], at = t ? stairPoint(t, -1, STAIR.over) : { x: nd.x, y: nd.y };
      if (dist(at, c) <= radius) markers.push({ kind: 'station', at, z: uncut(city, at), text: nd.station.name, below: true });
      continue;
    }
    // a hall has its name on its front
    if (!nd.hall) station(under ? ctx.doors.get(`r${nd.id}`) : { x: nd.x, y: nd.y }, nd.station.name, under);
  }
  if (transit) {
    const modeOf = new Map<string, TransitMode>();
    for (const r of transit.routes) modeOf.set(r.id, r.mode);
    for (const s of transit.stops) {
      if (s.railNode !== undefined && ctx.railNodeById.get(s.railNode)?.station) continue; // marked from its station above
      const modes = s.routeIds.map((id) => modeOf.get(id));
      if (modes.includes('underground')) { station(ctx.doors.get(s.id), s.name, true); continue; }
      if (modes.includes('rail')) { station(s.at, s.name, false); continue; }
      if (dist(s.at, c) > radius) continue;
      markers.push({ kind: modes.includes('tram') ? 'tram_stop' : 'bus_stop', at: { x: s.at.x, y: s.at.y }, z: ground(city, s.at), text: s.name, ...standing(stopPostOf(ctx.world, s)) });
    }
  }

  /** Whether p is too near tracks that spread round an island for a tree. */
  const beside = (l: SceneLine, p: Vec2): boolean => l.wide!.some((more, i) => more > 0 && dist(l.pts[i], p) < RAIL_FOOT + more + 3);
  return { centre: { x: c.x, y: c.y }, radius, ground: { x0, y0, step: GROUND_STEP, n, z, fine }, buildings, roads, lines, water, markers, trees: trees(ctx.world, c, radius).filter((t) => cutAt(city, t.at) < 0.3 && !platforms.some((f) => onPlatform(f, t.at, 1.5)) && !lines.some((l) => l.wide && beside(l, t.at)) && !footbridges.some((b) => underBridge(b, t.at, 2)) && !ways.some((e) => projectToPolyline(e.pts, t.at).dist < 1.8) && overhead(ctx.world, t.at, 2) === null && !inside.some((h) => inHall(h, t.at, 3)) && !depots.some((d) => inDepot(d, t.at, 4))), fences: runs, lamps, cars, benches, bins, clocks, pits, platforms, buffers, spans, masts, footbridges, halls, decks: decksBy(ctx.world, c, radius), depots };
}
