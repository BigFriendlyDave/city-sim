// Trees and garden fences. Both are properties of a place, never of the viewpoint: a tree of its cell of a world grid and
// a fence of its plot, each worked out when first asked for and kept for the city.
import { dhypot } from '../core/dmath';
import { bbox, dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { islandsAt, spreadAlong, spreadAt } from './islands';
import { deriveSeed, makeRng } from '../core/rng';
import { SpatialGrid } from '../core/spatial';
import type { City, GEdge, OpenSpace, Plot, RailEdge, Street } from '../model/types';
import { frontNormal } from './looks';
import { offsetLine } from './offset';
import type { Offsets } from './offset';
import type { SceneBuilding, SceneFence, SceneTree } from './types';

/** What greenery needs to know of the city, from the scene builder. */
export interface World {
  city: City;
  /** The drawn ground at a point. */
  surface(p: Vec2): number;
  plots: SpatialGrid<Plot>;
  roads: SpatialGrid<GEdge>;
  rail: SpatialGrid<RailEdge>;
  /** The railway as generated: not always as it is laid out. */
  generated: SpatialGrid<RailEdge>;
  /** The outer corners of pavement where one road runs on as another: beyond the reach of either road's line. */
  corners: SpatialGrid<Vec2[]>;
  /** From a road's centre line to the outer edge of its pavement. */
  reach(e: GEdge): number;
  /** A building's doors and steps; null where there is none. */
  stand(p: Plot): (Pick<SceneBuilding, 'doors' | 'entrance' | 'steps'> & { floor: number }) | null;
}

/** Trees: at most one in each cell of this size (m), in this share of cells. */
const CELL = 9, SHARE = 0.55, INSET = 1.5;
const APART = 6, LOWEST = 5, TALLEST = 11, MOST = 250;
/** How far from a playing field's edge its trees stand, inside it (m). */
const FIELD_EDGE = 8;
/** A trunk keeps this clear of buildings, water, tracks, roads, pavements and fences (m). */
const CLEAR = 2;
/** And this clear of the way into a station: its door and the ground before it, or the station on the line. */
const DOORWAY_CLEAR = 3, DOORWAY_AHEAD = 12, STATION_CLEAR = 6;
const HALF_TRACK = { rail: 2.9, tram: 0.7 } as const;

/** A garden fence runs this far behind the pavement. */
const BEHIND = 0.4;
/** Front gardens this deep or more (wall to pavement) have a low wall; from HEDGE_FROM, a hedge or a wall. */
const WALL_FROM = 1, HEDGE_FROM = 2.5;
/** A street's houses keep to its kind of fence this often. */
const AS_THE_STREET = 0.8;
/** A fence's line keeps this clear of roads, pavements, tracks, water and buildings: 0.3 m and a hair. */
const FENCE_CLEAR = 0.31;
const GATE = 1.4, GATE_AT_STATION = 3.4;
/** Half a hedge, and a little: what a fence keeps from the side of a step, and how near it a flight reaches its gate. */
const STEP_CLEAR = 0.35;
/** A door's way out is kept clear of other houses' fences for this far (m). */
const APPROACH = 4;
/** A fence is looked at this often for what is in its way, keeps a point this often, and a shorter run is dropped (m). */
const SAMPLE = 0.25, POINTS_EVERY = 6, SHORTEST = 0.5;
const HOUSES = new Set<Plot['type']>(['terrace', 'semi', 'detached', 'villa']);
/** How far from its own frontage another building's doors and walls can matter to a fence (m). */
const NEIGHBOURS = 12;

interface Doorways { out: Vec2; doors: { at: Vec2 }[]; entrance: Vec2 | null; steps: SceneBuilding['steps'] }
/** A house's fence before anything is cut out of it: its line, and the gates in it. */
interface Line { pts: Vec2[]; kind: SceneFence['kind']; gates: { at: Vec2; half: number }[] }
interface Cache {
  /** The stops and lines it was made with: they come a little after the city, and then it is made anew. */
  transit: City['transit'];
  streets: Map<string, Street>;
  edges: Map<number, GEdge>;
  /** A street's line offset to a side, with the chainage of its vertices. */
  offsets: Map<string, Offsets & { cum: number[] }>;
  doorways: Map<string, Doorways | null>;
  lines: Map<string, Line | null>;
  fences: Map<string, SceneFence[]>;
  spaces: SpatialGrid<OpenSpace>;
  trams: SpatialGrid<[Vec2, Vec2]>;
  /** Ways into stations: a segment to keep clear of, and how far. */
  ways: SpatialGrid<{ a: Vec2; b: Vec2; clear: number }>;
  water: { polygon: Vec2[]; box: BBox }[];
  /** A cell's candidate if it may stand where it fell (its neighbours apart), and the tree the cell has in the end. */
  sites: Map<number, Site | null>;
  trees: Map<number, SceneTree | null>;
}
interface Site extends Omit<SceneTree, 'z'> { rank: number }
const caches = new WeakMap<City, Cache>();

const boxAround = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const inBox = (p: Vec2, b: BBox, r: number): boolean => p.x >= b.minX - r && p.x <= b.maxX + r && p.y >= b.minY - r && p.y <= b.maxY + r;
const toSegment = (p: Vec2, a: Vec2, b: Vec2): number => {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  const ex = p.x - a.x - dx * t, ey = p.y - a.y - dy * t;
  return Math.sqrt(ex * ex + ey * ey);
};
const toLine = (p: Vec2, pts: Vec2[]): number => {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, toSegment(p, pts[i - 1], pts[i]));
  return d;
};
/** Whether p is inside a polygon or within `r` of it. */
const nearPolygon = (p: Vec2, poly: Vec2[], r: number): boolean =>
  pointInPolygon(p, poly) || toSegment(p, poly[poly.length - 1], poly[0]) < r || toLine(p, poly) < r;

