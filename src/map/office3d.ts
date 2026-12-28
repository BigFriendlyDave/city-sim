// The front of an office building: the entrance, the plate with its firms, and the fronts of those that serve the public.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import type { SceneBuilding } from '../street/types';
import { frontNormal } from '../street/looks';
import type { Three } from './street3d';
import { Pen, shade } from './fronts';
import type { Fronts } from './fronts';
import { addFront } from './shops3d';
import type { Hold } from './textures';

/** The entrance: its piers, its glass and doors, and the board over them (m). */
const PIER = 0.32, GLASS = 2.75, DOORS = 2.2, BOARD = 0.9, BAR = 0.07, CANOPY = { thick: 0.12, out: 0.8 };
const OUT = { glass: 0.05, bar: 0.1, pier: 0.28, board: 0.24 };
/** The plate: its foot above the floor and the height of each firm's line (m). Its words are drawn only this near the viewer. */
const PLATE_AT = 0.75, PLATE_LINE = 0.62, PLATE_READ = 60;

export function addOffice(THREE: Three, to: Fronts, hold: Hold, bd: SceneBuilding, viewer: Vec2): void {
  const o = bd.office!, [a, b] = bd.footprint, n = frontNormal(bd.footprint), y = bd.base + bd.plinth, eaves = y + bd.height;
  const pen = new Pen(THREE, to, a, b, n), { len } = pen;
  const paint = new THREE.Color(o.paint), dark = new THREE.Color('#2c3033'), steel = new THREE.Color('#b9bfc1'), wall = new THREE.Color(bd.wall);

  const { from, to: end, foot } = o.way, s0 = from + PIER, s1 = end - PIER, head = y + GLASS, top = head + BOARD, mid = (from + end) / 2;
  for (const s of [from, s1]) pen.block(paint, s, s + PIER, foot, head, OUT.pier);
  pen.block(paint, from, end, head, top, OUT.board);
  pen.block(steel, s0, s1, foot, y + 0.03, OUT.bar);
  pen.glass('lobby', s0, s1, y, head, OUT.glass, 0, 1, 0, 1);
  for (const s of [s0, mid - 1 - BAR, mid - BAR / 2, mid + 1, s1 - BAR]) pen.block(dark, s, s + BAR, y, head, OUT.bar);
  for (const h of [y + DOORS, head - BAR]) pen.block(dark, s0, s1, h, h + BAR, OUT.bar);
  pen.block(dark, mid - 1, mid + 1, y + 0.03, y + 0.16, OUT.bar);
  for (const s of [mid - 0.17, mid + 0.13]) pen.block(steel, s, s + 0.04, y + 0.75, y + 1.4, OUT.bar + 0.06);
  pen.block(steel, from - 0.15, end + 0.15, head - 0.02, head - 0.02 + CANOPY.thick, CANOPY.out, 0, true);
  if (o.label) pen.name(hold, bd.plotId, o.label, o.paint, o.ink, false, s0, s1, head + 0.22, top, OUT.board);

  if (o.firms.length) {
    const p0 = y + PLATE_AT, p1 = p0 + 0.1 + o.firms.length * PLATE_LINE;
    pen.block(steel, o.plate.from - 0.05, o.plate.to + 0.05, p0 - 0.05, p1 + 0.05, 0.07);
    pen.block(paint, o.plate.from, o.plate.to, p0, p1, 0.09);
    if (Math.hypot((a.x + b.x) / 2 - viewer.x, (a.y + b.y) / 2 - viewer.y) < PLATE_READ) {
      pen.picture(hold.plate(o.firms, o.paint, o.ink), { kind: 'marker', plotId: bd.plotId, text: o.firms.map((f) => f.name).join(', '), board: true, plate: true }, o.plate.from, o.plate.to, p0, p1, 0.09);
    }
  }

  for (const f of o.fronts) {
    const at = (s: number): Vec2 => ({ x: a.x + ((b.x - a.x) * s) / len, y: a.y + ((b.y - a.y) * s) / len }), wide = f.to - f.from;
    addFront(THREE, to, hold, { ...f, plotId: bd.plotId, a: at(f.from), b: at(f.to), n, edge: wide, from: 0, to: wide, door: f.door ? wide / 2 : null, awning: null, hangs: null, storey: 3.6 });
  }

  // a coping along the top of each wall
  const F = bd.footprint;
  F.forEach((p, i) => new Pen(THREE, to, p, F[(i + 1) % F.length], frontNormal([...F.slice(i), ...F.slice(0, i)])).block(shade(wall, 0.8), 0, Math.hypot(F[(i + 1) % F.length].x - p.x, F[(i + 1) % F.length].y - p.y), eaves - 0.35, eaves + 0.2, 0.14));
}
