// A big station's building: brick walls with arched windows, a glazed arch on iron ribs from wall to wall, and a station
// front with its doors, clock and name towards the street.
import type * as ThreeNs from 'three';
import { FRONT, ROOF, THICK, WALL } from '../street/hall';
import type { Scene, SceneHall } from '../street/types';
import { Builder } from './roads3d';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';

/** The arch springs this far over the platforms, and rises this much more to its top (m). */
export const SPRING = 5.4, RISE = 9.5;
/** Its panes across and its bays along; the lowest panes on each side are lead, not glass. */
const PANES = 16, BAYS = 16, LEAD = 2;
/** The ribs' depth and width, and the bars between the panes (m). */
export const RIB = 0.45, RIB_W = 0.28, BAR = 0.1;
/** An arched opening: half its width, its foot over the floor and where its curve starts (m). */
interface Opening { at: number; half: number; foot: number; head: number }
const WINDOW = { half: 1.3, foot: 1.3, head: 3 }, DOOR = { half: 1.5, foot: 0, head: 2.6 };
const DOORS = [-6, 0, 6];
/** The front's walls go this far over the floor (m). */
const FRONT_TOP = 7.6;
const CURVE = 8;

/** Boxes and walls in the hall's own directions. */
class Pen {
  constructor(private readonly h: SceneHall) {}
  v(b: Builder, x: number, y: number, z: number, u = x, w = z): number {
    const { at, along } = this.h;
    return b.vert(at.x + along.x * x - along.y * y, at.y + along.y * x + along.x * y, z, u, w);
  }
  quad(b: Builder, p: [number, number, number][], uv?: (p: [number, number, number]) => [number, number]): void {
    const [a, c, d, e] = p.map((q) => { const [u, w] = uv ? uv(q) : [q[0] + q[1], q[2]]; return this.v(b, q[0], q[1], q[2], u, w); });
    b.quad(0, a, c, d, e);
  }
  box(b: Builder, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void {
    for (const y of [y0, y1]) this.quad(b, [[x0, y, z0], [x1, y, z0], [x1, y, z1], [x0, y, z1]]);
    for (const x of [x0, x1]) this.quad(b, [[x, y0, z0], [x, y1, z0], [x, y1, z1], [x, y0, z1]]);
    for (const z of [z0, z1]) this.quad(b, [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]], (p) => [p[0], p[1]]);
  }
  /** A wall along the tracks with its middle at y, and arched openings through it; `pane` fills them. */
  wall(b: Builder, x0: number, x1: number, y: number, foot: number, floor: number, top: number, openings: Opening[], pane?: Builder): void {
    let x = x0;
    for (const o of [...openings].sort((p, q) => p.at - q.at)) {
      const l = o.at - o.half, r = o.at + o.half, sill = floor + o.foot, head = floor + o.head;
      if (l > x) this.box(b, x, l, y - THICK, y + THICK, foot, top);
      this.box(b, l, r, y - THICK, y + THICK, foot, sill);
      const arc = Array.from({ length: CURVE + 1 }, (_, k): [number, number] => { const u = -1 + (2 * k) / CURVE; return [o.at + u * o.half, head + Math.sqrt(1 - u * u) * o.half]; });
      for (let k = 1; k < arc.length; k++) {
        const [a, za] = arc[k - 1], [c, zc] = arc[k];
        for (const f of [y - THICK, y + THICK]) this.quad(b, [[a, f, za], [c, f, zc], [c, f, top], [a, f, top]]);
        this.quad(b, [[a, y - THICK, za], [c, y - THICK, zc], [c, y + THICK, zc], [a, y + THICK, za]]);
        if (pane) this.quad(pane, [[a, y, sill], [c, y, sill], [c, y, zc], [a, y, za]]);
      }
      this.quad(b, [[l, y - THICK, top], [r, y - THICK, top], [r, y + THICK, top], [l, y + THICK, top]]);
      x = r;
    }
    if (x1 > x) this.box(b, x, x1, y - THICK, y + THICK, foot, top);
  }
}