function cacheOf(w: World): Cache {
  const city = w.city;
  let c = caches.get(city);
  if (c && c.transit === city.transit) return c;
  const spaces = new SpatialGrid<OpenSpace>(city.size, 100);
  for (const o of city.openSpaces) spaces.insert(o, bbox(o.polygon));
  const trams = new SpatialGrid<[Vec2, Vec2]>(city.size, 100);
  for (const r of city.transit?.routes ?? []) {
    if (r.mode === 'tram') for (let i = 1; i < r.track.length; i++) trams.insert([r.track[i - 1], r.track[i]], bbox([r.track[i - 1], r.track[i]]));
  }
  const ways = new SpatialGrid<{ a: Vec2; b: Vec2; clear: number }>(city.size, 100);
  const way = (a: Vec2, b: Vec2, clear: number): void => ways.insert({ a, b, clear }, bbox([a, b]));
  for (const p of city.plots) {
    const station = p.type === 'station' || p.type === 'underground_entrance';
    if (!station && !p.entrance) continue;
    const out = frontNormal(p.footprint);
    const at = p.entrance ? [p.entrance.door] : (w.stand(p)?.doors ?? []).map((d) => d.at);
    for (const a of at) way(a, { x: a.x + out.x * DOORWAY_AHEAD, y: a.y + out.y * DOORWAY_AHEAD }, DOORWAY_CLEAR);
  }
  for (const n of city.rail.nodes) if (n.station && !n.station.underground) way(n, n, STATION_CLEAR);
  c = {
    transit: city.transit,
    streets: new Map(city.streets.map((s) => [s.id, s])), edges: new Map(city.roads.edges.map((e) => [e.id, e])),
    offsets: new Map(), doorways: new Map(), lines: new Map(), fences: new Map(), spaces, trams, ways,
    water: city.water.map((b) => ({ polygon: b.polygon, box: bbox(b.polygon) })), sites: new Map(), trees: new Map(),
  };
  caches.set(city, c);
  return c;
}

