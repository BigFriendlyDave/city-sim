// The building of a station whose lines all end there (street/termini.ts): an arched roof on two long walls, a station
// front on the street side, and the floor that joins its platforms round the ends of the tracks. In its own directions:
// x along the tracks and y across them, from its middle.
import type { Vec2 } from '../core/geom';
import type { City, RailNode } from '../model/types';
import { RAIL_BED } from './cuttings';
import { uncut } from './ground';
import { HALL_PLATFORM, PLATFORM } from './platformsize';
import type { SceneEntrance, SceneHall } from './types';

/** From the middle of one pair of tracks to the middle of the next: back to back platforms (m). */
export const PITCH = 2 * PLATFORM.far;
/** The roof reaches this far each way along the tracks; the tracks stop at TRACKS (m). */
export const ROOF = 51, TRACKS = 45;
/** The floor beyond the tracks starts here (m). */
const BEYOND = 46.5;
/** The long walls stand this far out from the platforms' backs, to their middles, and half their thickness (m). */
export const WALL = 0.35, THICK = 0.25;
/** The station front: half its width, how deep it is, and the slope up to its doors: its length and half its width; that of a raised station is level with the street, and keeps so much clear before it (m). */
export const FRONT = { half: 14, deep: 8, ramp: 12, rampHalf: 8.5, yard: 2 } as const;
/** The entrance building of a raised station: how deep it is, half the width of the hall behind its doors, and its stairs: about how high and how deep a step is, the landing half way, and the floor at the top (m). */
export const ENTRANCE = { deep: 4.6, half: 5, rise: 0.17, tread: 0.28, landing: 1.6, top: 3.2 } as const;
/** From the middle to the backs of the outer platforms, for `n` pairs of tracks (m). */
export const halfWide = (n: number): number => (n * PITCH) / 2;
/** From the middle to the outside of the station front (m). */
export const frontAt = (n: number, up = false): number => halfWide(n) + 2 * WALL + (up ? ENTRANCE.deep : FRONT.deep);

/** How thick the deck of a raised station and of the viaducts to it is (m). */
export const DECK = 0.9;

type Hall = NonNullable<RailNode['hall']>;
/** A point of the hall on the map. */
export const hallPoint = (n: { x: number; y: number; hall?: Hall }, x: number, y: number): Vec2 =>
  ({ x: n.x + n.hall!.along.x * x - n.hall!.along.y * y, y: n.y + n.hall!.along.y * x + n.hall!.along.x * y });
export const laneAt = (n: number, lane: number): number => (lane - (n - 1) / 2) * PITCH;

/** The height of the platforms beside a pair of tracks. */
export function platformTop(city: City, n: RailNode, x: number, lane: number): number {
  const c = laneAt(n.hall!.lanes.length, lane), up = n.hall!.up;
  if (up) return up.z + PLATFORM.top;
  return Math.max(...[0, RAIL_BED, -RAIL_BED].map((o) => uncut(city, hallPoint(n, x, c + o)))) + PLATFORM.top;
}

/** How far along a raised station its entrance building reaches, for stairs that go up so much (m). */
export const stairReach = (up: number): number => ENTRANCE.half + Math.ceil(up / ENTRANCE.rise) * ENTRANCE.tread + ENTRANCE.landing + ENTRANCE.top;

/** The entrance building of a raised station. Its floor is level with the highest ground in the hall. */
export function entranceOf(city: City, n: RailNode): SceneEntrance {
  const { side, lanes, up } = n.hall!, w = halfWide(lanes.length) + 2 * WALL, { deep, half, tread, landing } = ENTRANCE, goal = up!.z + PLATFORM.top;
  const floor = Math.max(...[-half, 0, half].flatMap((x) => [0, deep / 2, deep].map((y) => uncut(city, hallPoint(n, x, side * (w + y)))))) + 0.06;
  const steps = Math.ceil((goal - floor) / ENTRANCE.rise), top = half + steps * tread + landing, way = top + ENTRANCE.top / 2;
  return { end: up!.stairs, deep, half, floor, from: half, steps, rest: steps >> 1, rise: (goal - floor) / steps, tread, landing, top, way, far: top + ENTRANCE.top };
}
/** The height of its floor or stairs so far along. */
export function stairAt(e: SceneEntrance, x: number): number {
  const on = (x - e.from) / e.tread, past = on - e.landing / e.tread;
  return e.floor + e.rise * (on <= 0 ? 0 : on < e.rest ? on : past < e.rest ? e.rest : Math.min(e.steps, past));
}

