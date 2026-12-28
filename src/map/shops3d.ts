// Shop fronts: every painted part of every front in view is one mesh, the awnings another, and the glass one for each sort of
// window display, so that a shopping street costs little more to draw than any other. Only the lettering is a mesh for each shop.
import type * as ThreeNs from 'three';
import type { SceneBuilding } from '../street/types';
import { frontNormal } from '../street/looks';
import type { Three } from './street3d';
import { displayOf } from './displays';
import type { Display } from './displays';
import type { Hold, Kit } from './textures';

/** Heights as shares of the ground floor's: the board's foot and top. The glass starts `RISER` above the floor (m). */
const BOARD0 = 0.72, BOARD1 = 0.9;
const RISER = 0.5, DOOR_HALF = 0.5, DOOR_H = 2.1;
const PILASTER = 0.2, BAR = 0.06, PANE = 1.5;
/** How far each part stands out from the wall (m). */
const OUT = { glass: 0.05, bar: 0.09, riser: 0.11, pilaster: 0.15, board: 0.2, cornice: 0.28 };
/** An awning: how far out it reaches, how far it falls on the way, its hem and its stripes (m). */
const AWNING = { out: 0.95, drop: 0.32, hem: 0.12, stripe: 0.32 };
/** The lettering's shape: how many times as wide as it is high. */
export const LETTERING = 8;

/** Boxes and panes put together for all the fronts of a scene. */
class Fronts {
  pos: number[] = []; col: number[] = [];
  /** Awnings, which cast shadows. */
  apos: number[] = []; acol: number[] = [];
  /** The glass, by what is behind it. */
  glass = new Map<Display, { pos: number[]; uv: number[] }>();
}

/** A colour `f` times as bright. */
const shade = (c: ThreeNs.Color, f: number): ThreeNs.Color => c.clone().multiplyScalar(f);