function doorwaysOf(w: World, c: Cache, p: Plot): Doorways | null {
  let d = c.doorways.get(p.id);
  if (d === undefined) {
    const s = w.stand(p);
    d = s && { out: frontNormal(p.footprint), doors: s.doors, entrance: s.entrance?.at ?? null, steps: s.steps };
    c.doorways.set(p.id, d);
  }
  return d;
}

/** The buildings whose own boxes meet `b`: the grid's cells are far bigger. */
function plotsIn(w: World, b: BBox): { plot: Plot; box: BBox }[] {
  const out: { plot: Plot; box: BBox }[] = [];
  for (const plot of w.plots.query(b)) {
    const box = bbox(plot.footprint);
    if (box.minX <= b.maxX && box.maxX >= b.minX && box.minY <= b.maxY && box.maxY >= b.minY) out.push({ plot, box });
  }
  return out;
}

/** The street's line `off` to the side of chainages s0 to s1 (+ is left). Neighbours' pieces meet end to end. */
function beside(c: Cache, st: Street, off: number, s0: number, s1: number): Vec2[] {
  const key = `${st.id}|${off}`;
  let o = c.offsets.get(key);
  if (!o) {
    const cum = [0];
    for (let i = 1; i < st.line.length; i++) cum.push(cum[i - 1] + dist(st.line[i - 1], st.line[i]));
    o = { ...offsetLine(st.line, off), cum };
    c.offsets.set(key, o);
  }
  const { into, out, cum } = o;
  const n = cum.length;
  // a chainage is the point of the offset line square across from it (or the end of its segment, round a bend), so a
  // door's nearest point is in its own plot's piece
  const at = (s: number): Vec2 => {
    let i = 0;
    while (i + 2 < n && cum[i + 1] < s) i++;
    const len = cum[i + 1] - cum[i] || 1;
    const a = st.line[i], dx = (st.line[i + 1].x - a.x) / len, dy = (st.line[i + 1].y - a.y) / len;
    const p = out[i], q = into[i + 1];
    const reach = (q.x - p.x) * dx + (q.y - p.y) * dy;
    const t = Math.max(0, Math.min(reach, s - cum[i] - ((p.x - a.x) * dx + (p.y - a.y) * dy)));
    return { x: p.x + dx * t, y: p.y + dy * t };
  };
  const from = Math.max(0, s0), to = Math.min(cum[n - 1], s1);
  const pts = [at(from)];
  const push = (p: Vec2): void => { if (dist(p, pts[pts.length - 1]) > 1e-6) pts.push(p); };
  for (let v = 1; v + 1 < n; v++) if (cum[v] > from && cum[v] < to) { push(into[v]); push(out[v]); }
  push(at(to));
  return pts;
}

/** A house's fence line and gates; null if it has no fence. */
function lineOf(w: World, c: Cache, p: Plot): Line | null {
  let l = c.lines.get(p.id);
  if (l === undefined) { l = makeLine(w, c, p); c.lines.set(p.id, l); }
  return l;
}

