// Shop fronts, shopping centres and offices: every painted part of all those in view is one mesh, the awnings and canopies another, and
// the glass one for each sort of window display, so that a shopping street costs little more to draw than any other. Only
// the lettering is a mesh for each name.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import type { SceneBuilding, ShopFront } from '../street/types';
import { frontNormal } from '../street/looks';
import type { Three } from './street3d';
import { addCentre, pavingMesh } from './centre3d';
import { addOffice } from './office3d';
import { displayOf } from './displays';
import { Fronts, Pen, shade } from './fronts';
import type { Hold, Kit } from './textures';

/** Heights as shares of the ground floor's: the board's foot and top. The glass starts `RISER` above the floor (m). */
const BOARD0 = 0.72, BOARD1 = 0.9;
const RISER = 0.5, DOOR_HALF = 0.5, DOOR_H = 2.1;
const PILASTER = 0.2, BAR = 0.06, PANE = 1.5;
/** How far each part stands out from the wall (m). */
const OUT = { glass: 0.05, bar: 0.09, riser: 0.11, pilaster: 0.15, board: 0.2, cornice: 0.28 };
/** An awning: how far out it reaches, how far it falls on the way, its hem and its stripes (m). */
const AWNING = { out: 0.95, drop: 0.32, hem: 0.12, stripe: 0.32 };

/** A front to draw: a shop's own, that of a firm in an office, or one window of a shopping centre, which has no door and a `frame` of the centre's colour. */
export interface Front extends Pick<ShopFront, 'trade' | 'paint' | 'ink' | 'serif' | 'from' | 'to' | 'turn' | 'awning' | 'hangs'> {
  plotId: string;
  a: Vec2; b: Vec2; n: Vec2;
  /** The wall's length (m). */
  edge: number;
  door: number | null;
  frame?: string;
  /** The lowest ground along it, its floor, and the height of its storey (m). */
  foot: number; floor: number; storey: number;
  name: string | null;
}