function addFront(THREE: Three, to: Fronts, bd: SceneBuilding): { at: (s: number, out: number, y: number) => [number, number, number]; y0: number; y1: number } {
  const { from, to: end, door, paint } = bd.shop!;
  const [a, b] = bd.footprint, n = frontNormal(bd.footprint);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const at = (s: number, out: number, y: number): [number, number, number] => [a.x + ux * s + n.x * out, y, a.y + uy * s + n.y * out];
  /** Does the edge run left to right as seen from outside? */
  const rightward = (b.x - a.x) * n.y - (b.y - a.y) * n.x > 0;
  const floor = bd.base + bd.plinth, storey = bd.height / bd.storeys;
  const board0 = floor + BOARD0 * storey, board1 = floor + BOARD1 * storey;
  const quadIn = (pos: number[], col: number[], c: ThreeNs.Color, p: [number, number, number][]): void => {
    for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(...p[i]); col.push(c.r, c.g, c.b); }
  };
  const quad = (c: ThreeNs.Color, ...p: [number, number, number][]): void => quadIn(to.pos, to.col, c, p);
  /** A block on the wall, without its back. */
  const block = (c: ThreeNs.Color, s0: number, s1: number, y0: number, y1: number, out: number): void => {
    const q = (s: number, o: number, y: number): [number, number, number] => at(s, o, y);
    quad(c, q(s0, out, y0), q(s1, out, y0), q(s1, out, y1), q(s0, out, y1));
    quad(c, q(s0, 0, y1), q(s1, 0, y1), q(s1, out, y1), q(s0, out, y1));
    quad(c, q(s0, 0, y0), q(s1, 0, y0), q(s1, out, y0), q(s0, out, y0));
    for (const s of [s0, s1]) quad(c, q(s, 0, y0), q(s, out, y0), q(s, out, y1), q(s, 0, y1));
  };
  /** Glass between two bars, with the part of a picture from u0 to u1 as seen from outside, left to right, and v0 to v1. */
  const glass = (kind: Display, s0: number, s1: number, y0: number, y1: number, u0: number, u1: number, v0: number, v1: number): void => {
    let g = to.glass.get(kind);
    if (!g) to.glass.set(kind, (g = { pos: [], uv: [] }));
    const p: [number, number, number][] = [at(s0, OUT.glass, y0), at(s1, OUT.glass, y0), at(s1, OUT.glass, y1), at(s0, OUT.glass, y1)];
    const [l, r] = rightward ? [u0, u1] : [u1, u0], uv = [[l, v0], [r, v0], [r, v1], [l, v1]];
    for (const i of [0, 1, 2, 0, 2, 3]) { g.pos.push(...p[i]); g.uv.push(...uv[i]); }
  };

  const colour = new THREE.Color(paint), panel = shade(colour, 0.8);
  for (const s of [from, end - PILASTER]) block(colour, s, s + PILASTER, bd.base, board0, OUT.pilaster);
  block(colour, from, end, board0, board1, OUT.board);
  block(panel, from - 0.04, end + 0.04, board1, board1 + 0.09, OUT.cornice);
  // a pub shows less of itself
  const kind = displayOf(bd.shop!.trade), riser = kind === 'frosted' ? 0.95 : RISER, { turn } = bd.shop!;
  const sill = floor + riser, head = board0 - BAR;
  const bays: [number, number][] = [[from + PILASTER, door - DOOR_HALF], [door + DOOR_HALF, end - PILASTER]];
  let pane = turn & 1;
  for (const [s0, s1] of bays) {
    if (s1 - s0 < 0.15) { block(colour, s0, s1, bd.base, board0, OUT.bar); continue; }
    block(panel, s0, s1, bd.base, sill - BAR, OUT.riser);
    block(colour, s0, s1, sill - BAR, sill, OUT.pilaster);
    block(colour, s0, s1, head, board0, OUT.bar);
    const panes = Math.max(1, Math.round((s1 - s0) / PANE)), w = (s1 - s0) / panes;
    for (let k = 0; k <= panes; k++) {
      const s = s0 + k * w, l = k === 0 ? s : k === panes ? s - BAR : s - BAR / 2;
      block(colour, l, l + BAR, sill, head, OUT.bar);
      if (k === panes) continue;
      // the picture's two panes by turns, some shops having it the other way round
      const u = (pane++ & 1) / 2, [u0, u1] = turn & 2 ? [u + 0.5, u] : [u, u + 0.5];
      glass(kind, s, s + w, sill, head, u0, u1, 0, 1);
    }
  }
  // the door: a painted frame round one tall pane, and a light over it; its foot runs down to the ground
  const d0 = door - DOOR_HALF, d1 = door + DOOR_HALF, top = Math.min(floor + DOOR_H, head - 0.1), rail = 0.12;
  block(panel, d0, d1, bd.base, floor, OUT.bar);
  block(colour, d0, d1, floor, floor + 0.3, OUT.bar);
  for (const s of [d0, d1 - rail]) block(colour, s, s + rail, floor + 0.3, top, OUT.bar);
  block(colour, d0, d1, top - rail, top, OUT.bar);
  block(colour, d0, d1, head, board0, OUT.bar);
  block(new THREE.Color('#c9b27a'), d1 - rail + 0.03, d1 - 0.05, floor + 0.95, floor + 1.25, OUT.bar + 0.04);
  glass('plain', d0 + rail, d1 - rail, floor + 0.3, top - rail, 0.05, 0.3, 0.1, 0.95);
  glass('plain', d0, d1, top, head, 0, 0.3, 0.88, 0.99);

  if (bd.shop!.awning) {
    // stripes sloping out from under the board, with a hem
    const lo = board0 - AWNING.drop, hi = board0 + 0.02, count = 2 * Math.round((end - from) / AWNING.stripe / 2) + 1, w = (end - from) / count;
    const two = [colour, new THREE.Color(bd.shop!.awning)];
    for (let k = 0; k < count; k++) {
      const s0 = from + k * w, s1 = s0 + w, c = two[k & 1];
      quadIn(to.apos, to.acol, c, [at(s0, OUT.board, hi), at(s1, OUT.board, hi), at(s1, AWNING.out, lo), at(s0, AWNING.out, lo)]);
      quadIn(to.apos, to.acol, shade(c, 0.88), [at(s0, AWNING.out, lo), at(s1, AWNING.out, lo), at(s1, AWNING.out, lo - AWNING.hem), at(s0, AWNING.out, lo - AWNING.hem)]);
    }
  }
  // at the end away from the flats' door, on the board's level
  const { hangs, flat } = bd.shop!, far = flat && Math.hypot(flat.at.x - a.x, flat.at.y - a.y) < door ? end - 0.12 : from + 0.12;
  if (hangs === 'cross') {
    // it stands out from the wall, to be read from along the street
    const c = new THREE.Color('#17a355'), y = board0 + 0.32, mid = 0.62, arm = 0.3, t = 0.1;
    const slab = (o0: number, o1: number, y0: number, y1: number, h: number, k: ThreeNs.Color): void => {
      const e = (s: number, o: number, v: number): [number, number, number] => at(far + s, o, v);
      for (const s of [-h, h]) quad(k, e(s, o0, y0), e(s, o1, y0), e(s, o1, y1), e(s, o0, y1));
      for (const o of [o0, o1]) quad(k, e(-h, o, y0), e(h, o, y0), e(h, o, y1), e(-h, o, y1));
      for (const v of [y0, y1]) quad(k, e(-h, o0, v), e(h, o0, v), e(h, o1, v), e(-h, o1, v));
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
      quad(colours[((k >> 1) + (j >> 1)) & 3], p(k, lo), p(k + 1, lo), p(k + 1, hi), p(k, hi));
    }
    for (const y of [y0 - 0.07, y0 + tall]) for (let k = 0; k < sides; k++) {
      const c = new THREE.Color('#c9b27a');
      quad(c, p(k, y, 1.3), p(k + 1, y, 1.3), p(k + 1, y + 0.07, 1.3), p(k, y + 0.07, 1.3));
      for (const v of [y, y + 0.07]) quad(c, p(k, v, 1.3), p(k + 1, v, 1.3), at(far, out, v), at(far, out, v));
    }
    block(new THREE.Color('#3a3f42'), far - 0.02, far + 0.02, y0 + tall, y0 + tall + 0.04, out);
  }
  return { at, y0: board0, y1: board1 };
}