function makeLine(w: World, c: Cache, p: Plot): Line | null {
  const st = HOUSES.has(p.type) ? c.streets.get(p.streetId) : undefined;
  if (!st) return null;
  const mid = pointAtChainage(st.line, (p.s0 + p.s1) / 2).pt;
  // the piece of the street beside the plot, for its width
  let road: GEdge | null = null, best = Infinity;
  for (const id of st.edgeIds) {
    const e = c.edges.get(id)!;
    const d = toLine(mid, e.pts);
    if (d < best) { best = d; road = e; }
  }
  if (!road) return null;
  const reach = w.reach(road);
  const F = p.footprint;
  const gap = toLine({ x: (F[0].x + F[1].x) / 2, y: (F[0].y + F[1].y) / 2 }, st.line) - reach;
  if (gap < WALL_FROM) return null;
  // side +1 is the left of the line as projectToPolyline has it, which is a negative offset
  const pts = beside(c, st, -p.side * (reach + BEHIND), p.s0, p.s1);
  if (pts.length < 2) return null;
  const hedge = makeRng(deriveSeed(w.city.seed, `fence:${st.id}`)).next() < 0.5;
  const own = makeRng(deriveSeed(p.seed ^ deriveSeed(w.city.seed, 'fence'), 'kind')).next() < AS_THE_STREET;
  const kind = gap < HEDGE_FROM || hedge !== own ? 'wall' : 'hedge';

  const d = doorwaysOf(w, c, p);
  const gates: Line['gates'] = [];
  const nearest = (q: Vec2): { at: Vec2; dist: number } => {
    const n = projectToPolyline(pts, q);
    return { at: pointAtChainage(pts, n.s).pt, dist: n.dist };
  };
  if (d) {
    for (const door of d.doors) {
      const g = nearest(door.at);
      const steps = d.steps.find((s) => s.at === door.at);
      const reaches = steps !== undefined && steps.count * steps.tread + STEP_CLEAR >= g.dist;
      gates.push({ at: g.at, half: Math.max(GATE, reaches ? steps.width + 0.2 : 0) / 2 });
    }
    if (d.entrance) gates.push({ at: nearest(d.entrance).at, half: GATE_AT_STATION / 2 });
  }
  return { pts, kind, gates };
}

/** A plot's fence: its line less the gates, and less whatever it may not stand on. */
function fencesOf(w: World, c: Cache, p: Plot): SceneFence[] {
  let out = c.fences.get(p.id);
  if (!out) { out = makeFences(w, c, p); c.fences.set(p.id, out); }
  return out;
}

