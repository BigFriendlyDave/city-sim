// Street lamps, parked cars, benches and bins. Each belongs to its road, never to the viewpoint: a road's are worked out when first
// asked for and kept for the city.
import { bbox, dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, Plot, RailEdge } from '../model/types';
import { fences } from './greenery';
import { RAIL_TRACK } from './cuttings';
import { islandsAt, wideBy } from './islands';
import type { World } from './greenery';
import { frontNormal } from './looks';
import type { SceneBuilding, SceneCar } from './types';

/** `off` is how far to the road's left it stands (m). A car faces `along`, which goes the way of the road's line or (`way` -1) against it. */
export interface PlacedLamp { at: Vec2; toRoad: Vec2; off: number; tall: boolean }
export interface PlacedCar { id: string; at: Vec2; along: Vec2; way: 1 | -1; off: number; shape: SceneCar['shape']; colour: string }
/** A bench or a bin; it faces `facing` (a unit vector): a path, or the road. */
export interface PlacedThing { at: Vec2; facing: Vec2; off: number }
export interface Placed { lamps: PlacedLamp[]; cars: PlacedCar[]; benches: PlacedThing[]; bins: PlacedThing[] }

/** A lamp's post stands this far in from the kerb, and lamps follow each other, side by side about, this often (m). */
const LAMP_IN = 0.4, LAMP_EVERY = { main: 24, local: 20 } as const;
/** A lamp that cannot stand where it falls tries these far along (m). */
const LAMP_TRIES = [0, 1.5, -1.5, 3, -3];
/** What a lamp keeps clear of other carriageways, the line out of a door, steps, station ways in, tracks and walls (m). */
const LAMP_ROAD = 0.5, LAMP_DOOR = 0.9, LAMP_STEP = 0.3, LAMP_WAY = 2.5, LAMP_TRACK = 1, LAMP_WALL = 0.3;

/** Benches along a path: how often, how far their middle is from its edge, and where else each may go along it (m). */
const BENCH_EVERY = 45, BENCH_IN = 0.75, BENCH_TRIES = [0, 3, -3, 6, -6, 10, -10];
/** A bench's length and depth, what its corners keep from water, walls and fences, and the most the ground under it falls (m). */
export const BENCH = { length: 1.7, depth: 0.6 };
const BENCH_WATER = 1, BENCH_WALL = 1.2, BENCH_FALL = 0.2;
/** Bins stand this far in from the kerb: one every so often beside shops, and one on each side at a stop (m). */
const BIN_IN = 0.5, BIN_EVERY = 32, BIN_TRIES = [0, 2, -2, 4, -4], STOP_TRIES = [4, -4, 6, -6, 8, -8, 11, -11, 14, -14];
/** Bins keep this far from each other and from lamps (m). */
const BIN_APART = 12, BIN_LAMP = 1.2;
/** And bins of two roads at a corner, this far (m). */
const BIN_CORNER = 7;
const SHOPS = new Set<Plot['type']>(['shop', 'shop_with_flats', 'shopping_centre']);

/** Length and width of each shape of car (m). */
export const CAR_SIZE: Record<SceneCar['shape'], { length: number; width: number }> = {
  hatch: { length: 3.9, width: 1.72 }, saloon: { length: 4.5, width: 1.78 }, estate: { length: 4.6, width: 1.78 }, van: { length: 4.9, width: 1.9 },
};
/** A space for a car, the most it is out of the middle of it, and the gap to the kerb (m). */
const SPACE = 5.9, STRAY = 0.35, KERB_GAP = 0.2;
/** What a car's middle keeps from another carriageway's edge, or a path's, or a road its own runs on as (m). */
const CAR_JUNCTION = 9, CAR_PATH = 3.5, CAR_JOINT = 2.5;
const CAR_TRAM = 6, CAR_RAIL = 8, CAR_STOP = 16, CAR_WAY = 5;
/** Nobody parks where the ground slopes more than this, along the car or across it. */
const CAR_STEEP = 0.18;
/** Parked facing the traffic, now and then. */
const WRONG_WAY = 0.12;
/** The share of spaces taken beside each kind of building; elsewhere OTHER. */
const TAKEN: Partial<Record<Plot['type'], number>> = {
  tenement: 0.62, terrace: 0.5, flats: 0.5, tower: 0.45, shop_with_flats: 0.5, shop: 0.45, semi: 0.3, detached: 0.18, villa: 0.12,
  office: 0.4, university: 0.35, halls: 0.4, school: 0.2, church: 0.15,
  fire_station: 0, police: 0, hospital: 0, bus_depot: 0, rail_depot: 0, station: 0, underground_entrance: 0,
};
const OTHER = 0.15, OPEN = 0.06;
/** How far from the space a building can be and still be the one beside it (m). */
const BESIDE = 22;
const COLOURS = ['#c9cbcc', '#8d9296', '#54595e', '#34383d', '#e4e3dd', '#2f4a6b', '#6d2a2a', '#3f5a4a', '#7a6f5c', '#5b7f9b'];