/** The ground plan, for the map: the roof, the station front, and the slope to its doors. */
export function hallPlan(n: RailNode): Vec2[][] {
  const { side, lanes, up } = n.hall!, m = lanes.length, w = halfWide(m) + 2 * WALL, box = (x0: number, x1: number, y0: number, y1: number): Vec2[] => [hallPoint(n, x0, y0), hallPoint(n, x1, y0), hallPoint(n, x1, y1), hallPoint(n, x0, y1)];
  const roof = box(-ROOF, ROOF, -w, w), front = side * frontAt(m, !!up);
  if (up) return [roof, box(Math.min(-up.stairs * ENTRANCE.half, up.stairs * up.far), Math.max(-up.stairs * ENTRANCE.half, up.stairs * up.far), side * w, front)];
  return [roof, box(-FRONT.half, FRONT.half, side * w, front), box(-FRONT.rampHalf, FRONT.rampHalf, front, front + side * FRONT.ramp)];
}

/** Whether p is in the building, on the slope to its doors, or within `r` of them. */
export function inHall(n: RailNode, p: Vec2, r: number): boolean {
  const { along, side, lanes } = n.hall!, dx = p.x - n.x, dy = p.y - n.y;
  const x = Math.abs(dx * along.x + dy * along.y), y = side * (dy * along.x - dx * along.y);
  if (n.hall!.up && y > 0 && y < frontAt(lanes.length, true) + r) { const q = (dx * along.x + dy * along.y) * n.hall!.up.stairs; if (q > -ENTRANCE.half - r && q < n.hall!.up.far + r) return true; }
  return (x < ROOF + r && Math.abs(y) < halfWide(lanes.length) + 2 * WALL + r) || (x < FRONT.half + r && y > 0 && y < frontAt(lanes.length, !!n.hall!.up) + yardOf(n) + r);
}

export function hallOf(city: City, n: RailNode): SceneHall {
  const { along, side, lanes } = n.hall!, m = lanes.length, w = halfWide(m), out = frontAt(m, !!n.hall!.up);
  const floors: SceneHall['floors'] = [];
  lanes.forEach(({ end }, lane) => {
    const c = laneAt(m, lane), e = -end, top = (x: number): number => platformTop(city, n, x, lane);
    const add = (x0: number, x1: number, y0: number, y1: number): void => { floors.push({ x0, x1, y0, y1, z0: top(x0), z1: top(x1) }); };
    for (const s of [1, -1]) add(e * HALL_PLATFORM, e * BEYOND, c + s * PLATFORM.near, c + s * PLATFORM.far);
    add(e * BEYOND, e * ROOF, c - PLATFORM.far, c + PLATFORM.far);
  });
  const first = side > 0 ? m - 1 : 0, floor = platformTop(city, n, 0, first);
  const up = n.hall!.up, corners = [-ROOF, 0, ROOF].flatMap((x) => [-out, -w, 0, w, out].map((y) => uncut(city, hallPoint(n, x, y))));
  return {
    name: n.station!.name, node: n.id, at: { x: n.x, y: n.y }, along, side, half: w, floor, top: Math.max(floor, ...[-ROOF, ROOF].flatMap((x) => lanes.map((_, lane) => platformTop(city, n, x, lane)))), foot: up ? up.z - DECK : Math.min(...corners) - 0.6,
    ramp: uncut(city, hallPoint(n, 0, side * (out + yardOf(n)))), floors, ...(up ? { up: entranceOf(city, n) } : {}),
  };
}