function makeFences(w: World, c: Cache, p: Plot): SceneFence[] {
  const line = lineOf(w, c, p);
  if (!line) return [];
  const own = bbox(line.pts);
  const wide: BBox = { minX: own.minX - NEIGHBOURS, minY: own.minY - NEIGHBOURS, maxX: own.maxX + NEIGHBOURS, maxY: own.maxY + NEIGHBOURS };

  // what is in the way, first cut down to what comes near this line
  const barred: { a: Vec2; b: Vec2; r: number }[] = [];
  const bar = (a: Vec2, b: Vec2, r: number): void => {
    if (Math.min(a.x, b.x) - r <= own.maxX && Math.max(a.x, b.x) + r >= own.minX && Math.min(a.y, b.y) - r <= own.maxY && Math.max(a.y, b.y) + r >= own.minY) barred.push({ a, b, r });
  };
  const barLine = (pts: Vec2[], r: number): void => { for (let i = 1; i < pts.length; i++) bar(pts[i - 1], pts[i], r); };
  for (const e of w.roads.query(wide)) barLine(e.pts, w.reach(e) + FENCE_CLEAR);
  for (const e of w.rail.query(wide)) if (!e.tunnel) {
    barLine(e.pts, HALF_TRACK.rail + FENCE_CLEAR);
    for (const i of islandsAt(w, e)) for (const s of spreadAlong(i)) { const p = pointAtChainage(e.pts, i.back ? polylineLength(e.pts) - s : s).pt; bar(p, p, HALF_TRACK.rail + spreadAt(i, s) + FENCE_CLEAR + 0.3); }
  }
  for (const [a, b] of c.trams.query(wide)) bar(a, b, HALF_TRACK.tram + FENCE_CLEAR);
  const walls: { poly: Vec2[]; box: BBox }[] = [];
  const steps: { s: Doorways['steps'][number]; out: Vec2 }[] = [];
  const wall = (poly: Vec2[], box: BBox): void => {
    if (box.minX - FENCE_CLEAR <= own.maxX && box.maxX + FENCE_CLEAR >= own.minX && box.minY - FENCE_CLEAR <= own.maxY && box.maxY + FENCE_CLEAR >= own.minY) walls.push({ poly, box });
  };
  for (const { plot: q, box } of plotsIn(w, wide)) {
    const l = q === p ? line : lineOf(w, c, q);
    wall(q.footprint, box);
    // a gate is a gap in every fence that passes it
    for (const g of l?.gates ?? []) bar(g.at, g.at, g.half);
    const d = doorwaysOf(w, c, q);
    if (!d) continue;
    // the way out of a door that has no gate of its own
    if (!l) for (const door of d.doors) bar(door.at, { x: door.at.x + d.out.x * APPROACH, y: door.at.y + d.out.y * APPROACH }, GATE / 2);
    for (const s of d.steps) steps.push({ s, out: d.out });
  }
  for (const q of w.corners.query(wide)) wall(q, bbox(q));
  // water by its edges near here: a whole river is far too long to go round for every look at the line
  const wet: Vec2[][] = [];
  for (const b of c.water) {
    if (b.box.minX > own.maxX || b.box.maxX < own.minX || b.box.minY > own.maxY || b.box.maxY < own.minY) continue;
    const before = barred.length;
    barLine([...b.polygon, b.polygon[0]], FENCE_CLEAR);
    if (barred.length > before) wet.push(b.polygon);
  }

  const clear = (q: Vec2): boolean => {
    for (const o of barred) if (toSegment(q, o.a, o.b) < o.r) return false;
    for (const o of walls) if (inBox(q, o.box, FENCE_CLEAR) && nearPolygon(q, o.poly, FENCE_CLEAR)) return false;
    for (const poly of wet) if (pointInPolygon(q, poly)) return false;
    for (const { s, out } of steps) {
      const u = (q.x - s.at.x) * -out.y + (q.y - s.at.y) * out.x, v = (q.x - s.at.x) * out.x + (q.y - s.at.y) * out.y;
      if (Math.abs(u) <= s.width / 2 + STEP_CLEAR && v >= -STEP_CLEAR && v <= s.count * s.tread + STEP_CLEAR) return false;
    }
    return true;
  };

  const out: SceneFence[] = [];
  let run: { p: Vec2; keep: boolean }[] = [];
  const end = (): void => {
    let long = 0;
    for (let i = 1; i < run.length; i++) long += dist(run[i - 1].p, run[i].p);
    if (long >= SHORTEST) {
      let since = 0;
      const pts = run.filter((s, i) => {
        const keep = i === 0 || i === run.length - 1 || s.keep || ++since === POINTS_EVERY;
        if (keep) since = 0;
        return keep;
      }).map((s) => s.p);
      out.push({ plotId: p.id, kind: line.kind, pts, z: pts.map((q) => w.surface(q)) });
    }
    run = [];
  };
  const see = (q: Vec2, keep: boolean): void => {
    if (clear(q)) run.push({ p: q, keep });
    else end();
  };
  see(line.pts[0], true);
  for (let i = 1; i < line.pts.length; i++) {
    const a = line.pts[i - 1], b = line.pts[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / SAMPLE));
    for (let k = 1; k <= n; k++) see({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n }, k === n);
  }
  end();
  return out;
}

export function fences(w: World, plot: Plot): SceneFence[] {
  return fencesOf(w, cacheOf(w), plot);
}

/** The candidate of a cell, if where it fell is a place for a tree. */
function siteAt(w: World, c: Cache, i: number, j: number): Site | null {
  const key = i * 1e6 + j;
  let s = c.sites.get(key);
  if (s !== undefined) return s;
  const rng = makeRng(deriveSeed(w.city.seed, `tree:${i}:${j}`));
  s = null;
  if (rng.next() < SHARE) {
    const at = { x: i * CELL + rng.range(INSET, CELL - INSET), y: j * CELL + rng.range(INSET, CELL - INSET) };
    const site: Site = { at, height: rng.range(LOWEST, TALLEST), tone: rng.int(0, 2) as 0 | 1 | 2, rank: rng.next() };
    if (roomFor(w, c, at)) s = site;
  }
  c.sites.set(key, s);
  return s;
}

