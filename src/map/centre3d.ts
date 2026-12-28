// The outside of a shopping centre: its entrances, its shops' windows and the paving round it.
import type * as ThreeNs from 'three';
import type { SceneBuilding } from '../street/types';
import type { Three } from './street3d';
import { Pen, shade } from './fronts';
import type { Fronts } from './fronts';
import { addFront } from './shops3d';
import type { Hold, Kit } from './textures';

/** The height a shop's window is set out for, whatever the storeys of the centre (m). */
const STOREY = 4;
const FRAME = '#d5d8d8', INK = '#f7f4ea';
/** An entrance: its side piers, the height of its glass, its doors, the board with the name, and its canopy (m). */
const PIER = 0.7, GLASS = 5.6, DOORS = 2.5, BOARD = 1.35, CANOPY = { at: 2.75, thick: 0.18, out: 2.2 };
const OUT = { glass: 0.12, bar: 0.2, pier: 0.5, board: 0.45 };
const PANES = 6, BAR = 0.08;
/** How far the paving stands above the drawn ground (m): under the pavement, which stands higher. */
const PAVING_LIFT = 0.04;

export function addCentre(THREE: Three, to: Fronts, hold: Hold, bd: SceneBuilding): void {
  const c = bd.centre!, eaves = bd.base + bd.plinth + bd.height;
  const accent = new THREE.Color(c.accent), dark = new THREE.Color('#33383b'), pale = new THREE.Color(FRAME), steel = new THREE.Color('#b9bfc1');
  for (const u of c.units) {
    const len = Math.hypot(u.b.x - u.a.x, u.b.y - u.a.y);
    addFront(THREE, to, hold, { ...u, plotId: bd.plotId, edge: len, from: 0.15, to: len - 0.15, door: null, frame: FRAME, awning: null, hangs: null, storey: STOREY });
    // a rib up the wall beside each window
    const pen = new Pen(THREE, to, u.a, u.b, u.n);
    pen.block(shade(pale, 0.9), -0.12, 0.12, u.foot, eaves, 0.16);
  }
  for (const w of c.ways) {
    const pen = new Pen(THREE, to, w.a, w.b, w.n), { len } = pen, y = w.floor;
    const s0 = PIER, s1 = len - PIER, head = y + GLASS, top = head + BOARD;
    for (const s of [0, s1]) pen.block(accent, s, s + PIER, w.foot, top, OUT.pier, 0, true);
    pen.block(accent, s0, s1, head, top, OUT.board);
    pen.block(pale, -0.1, len + 0.1, top, top + 0.15, OUT.pier + 0.12);
    // the threshold, down to the lowest ground
    pen.block(steel, s0, s1, w.foot, y + 0.04, OUT.bar);
    pen.glass('hall', s0, s1, y, head, OUT.glass, 0, 1, 0, 1);
    const wide = (s1 - s0) / PANES;
    for (let k = 0; k <= PANES; k++) { const s = s0 + k * wide - (k === 0 ? 0 : k === PANES ? BAR : BAR / 2); pen.block(dark, s, s + BAR, y, head, OUT.bar); }
    for (const h of [y + DOORS, head - BAR]) pen.block(dark, s0, s1, h, h + BAR, OUT.bar);
    // the doors in the middle: a rail along the foot and a handle each side of where they meet
    pen.block(dark, s0 + wide, s1 - wide, y + 0.04, y + 0.2, OUT.bar);
    for (const k of [2, 4]) for (const d of [-0.16, 0.12]) { const s = s0 + k * wide + d; pen.block(steel, s, s + 0.04, y + 0.8, y + 1.5, OUT.bar + 0.07); }
    pen.block(steel, 0.2, len - 0.2, y + CANOPY.at, y + CANOPY.at + CANOPY.thick, CANOPY.out, 0, true);
    if (bd.sign) pen.name(hold, bd.plotId, bd.sign, c.accent, INK, false, s0, s1, head, top, OUT.board);
  }
  // a band of colour along the top of the walls
  bd.footprint.forEach((p, i) => {
    const q = bd.footprint[(i + 1) % bd.footprint.length], w = c.ways.find((v) => Math.abs((q.x - p.x) * (v.a.y - p.y) - (q.y - p.y) * (v.a.x - p.x)) < 1);
    if (w) new Pen(THREE, to, p, q, w.n).block(accent, 0, Math.hypot(q.x - p.x, q.y - p.y), eaves - 0.5, eaves + 0.25, 0.2);
  });
}

/** The paving round the centres in view, on the drawn ground. */
export function pavingMesh(THREE: Three, buildings: readonly SceneBuilding[], kit: Kit): ThreeNs.Mesh[] {
  const pos: number[] = [], uv: number[] = [], index: number[] = [];
  for (const bd of buildings) for (const { along, pts, z } of bd.centre?.paving ?? []) {
    const first = pos.length / 3, o = bd.footprint[0];
    pts.forEach((p, i) => { pos.push(p.x, z[i] + PAVING_LIFT, p.y); uv.push(p.x - o.x, p.y - o.y); });
    for (let i = first; i + along < first + pts.length; i++) if ((i - first + 1) % along) index.push(i, i + 1, i + along + 1, i, i + along + 1, i + along);
  }
  if (!pos.length) return [];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const m: ThreeNs.Mesh = new THREE.Mesh(g, kit.plain('#b3aea2', { surface: 'paving', offset: 1 }));
  m.userData = { kind: 'paving' };
  return [m];
}