interface Doorway { at: Vec2; out: Vec2 }
interface Cache {
  /** The stops and lines it was made with: they come a little after the city, and then it is made anew. */
  transit: City['transit'];
  /** What each road would have by itself, and what it has beside its neighbours. */
  alone: Map<number, Placed>;
  placed: Map<number, Placed>;
  /** How many roads meet at a node. */
  degree: Map<number, number>;
  trams: SpatialGrid<[Vec2, Vec2]>;
  stops: SpatialGrid<Vec2>;
  ways: SpatialGrid<{ a: Vec2; b: Vec2 }>;
  stands: Map<string, { doors: Doorway[]; steps: SceneBuilding['steps']; out: Vec2 } | null>;
}
const caches = new WeakMap<City, Cache>();
const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const toLine = (p: Vec2, pts: Vec2[]): number => projectToPolyline(pts, p).dist;
const toPolygon = (p: Vec2, poly: Vec2[]): number => (pointInPolygon(p, poly) ? 0 : toLine(p, [...poly, poly[0]]));

function cacheOf(w: World): Cache {
  let c = caches.get(w.city);
  if (c && c.transit === w.city.transit) return c;
  const { city } = w;
  const degree = new Map<number, number>();
  for (const e of city.roads.edges) for (const id of [e.a, e.b]) degree.set(id, (degree.get(id) ?? 0) + 1);
  const trams = new SpatialGrid<[Vec2, Vec2]>(city.size, 100);
  for (const r of city.transit?.routes ?? []) {
    if (r.mode === 'tram') for (let i = 1; i < r.track.length; i++) trams.insert([r.track[i - 1], r.track[i]], bbox([r.track[i - 1], r.track[i]]));
  }
  const stops = new SpatialGrid<Vec2>(city.size, 100);
  for (const s of city.transit?.stops ?? []) stops.insert(s.at, around(s.at, 0));
  const ways = new SpatialGrid<{ a: Vec2; b: Vec2 }>(city.size, 100);
  for (const p of city.plots) {
    if (p.type !== 'station' && p.type !== 'underground_entrance' && !p.entrance) continue;
    const out = frontNormal(p.footprint);
    for (const a of p.entrance ? [p.entrance.door] : (w.stand(p)?.doors ?? []).map((d) => d.at)) {
      const b = { x: a.x + out.x * 12, y: a.y + out.y * 12 };
      ways.insert({ a, b }, bbox([a, b]));
    }
  }
  c = { transit: city.transit, alone: new Map(), placed: new Map(), degree, trams, stops, ways, stands: new Map() };
  caches.set(city, c);
  return c;
}

function standOf(w: World, c: Cache, p: Plot): { doors: Doorway[]; steps: SceneBuilding['steps']; out: Vec2 } | null {
  let s = c.stands.get(p.id);
  if (s === undefined) {
    const st = w.stand(p), out = frontNormal(p.footprint);
    s = st && { doors: st.doors.map((d) => ({ at: d.at, out })), steps: st.steps, out };
    c.stands.set(p.id, s);
  }
  return s;
}