/** The fronts of the shops among `buildings`. */
export function shopMeshes(THREE: Three, buildings: readonly SceneBuilding[], kit: Kit, hold: Hold): ThreeNs.Mesh[] {
  const all = new Fronts(), out: ThreeNs.Mesh[] = [];
  for (const bd of buildings) {
    if (!bd.shop) continue;
    const { at, y0, y1 } = addFront(THREE, all, bd);
    if (!bd.sign) continue;
    // the lettering, on a panel of the board's own colour
    const { from, to, paint, ink, serif } = bd.shop, m = (from + to) / 2;
    const half = Math.min((to - from) / 2 - 0.1, ((y1 - y0 - 0.06) * LETTERING) / 2), tall = (2 * half) / LETTERING, foot = (y0 + y1 - tall) / 2;
    // left to right as seen from outside: against the edge's way if the front is on its other side
    const [a, b] = bd.footprint, n = frontNormal(bd.footprint);
    const way = (b.x - a.x) * n.y - (b.y - a.y) * n.x > 0 ? half : -half;
    const p = [at(m - way, OUT.board + 0.01, foot), at(m + way, OUT.board + 0.01, foot), at(m + way, OUT.board + 0.01, foot + tall), at(m - way, OUT.board + 0.01, foot + tall)];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(p.flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    const s: ThreeNs.Mesh = new THREE.Mesh(g, hold.board(bd.sign, paint, ink, serif));
    s.userData = { kind: 'marker', plotId: bd.plotId, text: bd.sign, board: true };
    out.push(s);
  }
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
