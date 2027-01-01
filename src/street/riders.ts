// The people who go by train and tram: out of a door, to the station or the stop, and on board when it has come; and those who
// get off, and go home from there. Each one's way is worked out back from, or on from, the train or tram that they go by, which
// keeps its time: so nobody is left behind, or gets on what is not there.
import { bbox, dist, lerp, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { deriveSeed, makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import type { City, GEdge, RailNode, Stair } from '../model/types';
import { OVER_GRASS, SLOPE_OFF, accessesOf, onto } from './access';
import type { Access, Leg } from './access';
import { overBridge, turnOf } from './bridgeways';
import { platformFor } from './calls';
import { clocksOf } from './clocks';
import { footbridgeOf } from './footbridges';
import { furnitureOf } from './furniture';
import type { World } from './greenery';
import { ROUND, WALL, entranceOf, frontAt, halfWide, hallPoint, laneAt, platformTop, stairAt, walkAt, walkTop, yardOf } from './hall';
import { nearLine } from './near';
import { HALL_PLATFORM, PLATFORM, SLOPE, onPlatform, platformsOf } from './platforms';
import { COPING, STAIR, spanOf, stairPoint } from './sunken';
import { uncut } from './ground';
import { signOf, spansOf, stopPostOf } from './poles';
import { KIND, besideAt, placeOn } from './running';
import type { Service } from './running';
import { trainServices, tramServices } from './services';
import type { SceneFootbridge, ScenePlatform } from './types';
import { FAST, INNER, OPEN, OUTER, SLOW, armsAt, bends, besideRoad, busy, cacheOf, fromPath, laneOf, lasts, levelWith, onLeft, roomBy, toDoor, trailFrom, walkersNear } from './walkers';
import type { Beside, Cache, Doorstep, Now, Stop, Walker, Way } from './walkers';

/** So many at the most get on, and as many off, at one call of a train at a big station or another, or of a tram; and in a shopping street so many times that. */
const RIDERS = { hall: 13, rail: 7, tram: 1.7 } as const;
/** They come so long before it does (s). */
const EARLY = { hall: [10, 210], rail: [15, 260], tram: [10, 200] } as const;
/** They set off to board so long after it has stopped, and are in this long before it goes (s). One that turns round has stood there for a while. */
const ON = { rail: [5, 12], tram: [2, 5] } as const, IN_BY = 1.2, STOOD = 38;
/** Those who get off do so this long after it has stopped (s). */
const OFF = { rail: [1, 9], tram: [0.8, 3.5] } as const;
/** From the middle of a carriage to its doors, and from the middle of a tram to its doors (m). */
const RAIL_DOORS = [-1, 0, 1].flatMap((k) => [-0.2, 0.2].map((d) => (k + d) * KIND.rail.length)), TRAM_DOORS = [-6.6, 0.1, 6.6];
/** How far from the middle of the line one is on a platform when walking along it, waiting, by the doors of a train, and inside that (m). */
const WALK = 4.85, WAIT = [5.65, 5.9] as const, BY_TRAIN = 4.2, INSIDE = 1.85;
/** Where the platforms are back to back people walk between them, this far to either side, and wait by the edges (m). */
const ISLAND = { walk: 0.45, wait: [4.75, 5.2] as const };
/** On an island at the end of a line they wait clear of the posts down its middle. */
const ISLAND_WAIT = [5.55, 5.75] as const;
/** Nobody waits this near to the middle of a board on posts (m). */
const BOARD = 2.3;
/** Who comes into a big station looks at the board this often, for so long (s). */
const READS = 0.6, READING = [4, 15] as const;
/** Half as wide as somebody is, and a little more (m). */
const SHOULDER = 0.35;
/** The doors of a big station, and of a raised one. */
const DOORS = [-6, 0, 6], ENTRANCES = [-3, 0, 3];
/** On the stairs of a raised station, and of a footbridge, people keep so far to the left of the rail in the middle (m). */
const STAIRS = [0.45, 1.35] as const, NARROW = [0.38, 0.66] as const;
/** From a tram stop nobody goes further than this; there they wait this far in from the kerb, and so far from posts and bins (m). */
const TRAM_REACH = 210, KERB = [0.55, 0.8] as const, CLEAR = 0.6;

const around = (p: Vec2, r: number): BBox => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const some = (rng: Rng, [a, b]: readonly [number, number]): number => rng.range(a, b);
const pick = <T>(l: readonly T[], rng: Rng): T => l[Math.floor(rng.next() * l.length)];

/** A train or tram's call: who gets on and off there, by what, and where its doors are. */
interface Call {
  key: string; v: Service; k: number; at: Vec2; kind: keyof typeof RIDERS; most: number; on: boolean; off: boolean;
  /** When it has come and when it goes, from when it set off (s), for those who get on and for those who get off. */
  from: number; till: number; came: number;
  /** How far anybody can be from there, and how long on the way (m, s). */
  reach: number; time: number;
  /** A way from a door to one of the seats, or the same way back. */
  way(rng: Rng, back: boolean, late: boolean): Made | null;
}
/** A way in: its points, the road by each piece, and the heights of those not on a road; at which point they wait, and read a board. */
interface Made { pts: Vec2[]; on: number[]; level: (number | null)[]; door: Doorstep; left: boolean; wait: { i: number; facing: Vec2 }; read?: { i: number; facing: Vec2 } }

/** A call that is looked into when somebody comes as near to it as `near` (m). */
interface Place { at: Vec2; near: number; call?: Call | null; make(): Call | null }
interface Riders { transit: City['transit']; calls: Place[]; people: Map<string, Walker | null>; many: Map<string, { id: string; on: boolean; if: number }[]> }
const caches = new WeakMap<City, Riders>();

/** From the pavement beside a road to a door, or null. */
function fromKerb(w: World, c: Cache, e: GEdge, side: 1 | -1, s: number, back: boolean, late: boolean, rng: Rng): { t: ReturnType<typeof trailFrom>; to: Doorstep; left: boolean } | null {
  if (!roomBy(w, c, e, side)) return null;
  for (let first = rng.next() < 0.5, k = 0; k < 2; k++) {
    const start: Beside = { e, side, ahead: first === (k === 0), s }, left = onLeft(start) !== back, share = left ? rng.range(...INNER) : rng.range(...OUTER);
    const t = trailFrom(besideRoad(e, s, side * laneOf(w, c, e, side, share))), to = toDoor(w, c, t, start, share, rng.range(25, 130), 190, null, late, rng);
    if (to) return { t, to, left };
  }
  return null;
}

const asides = new WeakMap<GEdge, number>();
/** How far to one side of a path people keep: less where a house stands close by it. Some go through the station's own building. */
function asideOn(w: World, e: GEdge): number {
  let out = asides.get(e);
  if (out === undefined) {
    out = e.width / 4;
    const total = polylineLength(e.pts), n = Math.ceil(total / 2);
    for (let k = 0; k <= n; k++) {
      const { pt } = pointAtChainage(e.pts, (k * total) / n);
      for (const q of w.plots.query(around(pt, 1.2))) if (q.type !== 'station') out = Math.min(out, pointInPolygon(pt, q.footprint) ? 0 : Math.max(0, projectToPolyline([...q.footprint, q.footprint[0]], pt).dist - SHOULDER));
    }
    asides.set(e, out);
  }
  return out;
}

/** The way in from a door as far as the end of the path, or the start of one that is made `back` from there. */
function wayIn(w: World, c: Cache, { legs, street }: Access, back: boolean, late: boolean, rng: Rng): Pick<Made, 'pts' | 'on' | 'level' | 'door' | 'left'> | null {
  const from = 'node' in street ? fromPath(w, c, street.node, street.path, !back, late, rng) : fromKerb(w, c, street.edge, street.side, street.s, !back, late, rng);
  if (!from) return null;
  const pts = [...from.t.pts].reverse(), on = [...from.t.on].reverse();
  legs.forEach(({ e, from: a, to: b }, k) => {
    const way = b > a ? 1 : -1, long = Math.abs(b - a), off = (back ? 1 : -1) * way * asideOn(w, e);
    const clear = Math.min(long * 0.4, k > 0 ? 0.8 : 'node' in street ? 0.6 + Math.max(...c.at.get(street.node)!.map((o) => w.reach(o))) : 0.3), s0 = a + way * clear, s1 = b - way * (k + 1 < legs.length ? Math.min(long * 0.4, 0.8) : 0);
    for (const p of [besideRoad(e, s0, off), ...bends(e, s0, s1, off), besideRoad(e, s1, off)]) { pts.push(p); on.push(e.id); }
  });
  return { pts, on, level: pts.map(() => null), door: from.to, left: from.left };
}

/** Towards the track from a platform. */
const toTrack = (f: ScenePlatform, dir: Vec2): Vec2 => ({ x: dir.y * f.side, y: -dir.x * f.side });

/** Where the doors of a train that stands at a platform are, along that; and some places to wait by each. */
function doorsAt(f: ScenePlatform, v: Service, s: number, boards: number[], stairs: [number, number][] = []): { door: number; spots: number[] }[] {
  const long = polylineLength(f.pts);
  return RAIL_DOORS.flatMap((d) => {
    const { at, dir } = placeOn(v, s + d), o = besideAt(v, s + d), pr = projectToPolyline(f.pts, { x: at.x + dir.y * o, y: at.y - dir.x * o });
    if (pr.s < 1.5 || pr.s > long - 1.5) return [];
    const spots = [-3.1, -2.3, -1.5, -0.7, 0.7, 1.5, 2.3, 3.1].map((x) => pr.s + x).filter((x) => x > 1 && x < long - 1 && boards.every((b) => Math.abs(x - b) > BOARD) && stairs.every(([a, b]) => x < a - SHOULDER * 2 || x > b + SHOULDER * 2));
    return spots.length ? [{ door: pr.s, spots }] : [];
  });
}

type Base = Omit<Call, 'way' | 'reach' | 'time' | 'kind' | 'most'>;
const lengthOf = (legs: Leg[]): number => legs.reduce((n, l) => n + Math.abs(l.to - l.from), 0);

/** At a station with a platform beside the line each way. */
function atPlatform(w: World, c: Cache, b: Base, f: ScenePlatform, ways: Access[], all: ScenePlatform[], bridge: SceneFootbridge | null, stairs: Stair[] = []): Call | null {
  const s = b.v.stops[b.k].s, long = polylineLength(f.pts), at = (i: number): number => projectToPolyline(f.pts, f.pts[i]).s;
  const n = f.pts.length, doors = doorsAt(f, b.v, s, [at(Math.floor(n / 2)), at(Math.max(1, Math.round((n - 1) * 0.25)))], [...stairs.map(spanOf), ...(bridge ? turnOf(bridge, f) : [])]);
  if (!doors.length || !ways.length) return null;
  const far = Math.max(...ways.map((a) => lengthOf(a.legs) + (a.over === undefined ? 0 : 200))) + OVER_GRASS + long + 190;
  return {
    ...b, kind: 'rail', most: RIDERS.rail, reach: far, time: far / SLOW + EARLY.rail[1],
    way(rng, back, late) {
      const a = pick(ways, rng), { door, spots } = pick(doors, rng), spot = pick(spots, rng) + rng.range(-0.15, 0.15), m = wayIn(w, c, a, back, late, rng);
      if (!m) return null;
      const add = (p: Vec2, z: number): void => { m.pts.push(p); m.on.push(-1); m.level.push(z); };
      let last = m.pts[m.pts.length - 1];
      const top = a.end ? long : 0, over = a.over === undefined || !bridge ? null : overBridge(w, bridge, all[a.over], f, a.end, WALK, (back ? -1 : 1) * some(rng, NARROW));
      const t = a.stair, up = (x: number, off: number): void => { const o = onto(f, x, off); add(o.at, o.z); }, lane = WALK + rng.range(-0.1, 0.1), goal = back ? door : spot;
      let begin = over ? over.s : top + (a.end ? -1 : 1) * 2.5;
      if (t) {
        // over the landing and down, keeping to the left of whoever comes the other way
        m.level[m.level.length - 1] = uncut(w.city, last);
        const mid = (STAIR.near + STAIR.far) / 2 + (back ? 1 : -1) * (t.end ? 1 : -1) * f.side * 0.3, foot = STAIR.landing + t.run, high = t.top + COPING, on = (x: number, off: number, z: number): void => add(stairPoint(t, x, off), z);
        on(STAIR.landing / 2, STAIR.over, high);
        on(STAIR.landing / 2, mid, high);
        on(STAIR.landing, mid, high);
        on(foot, mid, t.foot);
        begin = t.s + (t.end ? -1 : 1) * (foot + 1);
      } else m.level[m.level.length - 1] = w.surface(last);
      for (const q of a.grass) { const steps = Math.ceil(dist(last, q) / 3); for (let k = 1; k <= steps; k++) { const p = lerp(last, q, k / steps); add(p, w.surface(p)); } last = q; }
      const dir = t || over ? Math.sign(goal - begin) || 1 : a.end ? -1 : 1;
      if (over) for (const q of over.way) add(q.at, q.z);
      else if (!t) up(top, SLOPE_OFF);
      // along it, and round its bends
      if ((goal - begin) * dir > 0) for (let x = begin; (goal - x) * dir > 2; x += dir * 5) up(x, lane);
      const wait = { i: m.pts.length, facing: toTrack(f, pointAtChainage(f.pts, goal).dir) };
      up(goal, back ? lane : some(rng, f.island ? ISLAND_WAIT : WAIT));
      const in0 = door + rng.range(-0.3, 0.3);
      up(in0, BY_TRAIN);
      up(in0, INSIDE);
      return { ...m, wait };
    },
  };
}

/** In a big station: up the slope, or in at the doors and up the stairs, through the front and round the ends of the tracks. */
function inHall(w: World, c: Cache, b: Base, f: ScenePlatform, node: RailNode, access: Access): Call | null {
  const { lanes, side } = node.hall!, m = lanes.length, lane = ((f.number ?? 1) - 1) >> 1, doors = doorsAt(f, b.v, b.v.stops[b.k].s, [19, 57]);
  if (!doors.length) return null;
  const entry = side > 0 ? m : 0, goal = f.side > 0 ? lane + 1 : lane, up = node.hall!.up && entranceOf(w.city, node), front = side * frontAt(m, !!up), wall = side * (halfWide(m) + 2 * WALL), floor = platformTop(w.city, node, 0, side > 0 ? m - 1 : 0);
  const far = lengthOf(access.legs) + 190 + 50 + (2 * HALL_PLATFORM + 30) * (1 + Math.abs(goal - entry)) + (up ? 2 * up.far : 0);
  return {
    ...b, kind: 'hall', most: RIDERS.hall, reach: far, time: far / SLOW + EARLY.hall[1] + READING[1],
    way(rng, back, late) {
      const { door, spots } = pick(doors, rng), spot = pick(spots, rng) + rng.range(-0.15, 0.15), made = wayIn(w, c, access, back, late, rng);
      if (!made) return null;
      let read: Made['read'];
      const at = (x: number, y: number, z: number): void => { made.pts.push(hallPoint(node, x, y)); made.on.push(-1); made.level.push(z); };
      const last = made.pts[made.pts.length - 1], keep = (back ? -1 : 1) * rng.range(0.2, 0.8);
      made.level[made.level.length - 1] = w.surface(last);
      const yard = yardOf(node), gate = hallPoint(node, 0, front + side * yard);
      let x = 0, k = entry;
      const shift = keep * ISLAND.walk, walk = (k: number): number => walkAt(m, k) + (k === 0 || k === m ? shift * 0.3 : shift);
      const step = (x: number, k: number): void => at(x, walk(k), walkTop(w.city, node, x, k));
      /** Whoever comes in may stop to look at the departures, to the left of the middle door. */
      const look = (floor: number, off: readonly [number, number]): void => {
        if (back || rng.next() >= READS) return;
        at(-3 * side + rng.range(-1.1, 1.1), wall + side * some(rng, off), floor);
        read = { i: made.pts.length - 1, facing: { x: node.hall!.along.y * side, y: -node.hall!.along.x * side } };
      };
      if (up) {
        // through the doors and up the stairs, on the left of whoever comes the other way
        const d = pick(ENTRANCES, rng) + keep * 0.7, mid = wall + side * (up.deep / 2 - 0.25), on = mid - up.end * (back ? -1 : 1) * some(rng, STAIRS), turn = up.from + up.rest * up.tread, out = up.end * up.way + keep;
        at(d * 0.5, front + side * yard, w.surface(gate) + 0.04);
        at(d, front + side * 0.3, up.floor);
        at(d, front - side * 0.8, up.floor);
        look(up.floor, [1.9, 3.3]);
        for (const q of [up.from - 0.4, up.from, turn, turn + up.landing, up.top]) at(up.end * q, on, stairAt(up, q));
        at(out, on, floor);
        x = out;
      } else {
        const d = pick(DOORS, rng) + keep, d2 = pick(DOORS, rng) + keep;
        at(d * 0.5, front + side * yard, w.surface(gate) + 0.04);
        at(d, front + side * 2, floor);
        at(d, front - side * 0.8, floor);
        look(floor, [2, 4]);
        at(d2, wall + side * 0.9, floor);
        x = d2;
      }
      const to = (x1: number): void => { const n = Math.max(1, Math.ceil(Math.abs(x1 - x) / 10)); for (let i = 1; i <= n; i++) step(x + ((x1 - x) * i) / n, k); x = x1; };
      step(x, k);
      while (k !== goal) {
        const next = k < goal ? k + 1 : k - 1, end = -lanes[Math.min(k, next)].end * (ROUND + keep * 0.8);
        to(end);
        k = next;
        step(x, k);
      }
      const place = (s: number): number => s - HALL_PLATFORM, outer = goal === 0 || goal === m, on = (s: number, off: number): void => at(place(s), laneAt(m, lane) + f.side * off, platformTop(w.city, node, place(s), lane));
      to(place(back ? door : spot));
      const wait = { i: made.pts.length, facing: toTrack(f, pointAtChainage(f.pts, door).dir) }, in0 = door + rng.range(-0.3, 0.3);
      on(back ? door : spot, back ? 4.6 : some(rng, outer ? WAIT : ISLAND.wait));
      on(in0, BY_TRAIN);
      on(in0, INSIDE);
      return { ...made, wait, ...(read ? { read } : {}) };
    },
  };
}

/** At a tram stop: on the pavement, and over the road to its doors. */
function atStop(w: World, c: Cache, b: Base, stop: { id: string; at: Vec2 }): Call | null {
  const { v, k } = b, doors: { e: GEdge; side: 1 | -1; door: Vec2; s: number; spots: { s: number; off: number }[] }[] = [];
  for (const d of TRAM_DOORS) {
    const s0 = v.stops[k].s + d;
    if (s0 < 0 || s0 > v.along[v.along.length - 1]) continue;
    const { at, dir } = placeOn(v, s0), o = besideAt(v, s0), door = { x: at.x + dir.y * o, y: at.y - dir.x * o };
    const e = [...w.roads.query(around(at, 2))].filter((r) => r.cls !== 'footpath' && r.cls !== 'motorway' && nearLine(r.pts, at, 1)).sort((p, q) => projectToPolyline(p.pts, at).dist - projectToPolyline(q.pts, at).dist || p.id - q.id)[0];
    if (!e) continue;
    const { s } = projectToPolyline(e.pts, at), u = pointAtChainage(e.pts, s).dir, side = u.x * dir.x + u.y * dir.y > 0 ? -1 : 1, total = polylineLength(e.pts);
    if (Math.abs(u.x * dir.x + u.y * dir.y) < 0.9 || !roomBy(w, c, e, side)) continue;
    const near = [...w.roads.query(around(at, 20))].flatMap((r) => { const g = furnitureOf(w, r); return [...g.lamps, ...g.bins, ...g.benches, ...spansOf(w, r).flatMap((x) => x.poles), ...clocksOf(w, r), ...[[r.a, r.pts[0]], [r.b, r.pts[r.pts.length - 1]]].flatMap(([n, p]) => signOf(w, n as number, p as Vec2) ?? [])]; });
    const post = stopPostOf(w, stop), things = [...near, ...(post ? [post] : [])].map((x) => x.at);
    const spots = [-2.4, -1.6, -0.8, 0, 0.8, 1.6, 2.4].map((x) => ({ s: s + x, off: side * (e.width / 2 + KERB[0] + ((x * 10) % 3 ? 0 : KERB[1] - KERB[0])) }))
      .filter((x) => x.s > 4 && x.s < total - 4 && things.every((t) => dist(t, besideRoad(e, x.s, x.off)) > CLEAR));
    if (spots.length) doors.push({ e, side, door, s, spots });
  }
  if (!doors.length) return null;
  const more = Math.max(...doors.map((d) => c.busier.get(d.e.streetId ?? '') ?? 1));
  return {
    ...b, kind: 'tram', most: RIDERS.tram * more, reach: TRAM_REACH, time: TRAM_REACH / SLOW + EARLY.tram[1],
    way(rng, back, late) {
      const { e, side, door, s, spots } = pick(doors, rng), spot = pick(spots, rng), from = fromKerb(w, c, e, side, back ? s : spot.s, !back, late, rng);
      if (!from) return null;
      const pts = [...from.t.pts].reverse(), on = [...from.t.on].reverse(), wait = { i: pts.length, facing: { x: 0, y: 0 } }, at = back ? besideRoad(e, s, spot.off) : besideRoad(e, spot.s, spot.off), face = pointAtChainage(e.pts, spot.s).dir;
      wait.facing = { x: face.y * side, y: -face.x * side };
      pts.push(at, door);
      on.push(e.id, e.id);
      return { pts, on, level: pts.map(() => null), door: from.to, left: from.left, wait };
    },
  };
}

/** So near to a station somebody may be on the way to it: to a big or sunk one, and to another, further than its path is long (m). */
const NEAR = 1300, FURTHER = 560;

/** Every call of a train or tram at which people can get on or off. */
function callsOf(w: World, c: Cache): Place[] {
  const { city } = w, out: Place[] = [], stops = new Map(city.transit!.stops.map((s) => [s.id, s]));
  const nodes = new Map(city.rail.nodes.map((n) => [n.id, n])), { waysTo, accessOf } = accessesOf(w, c);
  const baseOf = (v: Service, k: number, at: Vec2): Base => {
    const { from, till } = v.stops[k], last = v.stops.length - 1;
    return { key: `${v.id}${k}`, v, k, at, on: k < last, off: k > 0, came: from, from: k === 0 && v.begins ? till - STOOD : from, till };
  };
  for (const v of [...trainServices(city), ...tramServices(city)]) {
    const ids = v.way > 0 ? v.route.stopIds : [...v.route.stopIds].reverse();
    ids.forEach((id, k) => {
      const stop = stops.get(id)!;
      if (v.kind === 'tram') { const { at } = placeOn(v, v.stops[k].s); out.push({ at, near: TRAM_REACH, make: () => atStop(w, c, baseOf(v, k, at), stop) }); return; }
      const node = nodes.get(stop.railNode ?? -1);
      if (!node || node.station?.underground) return;
      out.push({ at: node, near: node.hall || node.down ? NEAR : Math.max(0, ...waysTo(node).map((a) => lengthOf(a.legs))) + FURTHER, make: () => {
        const all = platformsOf(w, node.id), f = platformFor(all, v, v.stops[k].s), base = baseOf(v, k, node);
        if (!f) return null;
        if (node.hall) { const [way] = waysTo(node); return way ? inHall(w, c, base, f, node, { ...way, grass: [], end: 0 }) : null; }
        const mine = all.indexOf(f);
        return atPlatform(w, c, base, f, accessOf(node)[mine], all, footbridgeOf(w, node), node.down?.stairs.filter((t) => t.platform === mine));
      } });
    });
  }
  return out;
}

/** One who gets on, or off, the train or tram that set off at `set` (s); null if they find no way. */
function riderOf(w: World, x: Call, id: string, on: boolean, set: number, late: boolean): Walker | null {
  const seed = deriveSeed(w.city.seed, `rider:${id}`), rng = makeRng(seed), pace = rng.range(SLOW, FAST), m = x.way(rng, !on, late), kind = x.v.kind;
  if (!m) return null;
  if (!on) {
    const pts = [...m.pts].reverse(), at = lengths(pts), way: Way = { pts, at, on: [...m.on].reverse(), level: [...m.level].reverse(), length: at[at.length - 1], from: null, to: m.door, wall: m.left ? -1 : 1, stops: [] };
    return { id, seed, start: set + x.came + some(rng, OFF[kind]), pace, way };
  }
  const at = lengths(m.pts), length = at[at.length - 1], stops: Stop[] = [], rest = (length - at[m.wait.i]) / pace;
  if (m.read) stops.push({ at: at[m.read.i], secs: rng.range(...READING), facing: m.read.facing });
  // they board once it has come, and in time; and they have waited since they came
  const go = set + Math.max(x.from + 0.5, Math.min(x.from + some(rng, ON[kind]) + (x.k === 0 && x.v.begins ? rng.range(0, 15) : 0), x.till - IN_BY - rest)), early = EARLY[x.kind], secs = go - (set + x.from) + rng.range(early[0], early[1]);
  stops.push({ at: at[m.wait.i], secs, facing: m.wait.facing });
  const way: Way = { pts: m.pts, at, on: m.on, level: m.level, length, from: m.door, to: null, wall: m.left ? -1 : 1, stops };
  return { id, seed, start: go - at[m.wait.i] / pace - stops.reduce((n, s) => n + s.secs, 0), pace, way };
}
const lengths = (pts: Vec2[]): number[] => { const at = [0]; for (let i = 1; i < pts.length; i++) at.push(at[i - 1] + dist(pts[i - 1], pts[i])); return at; };

/** What was worked out for more people than this is let go. */
const KEEP = 20_000;
/** Those on their way to or from a train or tram who may be within `r` of a point, in the order of their ids. */
export function ridersNear(w: World, at: Vec2, r: number, { t, minute, runs }: Now): Walker[] {
  if (!w.city.transit) return []; // it comes a little after the city does
  let all = caches.get(w.city);
  if (!all || all.transit !== w.city.transit) { all = { transit: w.city.transit, calls: callsOf(w, cacheOf(w)), people: new Map(), many: new Map() }; caches.set(w.city, all); }
  const { calls, people, many } = all, out: Walker[] = [];
  if (people.size > KEEP) people.clear();
  if (many.size > KEEP) many.clear();
  for (const place of calls) {
    if (dist(place.at, at) > r + place.near) continue;
    if (place.call === undefined) place.call = place.make();
    const x = place.call;
    if (!x || dist(x.at, at) > r + x.reach) continue;
    const { v } = x;
    // number n sets off at phase + n * every
    for (let n = Math.ceil((t - x.time - x.till - v.phase) / v.every); v.phase + n * v.every + x.from <= t + x.time; n++) {
      const set = v.phase + n * v.every, key = `${x.key}#${n}`, then = runs ? minute - (t - set - x.came) / 60 : minute, day = ((then % 1440) + 1440) % 1440, much = busy('ride', day), late = day < OPEN[0] || day >= OPEN[1];
      let l = many.get(key);
      if (!l) {
        const rng = makeRng(deriveSeed(w.city.seed, `riders:${key}`));
        l = [];
        for (const on of [true, false]) if (on ? x.on : x.off) for (let left = x.most, i = 0; rng.next() < left; left--, i++) l.push({ id: `${key}${on ? '+' : '-'}${i}`, on, if: rng.next() });
        many.set(key, l);
      }
      for (const q of l) {
        if (q.if >= much || (q.on ? t > set + x.till : t < set + x.came)) continue;
        const id = late ? `${q.id}:late` : q.id;
        let p = people.get(id);
        if (p === undefined) { p = riderOf(w, x, id, q.on, set, late); people.set(id, p); }
        if (p && p.start <= t && t - p.start < lasts(p)) out.push(p);
      }
    }
  }
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** Everybody out at a time who may be within `r` of a point. */
export const everyoneNear = (w: World, at: Vec2, r: number, now: Now): Walker[] => [...walkersNear(w, at, r, now), ...ridersNear(w, at, r, now)];