/** The roads near p that are not this one, each with its distance and whether this one simply runs on as it. */
function* others(w: World, c: Cache, e: GEdge, p: Vec2, r: number): Generator<{ o: GEdge; d: number; joint: boolean }> {
  for (const o of w.roads.query(around(p, r))) {
    if (o === e) continue;
    const d = toLine(p, o.pts);
    if (d > r) continue;
    const joint = [e.a, e.b].some((id) => (id === o.a || id === o.b) && c.degree.get(id) === 2) && o.cls === e.cls;
    yield { o, d, joint };
  }
}
const nearTrack = (w: World, c: Cache, p: Vec2, tram: number, rail: number, tracks = w.rail): boolean =>
  [...c.trams.query(around(p, tram))].some((t) => toLine(p, t) < tram)
  || [...tracks.query(around(p, rail))].some((r: RailEdge) => !r.tunnel && toLine(p, r.pts) < rail);

/** Whether something slim may stand at p beside road e, at least `inside` from its edge. */
function lampFits(w: World, c: Cache, e: GEdge, p: Vec2, inside = LAMP_IN - 0.05): boolean {
  for (const { o, d } of others(w, c, e, p, 20)) if (d < o.width / 2 + LAMP_ROAD) return false;
  if (toLine(p, e.pts) < e.width / 2 + inside) return false; // inside a bend
  if (nearTrack(w, c, p, 0.7 + LAMP_TRACK, RAIL_TRACK + 1.2 + LAMP_TRACK)) return false;
  for (const r of w.rail.query(around(p, 9))) if (islandsAt(w, r).length) { const q = projectToPolyline(r.pts, p); if (q.dist < RAIL_TRACK + wideBy(w, r, q.s) + 1.2 + LAMP_TRACK) return false; }
  for (const { a, b } of c.ways.query(around(p, LAMP_WAY))) if (toLine(p, [a, b]) < LAMP_WAY) return false;
  for (const q of w.plots.query(around(p, 12))) {
    if (toPolygon(p, q.footprint) < LAMP_WALL) return false;
    const s = standOf(w, c, q);
    if (!s) continue;
    for (const d of s.doors) if (toLine(p, [d.at, { x: d.at.x + d.out.x * 10, y: d.at.y + d.out.y * 10 }]) < LAMP_DOOR) return false;
    for (const f of s.steps) {
      const u = (p.x - f.at.x) * -s.out.y + (p.y - f.at.y) * s.out.x, v = (p.x - f.at.x) * s.out.x + (p.y - f.at.y) * s.out.y;
      if (Math.abs(u) < f.width / 2 + LAMP_STEP && v > -LAMP_STEP && v < f.count * f.tread + LAMP_STEP) return false;
    }
  }
  return true;
}

/** Whether a slim post may stand at p on the pavement of road e. */
export const slimFits = (w: World, e: GEdge, p: Vec2): boolean => lampFits(w, cacheOf(w), e, p);
/** Whether trams run along the middle of the road at p. */
export const tramAlong = (w: World, p: Vec2): boolean => [...cacheOf(w).trams.query(around(p, 0.5))].some((t) => toLine(p, t) < 0.3);

function carFits(w: World, c: Cache, e: GEdge, p: Vec2, along: Vec2, size: { length: number; width: number }): boolean {
  const under = (f: number, r: number): number => w.surface({ x: p.x + along.x * f - along.y * r, y: p.y + along.y * f + along.x * r });
  if (Math.abs(under(1.5, 0) - under(-1.5, 0)) > 3 * CAR_STEEP || Math.abs(under(0, 1) - under(0, -1)) > 2 * CAR_STEEP) return false;
  // all of it on its own side of the carriageway, also round a bend
  for (const [l, a] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
    const q = { x: p.x + along.x * l * size.length / 2 - along.y * a * size.width / 2, y: p.y + along.y * l * size.length / 2 + along.x * a * size.width / 2 };
    const d = toLine(q, e.pts);
    if (d > e.width / 2 - 0.05 || d < e.width / 2 - KERB_GAP - size.width - 0.35) return false;
  }
  for (const { o, d, joint } of others(w, c, e, p, 25)) {
    if (o.meets) continue; // nor do they know a path laid out for the map
    if (d < o.width / 2 + (joint ? CAR_JOINT : o.cls === 'footpath' ? CAR_PATH : CAR_JUNCTION)) return false;
  }
  // cases know the parked cars by the railway as it was generated
  if (nearTrack(w, c, p, CAR_TRAM, CAR_RAIL, w.generated)) return false;
  for (const s of c.stops.query(around(p, CAR_STOP))) if (dist(s, p) < CAR_STOP) return false;
  for (const { a, b } of c.ways.query(around(p, CAR_WAY))) if (toLine(p, [a, b]) < CAR_WAY) return false;
  return true;
}