/** Whether a tree may stand at p: on open space, and clear of everything. */
function roomFor(w: World, c: Cache, p: Vec2): boolean {
  const open = [...c.spaces.query(boxAround(p, 0))].some((o) =>
    pointInPolygon(p, o.polygon) && (o.kind !== 'playing_field' || toLine(p, [...o.polygon, o.polygon[0]]) <= FIELD_EDGE));
  if (!open) return false;
  for (const e of w.roads.query(boxAround(p, 40))) if (toLine(p, e.pts) < w.reach(e) + CLEAR) return false;
  for (const q of w.corners.query(boxAround(p, CLEAR))) if (nearPolygon(p, q, CLEAR)) return false;
  for (const e of w.rail.query(boxAround(p, 10))) if (!e.tunnel && toLine(p, e.pts) < HALF_TRACK.rail + CLEAR) return false;
  for (const [a, b] of c.trams.query(boxAround(p, 10))) if (toSegment(p, a, b) < HALF_TRACK.tram + CLEAR) return false;
  for (const q of c.ways.query(boxAround(p, STATION_CLEAR))) if (toSegment(p, q.a, q.b) < q.clear) return false;
  // nor in a cell of the ground that water cuts, where the drawn ground drops away from under it
  const g = 10, gx = Math.floor(p.x / g) * g, gy = Math.floor(p.y / g) * g;
  const corners = [{ x: gx, y: gy }, { x: gx + g, y: gy }, { x: gx, y: gy + g }, { x: gx + g, y: gy + g }];
  for (const b of c.water) {
    if (!inBox(p, b.box, g)) continue;
    if (nearPolygon(p, b.polygon, CLEAR) || corners.some((q) => pointInPolygon(q, b.polygon))) return false;
  }
  for (const { plot: pl } of plotsIn(w, boxAround(p, NEIGHBOURS + 4))) {
    if (nearPolygon(p, pl.footprint, CLEAR)) return false;
    for (const s of doorwaysOf(w, c, pl)?.steps ?? []) if (dist(p, s.at) < s.count * s.tread + s.width + CLEAR) return false;
    for (const f of fencesOf(w, c, pl)) if (toLine(p, f.pts) < CLEAR) return false;
  }
  return true;
}

/** A cell's tree: its site, unless a neighbour of higher rank stands too near. */
function treeAt(w: World, c: Cache, i: number, j: number): SceneTree | null {
  const key = i * 1e6 + j;
  let t = c.trees.get(key);
  if (t !== undefined) return t;
  const s = siteAt(w, c, i, j);
  t = null;
  if (s) {
    let beaten = false;
    for (let di = -1; di <= 1 && !beaten; di++) for (let dj = -1; dj <= 1 && !beaten; dj++) {
      if (!di && !dj) continue;
      const o = siteAt(w, c, i + di, j + dj);
      beaten = o !== null && dist(o.at, s.at) < APART && (o.rank > s.rank || (o.rank === s.rank && (di > 0 || (di === 0 && dj > 0))));
    }
    if (!beaten) t = { at: s.at, z: w.surface(s.at), height: s.height, tone: s.tone };
  }
  c.trees.set(key, t);
  return t;
}

/** The trees within `radius` of a point, the nearest MOST of them. */
export function trees(w: World, centre: Vec2, radius: number): SceneTree[] {
  const c = cacheOf(w);
  const found: { t: SceneTree; d: number }[] = [];
  for (let i = Math.floor((centre.x - radius) / CELL); i <= Math.floor((centre.x + radius) / CELL); i++) {
    for (let j = Math.floor((centre.y - radius) / CELL); j <= Math.floor((centre.y + radius) / CELL); j++) {
      // no tree of a cell this far off is within reach
      if (dhypot((i + 0.5) * CELL - centre.x, (j + 0.5) * CELL - centre.y) > radius + CELL) continue;
      const t = treeAt(w, c, i, j);
      if (!t) continue;
      const d = dist(t.at, centre);
      if (d <= radius) found.push({ t, d });
    }
  }
  const byPlace = (a: SceneTree, b: SceneTree): number => a.at.x - b.at.x || a.at.y - b.at.y;
  found.sort((a, b) => a.d - b.d || byPlace(a.t, b.t));
  return found.slice(0, MOST).map((f) => f.t).sort(byPlace);
}
