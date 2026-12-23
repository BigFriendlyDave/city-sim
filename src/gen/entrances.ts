import { dcos, dsin } from '../core/dmath';
import { convexOverlap, dist, projectToPolyline, segIntersect } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { fnv1a32 } from '../core/hash';
import { deriveSeed, makeRng } from '../core/rng';
import { SpatialGrid } from '../core/spatial';
import type { Plot, Street, TransitStop } from '../model/types';
import { buildWalkGraph, walkFrom } from '../transit/walk';
import type { WalkGraph } from '../transit/walk';
import { stationName } from './business';
import type { Pipeline } from './city';
import { Line, polyBox, polyQuadOverlap, quadBox, quadCentre, quadSegDist2, segDist2 } from './plotgeom';
import type { Box } from './plotgeom';
import { ABUTMENT, MAX_SLOPE, RCELL, RIVER_CLEAR, RIVER_PARK_BODY, SPEC } from './plotspec';
import { slopeAt } from './terrain';
import { INTERCHANGE_M } from './transit';
import { railRoutes } from './transit/rail';
import { planUnderground } from './transit/underground';
import type { UndergroundPlan } from './transit/underground';
import { TENEMENT_CLOSE_W, tenementDoors } from './units';

// Street entrances for the underground stations (subway stops and low-level rail stations). The subway is planned on
// the city as the transfers stage left it, then each station takes one plot close to its platform: the ground floor of
// a tenement or a shop with flats, else a small building of its own on free frontage, a gap site or car park, or a
// house plot. Its road node becomes the walkable node by the new door. No homes, businesses or residents exist yet.

/** Reach (m) from platform to door, tried in turn; then open ground within the last of these, then either out to LAST_REACH. Not scaled by size. */
const REACHES = [60, 120];
const LAST_REACH = 250;
/** Chainage step (m) of the free-frontage search. */
const STEP = 4;
/** Bearings tried around a platform for a free-standing building. */
const TURNS = 16;
const TAU = 6.283185307179586;
/** Road segments are looked for this far beyond a footprint: the widest half-width plus slack (m). */
const ROAD_HALF_MAX = 13;

/** A station to be given an entrance: its platform position and the road node it is entered from so far. */
export interface Station { stop: string; line: 'subway' | 'rail'; name: string; at: Vec2; node: number }
/** A possible entrance: how far its door is from the platform, a total order within that, and how to claim it. */
interface Candidate { d: number; key: string; q: Vec2[]; door: Vec2; fits: () => boolean; claim: () => void }

const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const boxesMeet = (a: Box, b: Box): boolean => a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

/** The tests a footprint and a door must pass, against the city as it stands. */
class Ground {
  private readonly grid: SpatialGrid<number>;
  private readonly surfaceRail: [Vec2, Vec2][] = [];
  private readonly open: { poly: Vec2[]; box: Box }[];
  private readonly riverSegs: [Vec2, Vec2][] = [];
  readonly ids = new Set<string>();