/** What the building nearest to a point just behind the pavement is, if there is one beside it. */
function beside(w: World, p: Vec2): Plot['type'] | null {
  let best = BESIDE, type: Plot['type'] | null = null, id = '';
  for (const q of w.plots.query(around(p, BESIDE))) {
    const d = toPolygon(p, q.footprint);
    if (d < best || (d === best && q.id < id)) { best = d; type = q.type; id = q.id; }
  }
  return type;
}
/** How likely a space for a car there is to be taken. */
const takenAt = (w: World, p: Vec2): number => { const t = beside(w, p); return t === null ? OPEN : TAKEN[t] ?? OTHER; };

function benchFits(w: World, c: Cache, e: GEdge, p: Vec2, facing: Vec2): boolean {
  const corners = [[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([l, d]) => ({
    x: p.x + (-facing.y * l * BENCH.length + facing.x * d * BENCH.depth) / 2, y: p.y + (facing.x * l * BENCH.length + facing.y * d * BENCH.depth) / 2,
  }));
  if (corners.some((q) => toLine(q, e.pts) < e.width / 2 + 0.1 || !lampFits(w, c, e, q, 0))) return false;
  const z = corners.map((q) => w.surface(q));
  if (Math.max(...z) - Math.min(...z) > BENCH_FALL) return false;
  for (const b of w.city.water) if (corners.some((q) => toPolygon(q, b.polygon) < BENCH_WATER)) return false;
  for (const q of w.plots.query(around(p, 15))) {
    if (corners.some((k) => toPolygon(k, q.footprint) < BENCH_WALL)) return false;
    for (const f of fences(w, q)) if (corners.some((k) => toLine(k, f.pts) < BENCH_WALL)) return false;
  }
  return true;
}

/** What stands along a road or path. Where two roads' bins would share a corner, the first road's stands. */
export function furnitureOf(w: World, e: GEdge): Placed {
  const c = cacheOf(w);
  let out = c.placed.get(e.id);
  if (!out) {
    const own = aloneOf(w, c, e);
    const bins = own.bins.filter((b) => [...w.roads.query(around(b.at, BIN_CORNER + 10))].every((o) => {
      if (o === e || toLine(b.at, o.pts) > w.reach(o) + BIN_CORNER) return true;
      const other = aloneOf(w, c, o);
      return other.lamps.every((l) => dist(l.at, b.at) >= BIN_LAMP) && (o.id > e.id || other.bins.every((q) => dist(q.at, b.at) >= BIN_CORNER));
    }));
    out = { ...own, bins };
    c.placed.set(e.id, out);
  }
  return out;
}

function aloneOf(w: World, c: Cache, e: GEdge): Placed {
  let out = c.alone.get(e.id);
  if (out) return out;
  out = { lamps: [], cars: [], benches: [], bins: [] };
  c.alone.set(e.id, out);
  const total = polylineLength(e.pts), half = e.width / 2;
  const at = (s: number, off: number): { p: Vec2; dir: Vec2 } => {
    const { pt, dir } = pointAtChainage(e.pts, s);
    return { p: { x: pt.x - dir.y * off, y: pt.y + dir.x * off }, dir };
  };

  if (e.bridge) return out;
  if (e.cls === 'footpath') {
    const rng = makeRng(deriveSeed(w.city.seed, `benches:${e.id}`));
    const n = Math.floor(total / BENCH_EVERY + 0.5), first = rng.int(0, 1);
    for (let k = 0; k < n; k++) {
      const side = (k + first) % 2 ? 1 : -1, off = side * (half + BENCH_IN);
      for (const t of BENCH_TRIES) {
        const s = ((k + 0.5) * total) / n + t;
        if (s < 0 || s > total) continue;
        const { p, dir } = at(s, off), facing = { x: dir.y * side, y: -dir.x * side };
        if (!benchFits(w, c, e, p, facing)) continue;
        out.benches.push({ at: p, facing, off });
        break;
      }
    }
    return out;
  }
  if (e.streetId === undefined || (e.cls !== 'local' && e.cls !== 'main')) return out;

  const lights = makeRng(deriveSeed(w.city.seed, `lamps:${e.id}`));
  const n = Math.max(1, Math.round(total / LAMP_EVERY[e.cls])), first = lights.int(0, 1);
  for (let k = 0; k < n; k++) {
    const side = (k + first) % 2 ? 1 : -1, off = side * (half + LAMP_IN);
    for (const t of LAMP_TRIES) {
      const s = ((k + 0.5) * total) / n + t;
      if (s < 0 || s > total) continue;
      const { p, dir } = at(s, off);
      if (!lampFits(w, c, e, p)) continue;
      out.lamps.push({ at: p, toRoad: { x: dir.y * side, y: -dir.x * side }, off, tall: e.cls === 'main' });
      break;
    }
  }

  const bins = out.bins, posts = out.lamps;
  const bin = (s0: number, side: number, tries: number[], shops: boolean): void => {
    const off = side * (half + BIN_IN);
    for (const t of tries) {
      const s = s0 + t;
      if (s < 0 || s > total) continue;
      const { p, dir } = at(s, off);
      if (shops && !SHOPS.has(beside(w, at(s, side * (w.reach(e) + 1)).p)!)) continue;
      if (posts.some((l) => dist(l.at, p) < BIN_LAMP) || bins.some((b) => dist(b.at, p) < BIN_APART) || !lampFits(w, c, e, p)) continue;
      bins.push({ at: p, facing: { x: dir.y * side, y: -dir.x * side }, off });
      return;
    }
  };
  // stops first; one at a junction belongs to the first of its roads
  const mine = [...c.stops.query(bbox(e.pts))].filter((s) => toLine(s, e.pts) < 0.5
    && [...w.roads.query(around(s, 1))].every((o) => o.id >= e.id || o.bridge || (o.cls !== 'local' && o.cls !== 'main') || toLine(s, o.pts) >= 0.5));
  for (const s of mine.sort((a, b) => a.x - b.x || a.y - b.y)) for (const side of [1, -1]) bin(projectToPolyline(e.pts, s).s, side, STOP_TRIES, false);
  const m = Math.floor(total / BIN_EVERY + 0.5);
  for (const side of [1, -1]) for (let k = 0; k < m; k++) bin(((k + (side > 0 ? 0.3 : 0.7)) * total) / m, side, BIN_TRIES, true);

  if (e.cls !== 'local') return out;
  const spaces = Math.floor(total / SPACE), start = (total - spaces * SPACE) / 2;
  for (const side of [1, -1]) for (let k = 0; k < spaces; k++) {
    const rng = makeRng(deriveSeed(w.city.seed, `car:${e.id}:${side}:${k}`));
    const roll = rng.next(), stray = rng.range(-STRAY, STRAY), kind = rng.next(), wrong = rng.next() < WRONG_WAY, colour = COLOURS[rng.int(0, COLOURS.length - 1)];
    const s = start + (k + 0.5) * SPACE + stray;
    if (roll >= takenAt(w, at(s, side * (w.reach(e) + 1)).p)) continue;
    const shape = kind < 0.45 ? 'hatch' : kind < 0.72 ? 'saloon' : kind < 0.92 ? 'estate' : 'van';
    const size = CAR_SIZE[shape], off = side * (half - KERB_GAP - size.width / 2);
    const { p, dir } = at(s, off);
    // y points south, so +off is the driver's right going along the line: traffic on that side comes the other way
    const f = (side > 0) !== wrong ? -1 : 1;
    if (carFits(w, c, e, p, dir, size)) out.cars.push({ id: `${e.id}:${side > 0 ? 1 : 0}:${k}`, at: p, along: { x: dir.x * f, y: dir.y * f }, way: f, off, shape, colour });
  }
  return out;
}