export function addFront(THREE: Three, to: Fronts, hold: Hold, fr: Front): void {
  const { from, to: end, door, floor, storey } = fr;
  const pen = new Pen(THREE, to, fr.a, fr.b, fr.n), at = pen.at.bind(pen);
  const board0 = floor + BOARD0 * storey, board1 = floor + BOARD1 * storey;

  const board = new THREE.Color(fr.paint), colour = new THREE.Color(fr.frame ?? fr.paint), panel = shade(colour, 0.8);
  for (const s of [from, end - PILASTER]) pen.block(colour, s, s + PILASTER, fr.foot, board0, OUT.pilaster);
  pen.block(board, from, end, board0, board1, OUT.board);
  pen.block(panel, from - 0.04, end + 0.04, board1, board1 + 0.09, OUT.cornice);
  // a pub shows less of itself
  const kind = displayOf(fr.trade), riser = kind === 'frosted' ? 0.95 : RISER, { turn } = fr;
  const sill = floor + riser, head = board0 - BAR;
  const bays: [number, number][] = door === null ? [[from + PILASTER, end - PILASTER]] : [[from + PILASTER, door - DOOR_HALF], [door + DOOR_HALF, end - PILASTER]];
  let pane = turn & 1;
  for (const [s0, s1] of bays) {
    if (s1 - s0 < 0.15) { pen.block(colour, s0, s1, fr.foot, board0, OUT.bar); continue; }
    pen.block(panel, s0, s1, fr.foot, sill - BAR, OUT.riser);
    pen.block(colour, s0, s1, sill - BAR, sill, OUT.pilaster);
    pen.block(colour, s0, s1, head, board0, OUT.bar);
    const panes = Math.max(1, Math.round((s1 - s0) / PANE)), w = (s1 - s0) / panes;
    for (let k = 0; k <= panes; k++) {
      const s = s0 + k * w, l = k === 0 ? s : k === panes ? s - BAR : s - BAR / 2;
      pen.block(colour, l, l + BAR, sill, head, OUT.bar);
      if (k === panes) continue;
      // the picture's two panes by turns, some shops having it the other way round
      const u = (pane++ & 1) / 2, [u0, u1] = turn & 2 ? [u + 0.5, u] : [u, u + 0.5];
      pen.glass(kind, s, s + w, sill, head, OUT.glass, u0, u1, 0, 1);
    }
  }
  if (door !== null) {
    // the door: a painted frame round one tall pane, and a light over it; its foot runs down to the ground
    const d0 = door - DOOR_HALF, d1 = door + DOOR_HALF, top = Math.min(floor + DOOR_H, head - 0.1), rail = 0.12;
    pen.block(panel, d0, d1, fr.foot, floor, OUT.bar);
    pen.block(colour, d0, d1, floor, floor + 0.3, OUT.bar);
    for (const s of [d0, d1 - rail]) pen.block(colour, s, s + rail, floor + 0.3, top, OUT.bar);
    pen.block(colour, d0, d1, top - rail, top, OUT.bar);
    pen.block(colour, d0, d1, head, board0, OUT.bar);
    pen.block(new THREE.Color('#c9b27a'), d1 - rail + 0.03, d1 - 0.05, floor + 0.95, floor + 1.25, OUT.bar + 0.04);
    pen.glass('plain', d0 + rail, d1 - rail, floor + 0.3, top - rail, OUT.glass, 0.05, 0.3, 0.1, 0.95);
    pen.glass('plain', d0, d1, top, head, OUT.glass, 0, 0.3, 0.88, 0.99);
  }

  if (fr.awning) {
    // stripes sloping out from under the board, with a hem
    const lo = board0 - AWNING.drop, hi = board0 + 0.02, count = 2 * Math.round((end - from) / AWNING.stripe / 2) + 1, w = (end - from) / count;
    const two = [colour, new THREE.Color(fr.awning)];
    for (let k = 0; k < count; k++) {
      const s0 = from + k * w, s1 = s0 + w, c = two[k & 1];
      pen.quad(c, [at(s0, OUT.board, hi), at(s1, OUT.board, hi), at(s1, AWNING.out, lo), at(s0, AWNING.out, lo)], true);
      pen.quad(shade(c, 0.88), [at(s0, AWNING.out, lo), at(s1, AWNING.out, lo), at(s1, AWNING.out, lo - AWNING.hem), at(s0, AWNING.out, lo - AWNING.hem)], true);
    }
  }
  // at the end away from the flats' door, on the board's level
  const { hangs } = fr, far = from > fr.edge - end ? end - 0.12 : from + 0.12;
  if (hangs === 'cross') {
    // it stands out from the wall, to be read from along the street
    const c = new THREE.Color('#17a355'), y = board0 + 0.32, mid = 0.62, arm = 0.3, t = 0.1;
    const slab = (o0: number, o1: number, y0: number, y1: number, h: number, k: ThreeNs.Color): void => {
      const e = (s: number, o: number, v: number): [number, number, number] => at(far + s, o, v);
      for (const s of [-h, h]) pen.quad(k, [e(s, o0, y0), e(s, o1, y0), e(s, o1, y1), e(s, o0, y1)]);
      for (const o of [o0, o1]) pen.quad(k, [e(-h, o, y0), e(h, o, y0), e(h, o, y1), e(-h, o, y1)]);
      for (const v of [y0, y1]) pen.quad(k, [e(-h, o0, v), e(h, o0, v), e(h, o1, v), e(-h, o1, v)]);
    };
    slab(OUT.board, mid - arm, y - 0.02, y + 0.02, 0.02, new THREE.Color('#3a3f42'));
    slab(mid - arm, mid + arm, y - t, y + t, 0.05, c);
    slab(mid - t, mid + t, y - arm, y + arm, 0.049, c);
  } else if (hangs === 'pole') {
    const y0 = board0 - 0.75, tall = 0.7, r = 0.055, out = OUT.pilaster + 0.1, sides = 8, rows = 14;
    const colours = ['#f4f1ea', '#b52a2e', '#f4f1ea', '#27488a'].map((c) => new THREE.Color(c));
    const p = (k: number, y: number, f = 1): [number, number, number] => { const g = (2 * Math.PI * k) / sides; return at(far + r * f * Math.cos(g), out + r * f * Math.sin(g), y); };
    for (let j = 0; j < rows; j++) for (let k = 0; k < sides; k++) {
      const lo = y0 + (tall * j) / rows, hi = y0 + (tall * (j + 1)) / rows;
      pen.quad(colours[((k >> 1) + (j >> 1)) & 3], [p(k, lo), p(k + 1, lo), p(k + 1, hi), p(k, hi)]);
    }
    for (const y of [y0 - 0.07, y0 + tall]) for (let k = 0; k < sides; k++) {
      const c = new THREE.Color('#c9b27a');
      pen.quad(c, [p(k, y, 1.3), p(k + 1, y, 1.3), p(k + 1, y + 0.07, 1.3), p(k, y + 0.07, 1.3)]);
      for (const v of [y, y + 0.07]) pen.quad(c, [p(k, v, 1.3), p(k + 1, v, 1.3), at(far, out, v), at(far, out, v)]);
    }
    pen.block(new THREE.Color('#3a3f42'), far - 0.02, far + 0.02, y0 + tall, y0 + tall + 0.04, out);
  }
  if (fr.name) pen.name(hold, fr.plotId, fr.name, fr.paint, fr.ink, fr.serif, from, end, board0, board1, OUT.board);
}

/** The fronts of the shops, shopping centres and offices among `buildings`, for someone at `viewer`. */
export function shopMeshes(THREE: Three, buildings: readonly SceneBuilding[], kit: Kit, hold: Hold, viewer: Vec2): ThreeNs.Mesh[] {
  const all = new Fronts();
  for (const bd of buildings) {
    if (bd.centre) addCentre(THREE, all, hold, bd);
    if (bd.office) addOffice(THREE, all, hold, bd, viewer);
    if (!bd.shop) continue;
    const [a, b] = bd.footprint;
    addFront(THREE, all, hold, { ...bd.shop, plotId: bd.plotId, a, b, n: frontNormal(bd.footprint), edge: Math.hypot(b.x - a.x, b.y - a.y), foot: bd.base, floor: bd.base + bd.plinth, storey: bd.height / bd.storeys, name: bd.sign });
  }
  const out = [...all.names, ...pavingMesh(THREE, buildings, kit)];
  if (!all.pos.length) return out;
  const add = (part: string, pos: number[], attribute: 'color' | 'uv', values: number[], material: ThreeNs.Material, more: object = {}): void => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute(attribute, new THREE.Float32BufferAttribute(values, attribute === 'uv' ? 2 : 3));
    g.computeVertexNormals();
    const m: ThreeNs.Mesh = new THREE.Mesh(g, material);
    m.userData = { kind: 'shopfront', part, ...more };
    out.push(m);
  };
  add('paint', all.pos, 'color', all.col, kit.painted());
  if (all.apos.length) add('awning', all.apos, 'color', all.acol, kit.painted());
  for (const [display, g] of all.glass) add('glass', g.pos, 'uv', g.uv, kit.display(display), { display });
  return out;
}