  /** Indexes only the plots that can matter: those within a few hundred metres of a platform. */
  constructor(private readonly p: Pipeline, stations: Station[]) {
    this.grid = new SpatialGrid<number>(p.size, 50);
    const CELL = 500;
    const near = new Set<number>();
    for (const s of stations) {
      const i = Math.floor(s.at.x / CELL), j = Math.floor(s.at.y / CELL);
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) near.add((j + b) * 100000 + i + a);
    }
    p.plots.forEach((pl, k) => {
      this.ids.add(pl.id);
      const f = pl.footprint[0];
      if (near.has(Math.floor(f.y / CELL) * 100000 + Math.floor(f.x / CELL))) this.add(k);
    });
    for (const e of p.rail.edges) {
      if (e.tunnel) continue;
      for (let i = 1; i < e.pts.length; i++) this.surfaceRail.push([e.pts[i - 1], e.pts[i]]);
    }
    this.open = p.openSpaces.map((o) => ({ poly: o.polygon, box: polyBox(o.polygon) }));
    const river = p.w.bodies.find((b) => b.id === RIVER_PARK_BODY);
    if (river) for (let i = 1; i < river.centreline.length; i++) this.riverSegs.push([river.centreline[i - 1], river.centreline[i]]);
  }

  add(k: number): void {
    this.grid.insert(k, polyBox(this.p.plots[k].footprint));
  }

  /** Indices of the indexed plots whose cells meet the box, ascending. */
  plotsIn(box: Box): number[] {
    return this.grid.query(box);
  }

  claimId(base: string): string {
    let id = base;
    for (let k = 2; this.ids.has(id); k++) id = `${base}#${k}`;
    this.ids.add(id);
    return id;
  }

  /** The straight line from the platform to the door crosses no water and no surface track. */
  sameSide(at: Vec2, door: Vec2): boolean {
    return !this.p.w.segmentWet(at, door) && !this.crossesTrack(at, door);
  }

  /** The straight line a-b crosses surface track (bridges included, tunnels not). */
  crossesTrack(a: Vec2, b: Vec2): boolean {
    return this.surfaceRail.some(([c, d]) => segIntersect(a, b, c, d) !== null);
  }

  /**
   * The footprint is in the map and meets no road, other plot, water, rail corridor or open space, nor (unless
   * `riverside` is false) the clearance beside the riverside-park tributary.
   */
  clear(q: Vec2[], self?: Plot, riverside = true): boolean {
    const { p } = this;
    if (q.some((v) => !(v.x >= 0 && v.y >= 0 && v.x < p.size && v.y < p.size))) return false;
    const box = quadBox(q);
    for (const k of this.grid.query(box)) {
      const o = p.plots[k];
      if (o !== self && boxesMeet(box, polyBox(o.footprint)) && convexOverlap(q, o.footprint)) return false;
    }
    const wide = { minX: box.minX - ROAD_HALF_MAX, minY: box.minY - ROAD_HALF_MAX, maxX: box.maxX + ROAD_HALF_MAX, maxY: box.maxY + ROAD_HALF_MAX };
    for (const id of p.g.edgesIn(wide)) {
      const e = p.g.edges[id];
      const lim = e.width / 2 + 0.3;
      for (let i = 1; i < e.pts.length; i++) if (quadSegDist2(q, e.pts[i - 1].x, e.pts[i - 1].y, e.pts[i].x, e.pts[i].y) < lim * lim) return false;
    }
    for (let j = Math.floor(box.minY / RCELL); j * RCELL <= box.maxY; j++) {
      for (let i = Math.floor(box.minX / RCELL); i * RCELL <= box.maxX; i++) {
        const x = i * RCELL, y = j * RCELL, cx = x + RCELL / 2, cy = y + RCELL / 2;
        if (!p.w.isWater(cx, cy) && !p.rail.corridor(cx, cy)) continue;
        if (convexOverlap(q, [{ x, y }, { x: x + RCELL, y }, { x: x + RCELL, y: y + RCELL }, { x, y: y + RCELL }])) return false;
      }
    }
    if (this.open.some((o) => boxesMeet(box, o.box) && polyQuadOverlap(o.poly, q))) return false;
    if (!riverside) return true;
    const r2 = RIVER_CLEAR * RIVER_CLEAR;
    return !this.riverSegs.some(([a, b]) => quadSegDist2(q, a.x, a.y, b.x, b.y) < r2);
  }

  /** No bridge of this street within an abutment's length of the point. */
  offBridge(st: Street, at: Vec2): boolean {
    for (const id of this.p.g.edgesIn({ minX: at.x - ABUTMENT, minY: at.y - ABUTMENT, maxX: at.x + ABUTMENT, maxY: at.y + ABUTMENT })) {
      const e = this.p.g.edges[id];
      if (!e.bridge || e.streetId !== st.id) continue;
      for (let i = 1; i < e.pts.length; i++) {
        if (segDist2(at.x, at.y, e.pts[i - 1].x, e.pts[i - 1].y, e.pts[i].x, e.pts[i].y) < ABUTMENT * ABUTMENT) return false;
      }
    }
    return true;
  }
}