export function hallMeshes(THREE: Three, kit: Kit, hold: Hold, scene: Scene): ThreeNs.Object3D[] {
  const out: ThreeNs.Object3D[] = [];
  for (const h of scene.halls ?? []) {
    const pen = new Pen(h), { side, floor, foot } = h, spring = h.top + SPRING;
    const brick = new Builder(), stone = new Builder(), glass = new Builder(), lead = new Builder(), iron = new Builder(), paving = new Builder(), dark = new Builder(), white = new Builder();
    const wallAt = h.half + WALL, span = wallAt, bay = (2 * ROOF) / BAYS;

    // the long walls, a window to each bay; the front's doors go through the one on its side
    const windows = Array.from({ length: BAYS }, (_, k) => ({ at: -ROOF + (k + 0.5) * bay, ...WINDOW })), doors = DOORS.map((at) => ({ at, ...DOOR }));
    pen.wall(brick, -ROOF, ROOF, -side * wallAt, foot, h.top, spring, windows, glass);
    pen.wall(brick, -ROOF, ROOF, side * wallAt, foot, floor, spring, [...windows.filter((w) => Math.abs(w.at) - w.half > FRONT.half + 0.3), ...doors], undefined);
    for (const w of windows) if (Math.abs(w.at) - w.half > FRONT.half + 0.3) pen.quad(glass, [[w.at - w.half, side * wallAt, floor + w.foot], [w.at + w.half, side * wallAt, floor + w.foot], [w.at + w.half, side * wallAt, floor + w.head + w.half * 0.8], [w.at - w.half, side * wallAt, floor + w.head + w.half * 0.8]]);
    for (const s of [1, -1]) pen.box(stone, -ROOF - 0.1, ROOF + 0.1, s * wallAt - 0.4, s * wallAt + 0.4, spring - 0.05, spring + 0.3);

    // the arch
    const arc = Array.from({ length: PANES + 1 }, (_, k): [number, number] => { const a = (k * Math.PI) / PANES; return [-Math.cos(a) * span, spring + 0.3 + Math.sin(a) * RISE]; });
    const inner = arc.map(([y, z], k): [number, number] => { const a = (k * Math.PI) / PANES; return [y + Math.cos(a) * RIB, z - Math.sin(a) * RIB]; });
    for (let i = 0; i < BAYS; i++) {
      const x0 = -ROOF + i * bay, x1 = x0 + bay;
      for (let k = 0; k < PANES; k++) {
        const [a, za] = arc[k], [c, zc] = arc[k + 1], solid = k < LEAD || k >= PANES - LEAD;
        pen.quad(solid ? lead : glass, [[x0, a, za], [x1, a, za], [x1, c, zc], [x0, c, zc]], (p) => [p[0], p[1]]);
        if (k) pen.box(iron, x0, x1, a - BAR / 2, a + BAR / 2, za - BAR, za);
      }
      // a raised vent along the ridge
      pen.box(lead, x0, x1, -1.1, 1.1, spring + RISE + 0.2, spring + RISE + 0.75);
    }
    for (let i = 0; i <= BAYS; i++) {
      const x = -ROOF + i * bay, l = x - RIB_W / 2, r = x + RIB_W / 2;
      for (let k = 0; k < PANES; k++) {
        const [a, za] = arc[k], [c, zc] = arc[k + 1], [d, zd] = inner[k], [e, ze] = inner[k + 1];
        for (const q of [l, r]) pen.quad(iron, [[q, a, za], [q, c, zc], [q, e, ze], [q, d, zd]]);
        pen.quad(iron, [[l, d, zd], [r, d, zd], [r, e, ze], [l, e, ze]]);
      }
    }
    // each end is open for the trains, and glazed over that
    for (const e of [1, -1]) {
      const x = e * ROOF, beam = spring + 0.3;
      pen.box(iron, x - 0.2, x + 0.2, -span, span, beam - 0.35, beam + 0.15);
      for (let k = 0; k < PANES; k++) {
        const [a, za] = arc[k], [c, zc] = arc[k + 1];
        pen.quad(glass, [[x, a, beam], [x, c, beam], [x, c, zc], [x, a, za]]);
        if (k) pen.box(iron, x - 0.08, x + 0.08, a - 0.06, a + 0.06, beam, za);
      }
      const mid = arc.slice(4, PANES - 3);
      for (let k = 1; k < mid.length; k++) pen.box(iron, x - 0.06, x + 0.06, mid[k - 1][0], mid[k][0], beam + 4.4, beam + 4.5);
    }

    // the floor round the ends of the tracks
    const slab = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): void => {
      pen.quad(paving, [[x0, y0, z0], [x1, y0, z1], [x1, y1, z1], [x0, y1, z0]], (p) => [p[0], p[1]]);
      for (const y of [y0, y1]) pen.quad(stone, [[x0, y, foot], [x1, y, foot], [x1, y, z1], [x0, y, z0]]);
      for (const [x, z] of [[x0, z0], [x1, z1]]) pen.quad(stone, [[x, y0, foot], [x, y1, foot], [x, y1, z - 0.01], [x, y0, z - 0.01]]);
    };
    for (const f of h.floors) slab(f.x0, f.x1, f.y0, f.y1, f.z0, f.z1);

    // the station front: walls, a flat roof behind a parapet, and a gable for the clock
    const near = side * (h.half + 2 * WALL - THICK), face = side * (h.half + 2 * WALL + FRONT.deep), to = side * (h.half + 2 * WALL + FRONT.deep + FRONT.ramp), H = FRONT.half, roof = floor + FRONT_TOP;
    slab(-H, H, side * h.half, face, floor, floor);
    const faceWindows = [-11, 11].map((at) => ({ at, ...WINDOW })), wallMid = face - side * THICK;
    pen.wall(brick, -H, H, wallMid, foot, floor, roof, [...faceWindows, ...doors]);
    for (const w of faceWindows) pen.quad(glass, [[w.at - w.half, wallMid, floor + w.foot], [w.at + w.half, wallMid, floor + w.foot], [w.at + w.half, wallMid, floor + w.head + w.half * 0.8], [w.at - w.half, wallMid, floor + w.head + w.half * 0.8]]);
    const [y0, y1] = [Math.min(near, face), Math.max(near, face)];
    for (const x of [-H, H]) pen.box(brick, x - THICK, x + THICK, y0, y1, foot, roof);
    pen.box(lead, -H, H, Math.min(near, wallMid), Math.max(near, wallMid), roof - 0.6, roof - 0.4);
    const out0 = Math.min(face, face + side * 0.25), out1 = Math.max(face, face + side * 0.25);
    pen.box(stone, -H - 0.3, H + 0.3, out0, out1, roof - 0.2, roof + 0.15);
    pen.box(stone, -H - 0.1, H + 0.1, out0, out1, floor + 0.02, floor + 0.1);
    for (const x of [-H, -8.7, 8.7, H]) pen.box(stone, x - 0.35, x + 0.35, Math.min(face, face + side * 0.18), Math.max(face, face + side * 0.18), foot, roof - 0.2);
    // stone round the doors
    for (const d of DOORS) for (const s of [1, -1]) pen.box(stone, d + s * (DOOR.half + 0.15) - 0.15, d + s * (DOOR.half + 0.15) + 0.15, Math.min(face, face + side * 0.12), Math.max(face, face + side * 0.12), floor, floor + DOOR.head + 0.2);
    const gable: [number, number][] = [[-3, roof + 0.1], [3, roof + 0.1], [3, roof + 1.5], [0, roof + 2.9], [-3, roof + 1.5]];
    for (const y of [face, face - side * 0.5]) { pen.quad(brick, [gable[0], gable[1], gable[2], gable[4]].map(([x, z]) => [x, y, z])); pen.quad(brick, [gable[4], gable[2], gable[3], gable[3]].map(([x, z]) => [x, y, z])); }
    for (let k = 1; k <= 4; k++) { const [a, za] = gable[k], [c, zc] = gable[(k + 1) % 5]; pen.quad(stone, [[a, face + side * 0.1, za], [c, face + side * 0.1, zc], [c, face - side * 0.6, zc], [a, face - side * 0.6, za]]); }
    /** A disc, or a hand, on the clock. */
    const cz = roof + 1.35, disc = (b: Builder, r: number, off: number): void => {
      const c = pen.v(b, 0, face + side * off, cz), ring = Array.from({ length: 24 }, (_, k) => pen.v(b, Math.cos((k * Math.PI) / 12) * r, face + side * off, cz + Math.sin((k * Math.PI) / 12) * r));
      ring.forEach((p, k) => b.tri(0, c, p, ring[(k + 1) % 24]));
    };
    disc(dark, 1.05, 0.05);
    disc(white, 0.92, 0.08);
    /** The way to the right as the clock is read from the street. */
    const right = side;
    for (const [hour, long, thin] of [[10.15, 0.5, 0.05], [1.8, 0.78, 0.035]]) {
      const a = (hour * Math.PI) / 6, dx = Math.sin(a) * right, dz = Math.cos(a), px = dz * thin, pz = -dx * thin;
      pen.quad(dark, [[-px, face + side * 0.11, cz - pz], [px, face + side * 0.11, cz + pz], [dx * long + px, face + side * 0.11, cz + dz * long + pz], [dx * long - px, face + side * 0.11, cz + dz * long - pz]]);
    }

    // the slope to the doors, with a low wall each side
    const R = FRONT.rampHalf, g = h.ramp + 0.04, flat = face + side * 2;
    pen.quad(paving, [[-R, face, floor], [R, face, floor], [R, flat, floor], [-R, flat, floor]], (p) => [p[0], p[1]]);
    pen.quad(paving, [[-R, flat, floor], [R, flat, floor], [R, to, g], [-R, to, g]], (p) => [p[0], p[1]]);
    for (const x of [-R, R]) for (const w of [-0.15, 0.15]) {
      pen.quad(brick, [[x + w, face, foot], [x + w, flat, foot], [x + w, flat, floor + 0.7], [x + w, face, floor + 0.7]]);
      pen.quad(brick, [[x + w, flat, foot], [x + w, to, foot], [x + w, to, g + 0.7], [x + w, flat, floor + 0.7]]);
    }
    for (const x of [-R, R]) {
      pen.quad(stone, [[x - 0.2, face, floor + 0.7], [x + 0.2, face, floor + 0.7], [x + 0.2, flat, floor + 0.7], [x - 0.2, flat, floor + 0.7]]);
      pen.quad(stone, [[x - 0.2, flat, floor + 0.7], [x + 0.2, flat, floor + 0.7], [x + 0.2, to, g + 0.7], [x - 0.2, to, g + 0.7]]);
      pen.quad(brick, [[x - 0.15, to, foot], [x + 0.15, to, foot], [x + 0.15, to, g + 0.7], [x - 0.15, to, g + 0.7]]);
    }

    for (const [b, part, material] of [
      [brick, 'wall', kit.plain('#a65d45', { surface: 'brick' })], [stone, 'stone', kit.plain('#cdbf9f', { surface: 'stone' })], [glass, 'glass', kit.glass()], [lead, 'lead', kit.plain('#7d868c')],
      [iron, 'iron', kit.plain('#3f5a55')], [paving, 'floor', kit.plain('#aca79d', { surface: 'paving' })], [dark, 'clock', kit.plain('#1e2224')], [white, 'face', kit.plain('#f4f1e6')],
    ] as const) {
      const m = new THREE.Mesh(b.build(THREE), material);
      m.userData = { kind: 'hall', part, ...(part === 'glass' ? { board: true } : {}) };
      out.push(m);
    }
    // the name over the doors, and again inside
    const wide = 13, tall = wide / 8;
    for (const [y, turn] of [[face + side * 0.1, 1], [side * (h.half + WALL - THICK - 0.05), -1]]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(turn > 0 ? wide : wide * 0.6, turn > 0 ? tall : tall * 0.6), hold.board(h.name, '#1d3f72', '#ffffff', false));
      const n = { x: -h.along.y * side * turn, y: h.along.x * side * turn };
      m.position.set(h.at.x - h.along.y * y, floor + (turn > 0 ? 5.6 : 4.75), h.at.y + h.along.x * y);
      m.rotation.y = Math.atan2(n.x, n.y);
      m.userData = { kind: 'hall', part: 'name', text: h.name, board: true };
      out.push(m);
    }
  }
  return out;
}
