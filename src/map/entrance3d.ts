// The entrance building of a raised station, against its side: a tall hall with three doors, the name and a clock over them, and
// a broad stair going up inside it to the platforms, with a window to each part of it.
import { THICK, WALL } from '../street/hall';
import type { SceneHall } from '../street/types';
import type { Opening, Pen } from './hallpen';
import type { Builder } from './roads3d';

/** The middles of the name and of the clock, over the floor of its hall (m). */
export const NAME = 5.05, CLOCK = 6.85;
const DOORS = [-3, 0, 3], DOOR = { half: 1.05, foot: 0, head: 2.3 }, WINDOW = { half: 0.8, over: 1.4, tall: 1.5 };
/** The walls go this far over the platforms, and the parapet this far over the roof; a canopy reaches out over the doors (m). */
const TOP = 4.4, PARAPET = 0.5, CANOPY = { at: 3.65, out: 1.2 };
/** Rails up the middle of the stairs and along each side: how high, and half their thickness (m). */
const RAIL = 0.95, BAR = 0.035;

interface Parts { brick: Builder; stone: Builder; glass: Builder; lead: Builder; iron: Builder; paving: Builder }
type P3 = [number, number, number];

export function entrance(pen: Pen, h: SceneHall, { brick, stone, glass, lead, iron, paving }: Parts): void {
  const e = h.up!, { side } = h, w = h.half + 2 * WALL, face = side * (w + e.deep), back = side * w, wall = face - side * THICK, foot = Math.min(h.ramp, e.floor) - 1, roof = h.floor + TOP;
  const X = (x: number): number => e.end * x, flat = (p: P3): [number, number] => [p[0], p[1]];
  const box = (b: Builder, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => pen.box(b, X(x0), X(x1), y0, y1, z0, z1);
  const long = (x0: number, x1: number, z0: number, floor: number, z1: number, openings: Opening[]): void => pen.wall(brick, Math.min(X(x0), X(x1)), Math.max(X(x0), X(x1)), wall, z0, floor, z1, openings.map((o) => ({ ...o, at: X(o.at) })), undefined);
  const pane = (o: Opening): void => pen.quad(glass, ([[-1, o.foot], [1, o.foot], [1, o.head + o.half * 0.8], [-1, o.head + o.half * 0.8]] as const).map(([k, z]): P3 => [X(o.at + k * o.half), wall, e.floor + z]));
  const tall = e.from, over = (x: number): number => (x <= e.from ? 0 : e.rise * (x - e.from < e.rest * e.tread ? (x - e.from) / e.tread : Math.max(e.rest, Math.min(e.steps, (x - e.from - e.landing) / e.tread))));

  // the front: doors with a row of windows high over them, then a window every so often that goes up with the stairs
  const high = Math.max(CLOCK + 1.3, roof - e.floor - 3.6), upper = [-3.3, 0, 3.3].map((at) => ({ at, half: 0.8, foot: high, head: high + 1.5 })).filter((o) => o.head + 1.2 < roof - e.floor);
  long(-e.half, tall, foot, e.floor, e.floor + NAME, DOORS.map((at) => ({ at, ...DOOR })));
  long(-e.half, tall, e.floor + NAME, e.floor, roof, upper);
  const up: Opening[] = [], count = Math.max(1, Math.floor((e.far - tall) / 3.4)), each = (e.far - tall) / count;
  for (let k = 0; k < count; k++) { const at = tall + (k + 0.5) * each, z = over(at) + WINDOW.over; up.push({ at, half: WINDOW.half, foot: z, head: z + WINDOW.tall }); }
  long(tall, e.far, foot, e.floor, roof, up);
  for (const o of [...upper, ...up]) {
    pane(o);
    const z = e.floor + o.foot, t = e.floor + o.head;
    pen.box(iron, X(o.at) - 0.04, X(o.at) + 0.04, wall - 0.05, wall + 0.05, z, t + o.half * 0.8);
    pen.box(iron, X(o.at) - o.half, X(o.at) + o.half, wall - 0.05, wall + 0.05, t - 0.04, t + 0.04);
  }
  // its ends, and its roof behind a parapet
  for (const x of [-e.half + THICK, e.far - THICK]) box(brick, x - THICK, x + THICK, Math.min(back, face), Math.max(back, face), foot, roof);
  const [y0, y1] = [Math.min(back, face), Math.max(back, face)];
  box(lead, -e.half, e.far, y0, y1, roof - PARAPET - 0.15, roof - PARAPET);
  box(stone, -e.half - 0.15, e.far + 0.15, Math.min(wall - 0.3, wall + 0.3) - (side < 0 ? 0.1 : 0), Math.max(wall - 0.3, wall + 0.3) + (side > 0 ? 0.1 : 0), roof, roof + 0.2);
  for (const x of [-e.half + THICK, e.far - THICK]) box(stone, x - 0.4, x + 0.4, y0, y1, roof, roof + 0.2);
  // stone piers each side of the hall, round the doors, and a canopy
  const proud = (x0: number, x1: number, out: number, z0: number, z1: number, b = stone): void => box(b, x0, x1, Math.min(face, face + side * out), Math.max(face, face + side * out), z0, z1);
  for (const x of [-e.half + 0.3, tall - 0.3]) proud(x - 0.3, x + 0.3, 0.15, foot, roof);
  for (const d of DOORS) for (const s of [1, -1]) proud(d + s * (DOOR.half + 0.12) - 0.12, d + s * (DOOR.half + 0.12) + 0.12, 0.1, e.floor, e.floor + DOOR.head + 0.2);
  proud(-e.half + 0.6, tall - 0.6, CANOPY.out, e.floor + CANOPY.at, e.floor + CANOPY.at + 0.16, lead);

  // the floor of the hall, a hair over the brick in its doorways, and the ground before them
  const in2 = e.floor + 0.02;
  pen.quad(paving, [[X(-e.half), back, in2], [X(e.from), back, in2], [X(e.from), face, in2], [X(-e.half), face, in2]], flat);
  const to = face + side * 2, g = h.ramp + 0.04;
  pen.quad(paving, [[X(-e.half), face, e.floor], [X(e.half), face, e.floor], [X(e.half), to, g], [X(-e.half), to, g]], flat);
  for (const x of [-e.half, e.half]) pen.quad(stone, [[X(x), face, foot], [X(x), to, foot], [X(x), to, g], [X(x), face, e.floor]]);
  pen.quad(stone, [[X(-e.half), to, foot], [X(e.half), to, foot], [X(e.half), to, g], [X(-e.half), to, g]]);

  // the stairs, from wall to wall
  const in0 = back, in1 = face - side * 2 * THICK;
  let x = e.from, z = e.floor;
  for (let k = 0; k < e.steps; k++) {
    pen.quad(stone, [[X(x), in0, z], [X(x), in1, z], [X(x), in1, z + e.rise], [X(x), in0, z + e.rise]]);
    z += e.rise;
    const next = k + 1 === e.steps ? e.far : x + e.tread + (k + 1 === e.rest ? e.landing : 0);
    pen.quad(paving, [[X(x), in0, z], [X(next), in0, z], [X(next), in1, z], [X(x), in1, z]], flat);
    x = next;
  }
  // through the wall to the platform, a hair over the brick
  const sill = h.floor + 0.02;
  pen.quad(paving, [[X(e.way - 1.5), side * h.half, sill], [X(e.way + 1.5), side * h.half, sill], [X(e.way + 1.5), back + side * 0.3, sill], [X(e.way - 1.5), back + side * 0.3, sill]], flat);
  const turn = e.from + e.rest * e.tread, stops = [e.from, turn, turn + e.landing, e.top], line = (b: Builder, y: number, above: number, half: number): void => {
    for (let k = 1; k < stops.length; k++) {
      const [a, c] = [stops[k - 1], stops[k]], [za, zc] = [a, c].map((q) => e.floor + over(q) + above);
      for (const d of [-half, half]) {
        pen.quad(b, [[X(a), y + d, za - half], [X(c), y + d, zc - half], [X(c), y + d, zc + half], [X(a), y + d, za + half]]);
        pen.quad(b, [[X(a), y - half, za + d], [X(c), y - half, zc + d], [X(c), y + half, zc + d], [X(a), y + half, za + d]], flat);
      }
    }
  };
  const middle = (in0 + in1) / 2;
  for (const y of [in0 + side * 0.12, middle, in1 - side * 0.12]) line(iron, y, RAIL, BAR);
  for (const q of [...stops, (stops[0] + stops[1]) / 2, (stops[2] + stops[3]) / 2]) { const f = e.floor + over(q); box(iron, q - BAR, q + BAR, middle - BAR, middle + BAR, f - 0.1, f + RAIL); }
}