/** A w x d footprint centred on c with its front edge (corners 0 and 1) towards `from`, and the door there. */
function facing(c: Vec2, from: Vec2, w: number, d: number): { q: Vec2[]; door: Vec2 } {
  const l = dist(from, c);
  const nx = l === 0 ? 0 : (c.x - from.x) / l, ny = l === 0 ? 1 : (c.y - from.y) / l;
  const door = { x: c.x - (nx * d) / 2, y: c.y - (ny * d) / 2 };
  const hx = (-ny * w) / 2, hy = (nx * w) / 2;
  const q = [
    { x: door.x - hx, y: door.y - hy }, { x: door.x + hx, y: door.y + hy },
    { x: door.x + hx + nx * d, y: door.y + hy + ny * d }, { x: door.x - hx + nx * d, y: door.y - hy + ny * d },
  ];
  return { q, door };
}

/** Finds and claims the plot for one station. */
export class Siter {
  private readonly ground: Ground;
  private readonly streets: { st: Street; line: Line; box: Box; width: number }[];
  private readonly salt: number;

  constructor(private readonly seed: number, private readonly p: Pipeline, stations: Station[]) {
    this.ground = new Ground(p, stations);
    this.salt = deriveSeed(seed, 'entrances');
    this.streets = p.streets
      .filter((s) => s.cls !== 'motorway' && s.cls !== 'footpath' && s.edgeIds.length > 0 && s.line.length >= 2)
      .map((st) => ({ st, line: new Line(st.line), box: polyBox(st.line), width: p.g.edges[st.edgeIds[0]].width }));
  }

