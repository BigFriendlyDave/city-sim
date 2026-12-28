// Blocks, panes and pictures put together on the outside of a wall: what shop fronts, shopping centres and offices are made of.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import type { Display } from './displays';
import type { Hold } from './textures';
import type { Three } from './street3d';

type P3 = [number, number, number];

/** Everything put on the walls of a scene, by what it is drawn with. */
export class Fronts {
  pos: number[] = []; col: number[] = [];
  /** What casts a shadow: awnings and canopies. */
  apos: number[] = []; acol: number[] = [];
  /** The glass, by what is behind it. */
  glass = new Map<Display, { pos: number[]; uv: number[] }>();
  /** Names, a mesh each. */
  names: ThreeNs.Mesh[] = [];
}

/** A colour `f` times as bright. */
export const shade = (c: ThreeNs.Color, f: number): ThreeNs.Color => c.clone().multiplyScalar(f);
/** The lettering's shape: how many times as wide as it is high. */
export const LETTERING = 8;

/** Draws on the wall from a to b, whose outside is towards n: `s` is metres along it, `out` from it, `y` up. */
export class Pen {
  readonly len: number;
  private ux: number;
  private uy: number;
  /** Does the wall run left to right as seen from outside? */
  readonly rightward: boolean;
  constructor(private THREE: Three, private to: Fronts, private a: Vec2, b: Vec2, private n: Vec2) {
    this.len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    this.ux = (b.x - a.x) / this.len;
    this.uy = (b.y - a.y) / this.len;
    this.rightward = (b.x - a.x) * n.y - (b.y - a.y) * n.x > 0;
  }
  at(s: number, out: number, y: number): P3 { return [this.a.x + this.ux * s + this.n.x * out, y, this.a.y + this.uy * s + this.n.y * out]; }
  quad(c: ThreeNs.Color, p: P3[], casts = false): void {
    const pos = casts ? this.to.apos : this.to.pos, col = casts ? this.to.acol : this.to.col;
    for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(...p[i]); col.push(c.r, c.g, c.b); }
  }
  /** A block from s0 to s1 and y0 to y1, `out` from the wall, without its back; from `from` if it stands clear of the wall. */
  block(c: ThreeNs.Color, s0: number, s1: number, y0: number, y1: number, out: number, from = 0, casts = false): void {
    this.quad(c, [this.at(s0, out, y0), this.at(s1, out, y0), this.at(s1, out, y1), this.at(s0, out, y1)], casts);
    for (const y of [y1, y0]) this.quad(c, [this.at(s0, from, y), this.at(s1, from, y), this.at(s1, out, y), this.at(s0, out, y)], casts);
    for (const s of [s0, s1]) this.quad(c, [this.at(s, from, y0), this.at(s, out, y0), this.at(s, out, y1), this.at(s, from, y1)], casts);
  }
  /** Glass `out` from the wall, with the part of a picture from u0 to u1 as seen from outside, left to right, and v0 to v1. */
  glass(kind: Display, s0: number, s1: number, y0: number, y1: number, out: number, u0: number, u1: number, v0: number, v1: number): void {
    let g = this.to.glass.get(kind);
    if (!g) this.to.glass.set(kind, (g = { pos: [], uv: [] }));
    const p = [this.at(s0, out, y0), this.at(s1, out, y0), this.at(s1, out, y1), this.at(s0, out, y1)];
    const [l, r] = this.rightward ? [u0, u1] : [u1, u0], uv = [[l, v0], [r, v0], [r, v1], [l, v1]];
    for (const i of [0, 1, 2, 0, 2, 3]) { g.pos.push(...p[i]); g.uv.push(...uv[i]); }
  }
  /** A name in the middle of the board from s0 to s1 and y0 to y1, as large as it fits, just proud of `out`. */
  name(hold: Hold, plotId: string, text: string, paint: string, ink: string, serif: boolean, s0: number, s1: number, y0: number, y1: number, out: number): void {
    const m = (s0 + s1) / 2;
    const half = Math.min((s1 - s0) / 2 - 0.1, ((y1 - y0 - 0.06) * LETTERING) / 2), tall = (2 * half) / LETTERING, foot = (y0 + y1 - tall) / 2;
    this.picture(hold.board(text, paint, ink, serif), { kind: 'marker', plotId, text, board: true }, m - half, m + half, foot, foot + tall, out);
  }
  /** A picture over the board from s0 to s1 and y0 to y1, just proud of `out`: a mesh of its own. */
  picture(material: ThreeNs.Material, userData: object, s0: number, s1: number, y0: number, y1: number, out: number): void {
    const { THREE } = this, o = out + 0.01;
    // left to right as seen from outside
    const [l, r] = this.rightward ? [s0, s1] : [s1, s0];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([this.at(l, o, y0), this.at(r, o, y0), this.at(r, o, y1), this.at(l, o, y1)].flat(), 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    const s: ThreeNs.Mesh = new THREE.Mesh(g, material);
    s.userData = userData;
    this.to.names.push(s);
  }
}
