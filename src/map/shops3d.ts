// Shop fronts: every painted part of every front in view is one mesh, and the glass another, so that a shopping street
// costs little more to draw than any other. Only the lettering is a mesh for each shop.
import type * as ThreeNs from 'three';
import type { SceneBuilding } from '../street/types';
import { frontNormal } from '../street/looks';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';

/** Heights as shares of the ground floor's: the board's foot and top. The glass starts `RISER` above the floor (m). */
const BOARD0 = 0.72, BOARD1 = 0.9;
const RISER = 0.5, DOOR_HALF = 0.5, DOOR_H = 2.1;
const PILASTER = 0.2, BAR = 0.06, PANE = 1.5;
/** How far each part stands out from the wall (m). */
const OUT = { glass: 0.05, bar: 0.09, riser: 0.11, pilaster: 0.15, board: 0.2, cornice: 0.28 };
/** The lettering's shape: how many times as wide as it is high. */
export const LETTERING = 8;

/** Boxes and panes put together for all the fronts of a scene. */
class Fronts {
  pos: number[] = []; col: number[] = [];
  gpos: number[] = []; guv: number[] = [];
}

/** A colour `f` times as bright. */
const shade = (c: ThreeNs.Color, f: number): ThreeNs.Color => c.clone().multiplyScalar(f);

function addFront(THREE: Three, to: Fronts, bd: SceneBuilding): { at: (s: number, out: number, y: number) => [number, number, number]; y0: number; y1: number } {
  const { from, to: end, door, paint } = bd.shop!;
  const [a, b] = bd.footprint, n = frontNormal(bd.footprint);
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1, ux = (b.x - a.x) / len, uy = (b.y - a.y) / len;
  const at = (s: number, out: number, y: number): [number, number, number] => [a.x + ux * s + n.x * out, y, a.y + uy * s + n.y * out];
  const floor = bd.base + bd.plinth, storey = bd.height / bd.storeys;
  const board0 = floor + BOARD0 * storey, board1 = floor + BOARD1 * storey;
  const quad = (c: ThreeNs.Color, ...p: [number, number, number][]): void => {
    for (const i of [0, 1, 2, 0, 2, 3]) { to.pos.push(...p[i]); to.col.push(c.r, c.g, c.b); }
  };
  /** A block on the wall, without its back. */
  const block = (c: ThreeNs.Color, s0: number, s1: number, y0: number, y1: number, out: number): void => {
    const q = (s: number, o: number, y: number): [number, number, number] => at(s, o, y);
    quad(c, q(s0, out, y0), q(s1, out, y0), q(s1, out, y1), q(s0, out, y1));
    quad(c, q(s0, 0, y1), q(s1, 0, y1), q(s1, out, y1), q(s0, out, y1));
    quad(c, q(s0, 0, y0), q(s1, 0, y0), q(s1, out, y0), q(s0, out, y0));
    for (const s of [s0, s1]) quad(c, q(s, 0, y0), q(s, out, y0), q(s, out, y1), q(s, 0, y1));
  };
  /** Glass between two bars: its picture's u counts panes from the door, v goes from its foot to its top. */
  const glass = (s0: number, s1: number, y0: number, y1: number, v0: number, v1: number): void => {
    const p: [number, number, number][] = [at(s0, OUT.glass, y0), at(s1, OUT.glass, y0), at(s1, OUT.glass, y1), at(s0, OUT.glass, y1)];
    const uv = [[0, v0], [1, v0], [1, v1], [0, v1]];
    for (const i of [0, 1, 2, 0, 2, 3]) { to.gpos.push(...p[i]); to.guv.push(...uv[i]); }
  };

  const colour = new THREE.Color(paint), panel = shade(colour, 0.8);
  for (const s of [from, end - PILASTER]) block(colour, s, s + PILASTER, bd.base, board0, OUT.pilaster);
  block(colour, from, end, board0, board1, OUT.board);
  block(panel, from - 0.04, end + 0.04, board1, board1 + 0.09, OUT.cornice);
  const sill = floor + RISER, head = board0 - BAR;
  const bays: [number, number][] = [[from + PILASTER, door - DOOR_HALF], [door + DOOR_HALF, end - PILASTER]];
  for (const [s0, s1] of bays) {
    if (s1 - s0 < 0.15) { block(colour, s0, s1, bd.base, board0, OUT.bar); continue; }
    block(panel, s0, s1, bd.base, sill - BAR, OUT.riser);
    block(colour, s0, s1, sill - BAR, sill, OUT.pilaster);
    block(colour, s0, s1, head, board0, OUT.bar);
    const panes = Math.max(1, Math.round((s1 - s0) / PANE)), w = (s1 - s0) / panes;
    for (let k = 0; k <= panes; k++) {
      const s = s0 + k * w, l = k === 0 ? s : k === panes ? s - BAR : s - BAR / 2;
      block(colour, l, l + BAR, sill, head, OUT.bar);
      if (k < panes) glass(s, s + w, sill, head, 0, 1);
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
  glass(d0 + rail, d1 - rail, floor + 0.3, top - rail, 0.55, 0.95);
  glass(d0, d1, top, head, 0.9, 1);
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
  const paint = new THREE.BufferGeometry();
  paint.setAttribute('position', new THREE.Float32BufferAttribute(all.pos, 3));
  paint.setAttribute('color', new THREE.Float32BufferAttribute(all.col, 3));
  paint.computeVertexNormals();
  const panes = new THREE.BufferGeometry();
  panes.setAttribute('position', new THREE.Float32BufferAttribute(all.gpos, 3));
  panes.setAttribute('uv', new THREE.Float32BufferAttribute(all.guv, 2));
  panes.computeVertexNormals();
  const p: ThreeNs.Mesh = new THREE.Mesh(paint, kit.painted()), w: ThreeNs.Mesh = new THREE.Mesh(panes, kit.display());
  p.userData = { kind: 'shopfront', part: 'paint' };
  w.userData = { kind: 'shopfront', part: 'glass' };
  out.push(p, w);
  return out;
}