  /** The entrance for a station: the first kind with a candidate at each reach, the nearest of that kind. */
  site(s: Station): Plot {
    const dims = makeRng((this.salt ^ fnv1a32(s.stop)) >>> 0);
    const sp = SPEC.underground_entrance;
    const w = dims.range(sp.w[0], sp.w[1]), d = dims.range(sp.d[0], sp.d[1]), sb = dims.range(sp.sb[0], sp.sb[1]);
    let chosen: Plot | undefined;
    const done = (pl: Plot, door: Vec2): void => {
      pl.entrance = { stop: s.stop, line: s.line, door };
      chosen = pl;
    };
    const kinds: ((reach: number) => Candidate[])[] = [
      (reach) => this.hosts(s, reach, done),
      (reach) => this.frontage(s, reach, w, d, sb, done),
      (reach) => this.conversions(s, reach, w, d, ['gap_site', 'car_park'], done),
      (reach) => this.conversions(s, reach, w, d, ['villa', 'detached'], done),
    ];
    const tries: (() => Candidate[])[] = [];
    for (const reach of REACHES) for (const kind of kinds) tries.push(() => kind(reach));
    // no street near, or track between: a building on open ground by the platform beats a street far from it
    tries.push(() => this.freeStanding(s, REACHES[REACHES.length - 1], w, d, done));
    tries.push(() => this.frontage(s, LAST_REACH, w, d, sb, done));
    tries.push(() => this.freeStanding(s, LAST_REACH, w, d, done));
    for (const list of tries) {
      const cands = list().sort((a, b) => a.d - b.d || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      for (const c of cands) {
        if (!this.ground.sameSide(s.at, c.door) || !c.fits()) continue;
        c.claim();
        return chosen!;
      }
    }
    if (this.anyGround(s, sp.w[0], sp.d[0], done)) return chosen!;
    // unreachable unless the whole map has no 10 x 8 m of free dry ground
    throw new Error(`no entrance for station ${s.stop} (seed ${this.seed}, size ${this.p.size})`);
  }

  /** The straight line a-b crosses surface track. */
  crossesTrack(a: Vec2, b: Vec2): boolean {
    return this.ground.crossesTrack(a, b);
  }

  private nearPlots(at: Vec2, reach: number): Plot[] {
    // a plot's door can be within reach while its far side is not: the box query takes any overlap
    return this.ground.plotsIn({ minX: at.x - reach, minY: at.y - reach, maxX: at.x + reach, maxY: at.y + reach })
      .map((k) => this.p.plots[k]).filter((pl) => !pl.entrance);
  }

  /** Tenements and shops with flats: the station takes the ground floor (flat 0/1, or the shop). */
  private hosts(s: Station, reach: number, done: (pl: Plot, door: Vec2) => void): Candidate[] {
    const out: Candidate[] = [];
    for (const pl of this.nearPlots(s.at, reach)) {
      if ((pl.type !== 'tenement' && pl.type !== 'shop_with_flats') || pl.address.number === undefined) continue;
      const f = pl.footprint;
      let t = 0.5;
      if (pl.type === 'tenement') {
        const W = dist(f[0], f[1]);
        t = (tenementDoors(this.seed, pl) === 2 ? (W - TENEMENT_CLOSE_W) / 4 : W / 6) / W;
      }
      const door = lerp(f[0], f[1], t);
      const d = dist(door, s.at);
      if (d > reach) continue;
      out.push({ d, key: pl.id, q: f, door, fits: () => true, claim: () => { pl.address.name = s.name; done(pl, door); } });
    }
    return out;
  }

  /** A vacant or house plot rebuilt as the station, on its old street edge and inside its old footprint. */
  private conversions(
    s: Station, reach: number, w: number, d: number, types: Plot['type'][], done: (pl: Plot, door: Vec2) => void,
  ): Candidate[] {
    const out: Candidate[] = [];
    const sp = SPEC.underground_entrance;
    for (const pl of this.nearPlots(s.at, reach)) {
      if (!types.includes(pl.type)) continue;
      const [a, b, , e] = pl.footprint;
      const W = dist(a, b), D = dist(a, e);
      if (W < sp.w[0] || D < sp.d[0]) continue;
      const wide = Math.min(w, W), deep = Math.min(d, D);
      const back = { x: ((e.x - a.x) / D) * deep, y: ((e.y - a.y) / D) * deep };
      // the middle of the old frontage, else one end of it (a footpath may run through the middle)
      [(W - wide) / 2, 0, W - wide].forEach((off, i) => {
        const f0 = lerp(a, b, off / W), f1 = lerp(a, b, (off + wide) / W);
        const q = [f0, f1, { x: f1.x + back.x, y: f1.y + back.y }, { x: f0.x + back.x, y: f0.y + back.y }];
        const door = lerp(f0, f1, 0.5);
        const dd = dist(door, s.at);
        if (dd > reach) return;
        out.push({
          d: dd, key: `${pl.id}|${i}`, q, door,
          fits: () => this.ground.clear(q, pl),
          claim: () => {
            const span = pl.s1 - pl.s0;
            pl.s1 = pl.s0 + (span * (off + wide)) / W;
            pl.s0 += (span * off) / W;
            pl.id = this.ground.claimId(`${pl.streetId}|${s.name}|${pl.side}`);
            pl.type = 'underground_entrance';
            pl.footprint = q;
            pl.address = { street: pl.address.street, name: s.name };
            pl.dwellings = 0;
            pl.businessUnits = 0;
            done(pl, door);
          },
        });
      });
    }
    return out;
  }

  /** New buildings on unoccupied frontage, either side of any street within reach. */
  private frontage(
    s: Station, reach: number, w: number, d: number, sb: number, done: (pl: Plot, door: Vec2) => void,
  ): Candidate[] {
    const out: Candidate[] = [];
    const fr = [0, 0, 0, 0];
    const around = { minX: s.at.x - reach - 30, minY: s.at.y - reach - 30, maxX: s.at.x + reach + 30, maxY: s.at.y + reach + 30 };
    for (const { st, line, box, width } of this.streets) {
      if (box.maxX < around.minX || box.minX > around.maxX || box.maxY < around.minY || box.minY > around.maxY) continue;
      const off = width / 2 + sb;
      for (let k = Math.ceil(w / 2 / STEP); k * STEP <= line.length - w / 2; k++) {
        const sm = k * STEP;
        line.frame(sm, fr);
        const [px, py, tx, ty] = fr;
        if (Math.abs(px - s.at.x) > reach + off || Math.abs(py - s.at.y) > reach + off) continue;
        for (const sd of [1, -1] as const) {
          const nx = sd === 1 ? ty : -ty, ny = sd === 1 ? -tx : tx;
          const door = { x: px + nx * off, y: py + ny * off };
          const dd = dist(door, s.at);
          if (dd > reach) continue;
          const hx = (tx * w) / 2, hy = (ty * w) / 2;
          const q = [
            { x: door.x - hx, y: door.y - hy }, { x: door.x + hx, y: door.y + hy },
            { x: door.x + hx + nx * d, y: door.y + hy + ny * d }, { x: door.x - hx + nx * d, y: door.y - hy + ny * d },
          ];
          const s0 = sm - w / 2, s1 = sm + w / 2;
          out.push({
            d: dd, key: `${st.id}|${sd}|${String(k).padStart(6, '0')}`, q, door,
            fits: () => this.freeFrontage(st, sd, s0, s1, q, { x: px, y: py }),
            claim: () => done(this.build(s, st, sd, s0, s1, q), door),
          });
        }
      }
    }
    return out;
  }

  /**
   * As surface stations fall back: a building on open ground by the platform, its front towards the station's old road
   * node and addressed to the nearest street.
   */
  private freeStanding(s: Station, reach: number, w: number, d: number, done: (pl: Plot, door: Vec2) => void): Candidate[] {
    const out: Candidate[] = [];
    const from = this.p.g.nodes[s.node];
    for (let r = 0; r <= reach; r += STEP) {
      for (let k = 0; k < (r === 0 ? 1 : TURNS); k++) {
        const a = (k * TAU) / TURNS;
        const c = { x: s.at.x + dcos(a) * r, y: s.at.y + dsin(a) * r };
        const { q, door } = facing(c, from, w, d);
        const dd = dist(door, s.at);
        if (dd > reach) continue;
        out.push({
          d: dd, key: `${String(r).padStart(4, '0')}|${String(k).padStart(2, '0')}`, q, door,
          fits: () => this.p.districtAt(c.x, c.y) >= 0 && this.ground.clear(q),
          claim: () => done(this.beside(s, c, w, q), door),
        });
      }
    }
    return out;
  }

  /**
   * The very last step, so that no station is left without an entrance (a platform hemmed in by track and water). A
   * building of the smallest size on the nearest ground meeting no plot, road, rail corridor, water or open space;
   * only the softer rules give way, in turn: the district and riverside rules; then track between platform and door;
   * then the 250 m limit; then water between them (the tunnel passing under it).
   */
  private anyGround(s: Station, w: number, d: number, done: (pl: Plot, door: Vec2) => void): boolean {
    const map = this.p.size * 1.5;
    const passes: { reach: number; overTrack: boolean; overWater: boolean }[] = [
      { reach: LAST_REACH, overTrack: false, overWater: false },
      { reach: LAST_REACH, overTrack: true, overWater: false },
      { reach: map, overTrack: true, overWater: false },
      { reach: map, overTrack: true, overWater: true },
    ];
    const from = this.p.g.nodes[s.node];
    for (const pass of passes) {
      // ring by ring outwards, with bearings no more than about 8 m apart
      for (let r = 0; r <= pass.reach; r += STEP) {
        const turns = Math.max(TURNS, Math.ceil((TAU * r) / 8));
        const ring = Array.from({ length: r === 0 ? 1 : turns }, (_, k) => {
          const a = (k * TAU) / turns;
          const c = { x: s.at.x + dcos(a) * r, y: s.at.y + dsin(a) * r };
          const { q, door } = facing(c, from, w, d);
          return { k, c, q, door, d: dist(door, s.at) };
        }).sort((a, b) => a.d - b.d || a.k - b.k);
        for (const c of ring) {
          if (c.d > pass.reach) continue;
          if (!pass.overWater && this.p.w.segmentWet(s.at, c.door)) continue;
          if (!pass.overTrack && this.ground.crossesTrack(s.at, c.door)) continue;
          if (!this.ground.clear(c.q, undefined, false)) continue;
          done(this.beside(s, c.c, w, c.q), c.door);
          return true;
        }
      }
    }
    return false;
  }

  /** A free-standing building, attached to the nearest street for its address. */
  private beside(s: Station, c: Vec2, w: number, q: Vec2[]): Plot {
    let best: { st: Street; s: number; side: 1 | -1; d: number } | null = null;
    for (const { st } of this.streets) {
      const pr = projectToPolyline(st.line, c);
      if (!best || pr.dist < best.d) best = { st, s: pr.s, side: pr.side, d: pr.dist };
    }
    return this.build(s, best!.st, best!.side, Math.max(0, best!.s - w / 2), best!.s + w / 2, q);
  }

  private freeFrontage(st: Street, sd: 1 | -1, s0: number, s1: number, q: Vec2[], onStreet: Vec2): boolean {
    const c = quadCentre(q);
    if (this.p.districtAt(c.x, c.y) < 0 || slopeAt(this.p.t, c.x, c.y) > MAX_SLOPE) return false;
    // nobody else's frontage: no plot on this side of the street over the same chainage
    const reach = 250;
    const taken = this.ground.plotsIn({ minX: c.x - reach, minY: c.y - reach, maxX: c.x + reach, maxY: c.y + reach })
      .some((k) => { const o = this.p.plots[k]; return o.streetId === st.id && o.side === sd && o.s0 < s1 && o.s1 > s0; });
    return !taken && this.ground.offBridge(st, onStreet) && this.ground.clear(q);
  }

  /** The district at c, or the street's where c lies outside every district. */
  private districtOf(c: Vec2, st: Street): number {
    const id = this.p.districtAt(c.x, c.y);
    return id >= 0 ? id : st.districtId;
  }

  private build(s: Station, st: Street, sd: 1 | -1, s0: number, s1: number, q: Vec2[]): Plot {
    const c = quadCentre(q);
    const stem = fnv1a32(st.id, deriveSeed(this.seed, 'plots'));
    const plot: Plot = {
      id: this.ground.claimId(`${st.id}|${s.name}|${sd}`), streetId: st.id, side: sd, s0, s1, footprint: q,
      districtId: this.districtOf(c, st), type: 'underground_entrance', address: { street: st.name, name: s.name },
      dwellings: 0, businessUnits: 0, seed: fnv1a32(`${Math.round(s0 * 10)}|${sd}`, stem),
    };
    this.ground.add(this.p.plots.push(plot) - 1);
    return plot;
  }
}

/** Which connected piece of the walking network each road node is in (-1: no walkable road). */
function walkComponents(g: WalkGraph): Int32Array {
  const comp = new Int32Array(g.n).fill(-1);
  for (let i = 0; i < g.n; i++) {
    if (comp[i] >= 0 || g.adjStart[i] === g.adjStart[i + 1]) continue;
    const stack = [i];
    comp[i] = i;
    while (stack.length) {
      const u = stack.pop()!;
      for (let k = g.adjStart[u]; k < g.adjStart[u + 1]; k++) if (comp[g.adj[k]] < 0) { comp[g.adj[k]] = i; stack.push(g.adj[k]); }
    }
  }
  return comp;
}

/**
 * Give every underground station an entrance plot and move its road node to the door. Changes `p.plots` and the
 * low-level `p.transfers`; returns the subway plan, its stops entered from their new nodes. `p.plannedEntrances` keeps
 * the old nodes, which the tram and bus planners still read, so their stops do not move.
 */
export function buildEntrances(seed: number, p: Pipeline): UndergroundPlan {
  // the subway is planned before anything moves: stations and routes stay where the transfers stage put them
  const railStops = railRoutes(p.rail, p.transfers).stops;
  const plan = planUnderground(seed, p, railStops);
  const planned = new Map<string, number>();
  for (const s of [...railStops, ...plan.stops]) planned.set(s.id, s.entrance);
  p.plannedEntrances = planned;

  const low: Station[] = [];
  for (const n of p.rail.nodes) {
    if (!n.station?.underground) continue;
    const node = planned.get(`r${n.id}`)!;
    low.push({ stop: `r${n.id}`, line: 'rail', name: stationName(n.station.name), at: { x: n.x, y: n.y }, node });
  }
  const subway: Station[] = plan.stops.map((s) => ({ stop: s.id, line: 'subway', name: `${s.name} subway station`, at: s.at, node: s.entrance }));
  const stations = [...low, ...subway];
  const siter = new Siter(seed, p, stations);
  const wg = buildWalkGraph(p.g);
  const comp = walkComponents(wg);

  /**
   * The walkable node nearest the door that the old node can walk to, with no water between it and the door or platform
   * and no surface track between it and the door.
   */
  const nodeByDoor = (door: Vec2, { node: old, at }: Station): number => {
    const reg = p.w.region(at);
    const open = (n: Vec2): boolean => p.w.region(n) === reg && !p.w.segmentWet(at, n) && !p.w.segmentWet(door, n) && !siter.crossesTrack(door, n);
    for (const r of [60, 150, 400]) {
      const near = p.g.nodesNear(door, r).filter((id) => comp[id] === comp[old])
        .sort((a, b) => dist(p.g.nodes[a], door) - dist(p.g.nodes[b], door) || a - b);
      for (const id of near) if (open(p.g.nodes[id])) return id;
    }
    return old;
  };
  /** Where the station is entered from now: the node by the door, unless an interchange it had would be lost. */
  const moved = (door: Vec2, s: Station, partners: TransitStop[], nodeOf: (x: TransitStop) => number): number => {
    const old = s.node;
    const node = nodeByDoor(door, s);
    if (node === old || !partners.length) return node;
    const reach = walkFrom(wg, node, INTERCHANGE_M);
    return partners.every((s) => reach.has(nodeOf(s))) ? node : old;
  };
  const within = (from: number, others: TransitStop[]): TransitStop[] => {
    const reach = walkFrom(wg, from, INTERCHANGE_M);
    return others.filter((s) => reach.has(planned.get(s.id)!));
  };

  // low-level stations first: they cannot move along a line, as a subway site could
  const current = new Map(planned);
  for (const s of low) {
    const door = siter.site(s).entrance!.door;
    const railNode = +s.stop.slice(1);
    const t = p.transfers.find((x) => x.kind === 'station_entrance' && x.railNode === railNode);
    if (!t) continue;
    const others = [...railStops, ...plan.stops].filter((x) => x.id !== s.stop);
    t.roadNode = moved(door, s, within(s.node, others), (x) => current.get(x.id)!);
    current.set(s.stop, t.roadNode);
  }
  subway.forEach((s, i) => {
    const door = siter.site(s).entrance!.door;
    const stop = plan.stops[i];
    stop.entrance = moved(door, s, within(s.node, railStops), (x) => current.get(x.id)!);
  });
  return plan;
}