/** How far across the ways along the platforms are, from one side to the other: between pairs of tracks these are back to back, and one way serves both. */
export const walkAt = (m: number, k: number): number => (k === 0 ? 1.5 - halfWide(m) : k === m ? halfWide(m) - 1.5 : laneAt(m, k - 1) + PLATFORM.far);
/** The height of the floor there. */
export const walkTop = (city: City, n: RailNode, x: number, k: number): number => Math.max(...[k - 1, k].filter((l) => l >= 0 && l < n.hall!.lanes.length).map((l) => platformTop(city, n, x, l)));
/** People go round the ends of the tracks this far along (m). */
export const ROUND = (BEYOND + ROOF) / 2;

/** A way for walking in the hall, by its points and the height of each. */
export interface HallWay { a: string; b: string; pts: Vec2[]; level: number[] }
/** Every way in the hall: up the slope, through the front, along each platform and round the ends of the tracks. */
export function hallWays(city: City, n: RailNode): HallWay[] {
  const { side, lanes } = n.hall!, m = lanes.length, out: HallWay[] = [];
  const across = (k: number): number => walkAt(m, k), top = (x: number, k: number): number => walkTop(city, n, x, k), middle = ROUND;
  const joined = (k: number, e: number): boolean => [k - 1, k].some((l) => lanes[l]?.end === -e);
  const last = (k: number, e: number): number => e * (joined(k, e) ? middle : HALL_PLATFORM - 2);
  const way = (a: string, b: string, from: [number, number, number], to: [number, number, number], k: number): void => {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(to[0] - from[0]), Math.abs(to[1] - from[1])) / 10)), pts: Vec2[] = [], level: number[] = [];
    for (let i = 0; i <= steps; i++) {
      const t = i / steps, x = from[0] + (to[0] - from[0]) * t;
      pts.push(hallPoint(n, x, from[1] + (to[1] - from[1]) * t));
      level.push(from[0] === to[0] ? from[2] + (to[2] - from[2]) * t : top(x, k));
    }
    out.push({ a, b, pts, level });
  };
  const entry = side > 0 ? m : 0, y = across(entry), door = side * frontAt(m, !!n.hall!.up), up = top(0, entry), ground = uncut(city, hallPoint(n, 0, door + side * FRONT.ramp));
  let start = 0;
  if (n.hall!.up) {
    // in at the doors, and up the stairs to the platform on that side
    const e = entranceOf(city, n), mid = door - side * (ENTRANCE.deep / 2), at = (x: number, y: number): Vec2 => hallPoint(n, e.end * x, y), half = e.from + e.rest * e.tread;
    start = e.end * e.way;
    out.push({ a: 'ramp', b: 'hall', pts: [at(0, door + side * FRONT.yard), at(0, door), at(0, mid)], level: [uncut(city, hallGate(n)) + 0.04, e.floor, e.floor] });
    out.push({ a: 'hall', b: 'in', pts: [0, e.from, half, half + e.landing, e.top, e.way].map((x) => at(x, mid)).concat(at(e.way, y)), level: [0, e.from, half, half + e.landing, e.top, e.way, e.way].map((x) => stairAt(e, x)) });
  } else {
    way('ramp', 'door', [0, door + side * FRONT.ramp, ground], [0, door, up], entry);
    way('door', 'in', [0, door, up], [0, y, up], entry);
  }
  for (let k = 0; k <= m; k++) {
    const at = (e: number): [number, number, number] => [last(k, e), across(k), top(last(k, e), k)];
    if (k !== entry) { way(`${k}-`, `${k}+`, at(-1), at(1), k); continue; }
    way('in', `${k}-`, [start, y, top(start, k)], at(-1), k);
    way('in', `${k}+`, [start, y, top(start, k)], at(1), k);
  }
  lanes.forEach(({ end }, l) => {
    const e = -end, x = e * middle, sign = e > 0 ? '+' : '-';
    way(`${l}${sign}`, `${l + 1}${sign}`, [x, across(l), top(x, l)], [x, across(l + 1), top(x, l + 1)], l);
  });
  return out;
}

/** How far the slope to its doors reaches, or the yard before them. */
export const yardOf = (n: { hall?: Hall }): number => (n.hall!.up ? FRONT.yard : FRONT.ramp);
/** Where the path from the street reaches the foot of the slope. */
export const hallGate = (n: RailNode): Vec2 => hallPoint(n, 0, n.hall!.side * (frontAt(n.hall!.lanes.length, !!n.hall!.up) + yardOf(n)));
