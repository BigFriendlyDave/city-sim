// A depot beside the railway (street/depots.ts): gravel, sidings with their wires, a brick shed and a fence round it all. The trains
// that stand in it are drawn with the others (trams3d.ts).
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { Depot } from '../model/types';
import { FENCE, YARD, depotPoint } from '../street/depots';
import type { Scene } from '../street/types';
import { Builder, ribbon } from './roads3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';
import { BED_TOP, RAIL_AT, RAIL_TOP, RAIL_W, SLEEPER_GAP, SLEEPER_TOP } from './tracks3d';
import { TRAIN_WIRE } from './wires3d';

/** Half the width of a siding's stones; the gravel between them, over the ground (m). */
const BED = 1.75, GRAVEL = 0.07;
/** The shed's eaves and its ridge over the rails' foot, the top of its doorways, and half the thickness of its walls (m). */
const EAVES = 6.2, RIDGE = 8.8, DOOR = 5.5, THICK = 0.2;
/** Where a frame over the sidings holds their wires, along them, and its height (m). */
const FRAMES = [66, 86, 104, 163], FRAME = 6.3;
/** The fence: its height, from pale to pale and from post to post, and how far it stops short of a track (m). */
const PALING = { tall: 2.1, every: 0.3, post: 3, gate: 2.3 } as const;
/** A pair of sleepers no nearer than this to another track's (m). */
const JOINED = 1.4;

type Bar = [number, number, number, number, number, number];
class Yard {
  constructor(readonly d: Depot) {}
  /** The height of a point of it, `h` over the rails' foot. */
  z(x: number, h: number): number { return this.d.base + this.d.rise * x + h; }
  v(b: Builder, x: number, y: number, h: number, u = x + y, w = h): number { const p = depotPoint(this.d, x, y); return b.vert(p.x, p.y, this.z(x, h), u, w); }
  quad(b: Builder, p: [number, number, number][], flat = false): void {
    const [a, c, d, e] = p.map(([x, y, h]) => (flat ? this.v(b, x, y, h, x, y) : this.v(b, x, y, h)));
    b.quad(0, a, c, d, e);
  }
  box(b: Builder, [x0, x1, y0, y1, h0, h1]: Bar): void {
    for (const y of [y0, y1]) this.quad(b, [[x0, y, h0], [x1, y, h0], [x1, y, h1], [x0, y, h1]]);
    for (const x of [x0, x1]) this.quad(b, [[x, y0, h0], [x, y1, h0], [x, y1, h1], [x, y0, h1]]);
    for (const h of [h0, h1]) this.quad(b, [[x0, y0, h], [x1, y0, h], [x1, y1, h], [x0, y1, h]], true);
  }
}

export function depotMeshes(THREE: Three, kit: Kit, hold: Hold, scene: Scene, sq: Square): ThreeNs.Object3D[] {
  const out: ThreeNs.Object3D[] = [];
  const inside = (p: Vec2): boolean => p.x >= sq.x0 && p.x <= sq.x1 && p.y >= sq.y0 && p.y <= sq.y1;
  for (const d of scene.depots ?? []) {
    const yard = new Yard(d), at = (x: number, y: number): Vec2 => depotPoint(d, x, y);
    const gravel = new Builder(), stones = new Builder(), sleepers = new Builder(), steel = new Builder(), rust = new Builder(), brick = new Builder(), roof = new Builder(), sky = new Builder(), stone = new Builder(), iron = new Builder(), red = new Builder(), floor = new Builder();
    const wires: number[] = [];
    // the gravel, a strip at a time
    const xs: number[] = [];
    for (let x: number = YARD.from; x <= YARD.to + 0.01; x += (YARD.to - YARD.from) / 24) xs.push(x);
    const line = xs.map((x) => at(x, 0)), high = xs.map((x) => yard.z(x, 0));
    ribbon(gravel, 0, line, sq, d.side * FENCE, high, d.side * d.wide, high, GRAVEL);

    // rails, sleepers and wires
    const rail = scene.lines.find((l) => l.route === `${d.edge}`);
    d.tracks.forEach((t, k) => {
      ribbon(stones, 0, t.pts, sq, -BED, t.z, BED, t.z, BED_TOP - 0.01 - k * 0.004);
      for (const s of [1, -1]) {
        const a = s * RAIL_AT - RAIL_W / 2, b = a + RAIL_W;
        ribbon(steel, 0, t.pts, sq, a, t.z, b, t.z, RAIL_TOP);
        for (const x of [a, b]) ribbon(rust, 0, t.pts, sq, x, t.z, x, t.z, BED_TOP - 0.03, undefined, RAIL_TOP - BED_TOP + 0.03);
      }
      let s0 = 0;
      for (let i = 1; i < t.pts.length; i++) {
        const a = t.pts[i - 1], b = t.pts[i], len = Math.hypot(b.x - a.x, b.y - a.y), dx = (b.x - a.x) / len, dy = (b.y - a.y) / len, start = s0;
        s0 += len;
        if (inside(a) && inside(b)) wires.push(a.x, t.z[i - 1] + TRAIN_WIRE, a.y, b.x, t.z[i] + TRAIN_WIRE, b.y);
        for (let n = Math.ceil(start / SLEEPER_GAP); n * SLEEPER_GAP < s0; n++) {
          const u = n * SLEEPER_GAP - start, p = { x: a.x + dx * u, y: a.y + dy * u };
          if (!inside(p) || d.tracks.slice(0, k).some((o) => projectToPolyline(o.pts, p).dist < JOINED) || (rail && projectToPolyline(rail.pts, p).dist < 1.7 + JOINED)) continue;
          const z = t.z[i - 1] + ((t.z[i] - t.z[i - 1]) * u) / len, v = (f: number, r: number, h: number): number => sleepers.vert(p.x + dx * f * 0.125 - dy * r * 1.25, p.y + dy * f * 0.125 + dx * r * 1.25, z + h);
          sleepers.quad(0, v(-1, -1, SLEEPER_TOP), v(1, -1, SLEEPER_TOP), v(1, 1, SLEEPER_TOP), v(-1, 1, SLEEPER_TOP));
          for (const f of [1, -1]) sleepers.quad(0, v(f, -1, BED_TOP - 0.03), v(f, 1, BED_TOP - 0.03), v(f, 1, SLEEPER_TOP), v(f, -1, SLEEPER_TOP));
        }
      }
      // it ends at buffers
      const e = YARD.end;
      if (inside(at(e, t.y))) {
        yard.box(red, [e, e + 0.3, t.y - 1.25, t.y + 1.25, RAIL_TOP + 0.74, RAIL_TOP + 1.16]);
        for (const s of [1, -1]) yard.box(iron, [e + 0.05, e + 0.25, t.y + s * RAIL_AT - 0.08, t.y + s * RAIL_AT + 0.08, 0, RAIL_TOP + 1.05]);
      }
    });

    // frames across the sidings, that the wires hang from; those in the shed hang from its roof
    const last = Math.max(...d.tracks.filter((t) => t.y < d.shed.y0).map((t) => t.y));
    for (const x of FRAMES) {
      if (!inside(at(x, FENCE)) || !inside(at(x, d.wide))) continue;
      const by = x > YARD.shed ? (last + d.shed.y0) / 2 + 0.8 : d.wide - 0.7, held = d.tracks.filter((t) => t.y < by);
      for (const y of [FENCE + 0.5, by]) yard.box(iron, [x - 0.12, x + 0.12, y - 0.12, y + 0.12, -0.3, FRAME + 0.25]);
      yard.box(iron, [x - 0.09, x + 0.09, FENCE + 0.5, by, FRAME, FRAME + 0.22]);
      for (const t of held) {
        // where the track is there
        let y = t.y;
        for (let i = 1; i < t.pts.length; i++) { const [a, b] = [t.pts[i - 1], t.pts[i]].map((p) => ({ x: (p.x - d.at.x) * d.along.x + (p.y - d.at.y) * d.along.y, y: d.side * ((p.y - d.at.y) * d.along.x - (p.x - d.at.x) * d.along.y) })); if (a.x <= x && x < b.x) y = a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x); }
        yard.box(iron, [x - 0.03, x + 0.03, y - 0.03, y + 0.03, TRAIN_WIRE, FRAME]);
      }
    }

    // the shed: brick walls with tall windows, open to the sidings, under a pitched roof with skylights
    const { y0, y1 } = d.shed, [x0, x1] = [YARD.shed, YARD.shedTo], mid = (y0 + y1) / 2, own = d.tracks.filter((t) => t.y > y0);
    if (inside(at((x0 + x1) / 2, mid))) {
      yard.quad(floor, [[x0, y0, BED_TOP + 0.02], [x1, y0, BED_TOP + 0.02], [x1, y1, BED_TOP + 0.02], [x0, y1, BED_TOP + 0.02]], true);
      const bays = 10, bay = (x1 - x0) / bays;
      for (const y of [y0, y1]) {
        yard.box(brick, [x0, x1, y - THICK, y + THICK, -0.6, 1.6]);
        yard.box(brick, [x0, x1, y - THICK, y + THICK, 4.6, EAVES]);
        for (let k = 0; k <= bays; k++) yard.box(brick, [Math.max(x0, x0 + k * bay - 1.2), Math.min(x1, x0 + k * bay + 1.2), y - THICK - 0.08, y + THICK + 0.08, -0.6, EAVES]);
        for (let k = 0; k < bays; k++) { const a = x0 + k * bay + 1.2, b = a + bay - 2.4; yard.quad(sky, [[a, y, 1.6], [b, y, 1.6], [b, y, 4.6], [a, y, 4.6]]); for (const h of [2.6, 3.6]) yard.box(iron, [a, b, y - 0.04, y + 0.04, h - 0.03, h + 0.03]); yard.box(iron, [(a + b) / 2 - 0.03, (a + b) / 2 + 0.03, y - 0.04, y + 0.04, 1.6, 4.6]); }
      }
      for (const x of [x0, x1]) {
        const front = x === x0, a = x - THICK, b = x + THICK;
        // the front is open but for a pier between the tracks; the back has a wall
        if (front) for (let k = 1; k < own.length; k++) { const y = (own[k - 1].y + own[k].y) / 2; yard.box(brick, [a, b, y - 0.35, y + 0.35, -0.6, DOOR]); } else yard.box(brick, [a, b, y0, y1, -0.6, DOOR]);
        yard.box(brick, [a, b, y0, y1, DOOR, EAVES]);
        yard.box(stone, [a - 0.05, b + 0.05, y0, y1, DOOR - 0.02, DOOR + 0.3]);
        for (const p of [a, b]) yard.quad(brick, [[p, y0, EAVES], [p, y1, EAVES], [p, mid, RIDGE], [p, mid, RIDGE]]);
      }
      for (const s of [1, -1]) {
        const edge = mid + s * ((y1 - y0) / 2 + 0.6), low = EAVES - ((RIDGE - EAVES) * 0.6) / ((y1 - y0) / 2), on = (t: number): [number, number] => [edge + (mid - edge) * t, low + (RIDGE - low) * t];
        const pane = (b: Builder, a: number, c: number, t0: number, t1: number, lift = 0): void => { const [p, h] = on(t0), [q, g] = on(t1); yard.quad(b, [[a, p, h + lift], [c, p, h + lift], [c, q, g + lift], [a, q, g + lift]]); };
        for (let k = 0; k < bays; k++) {
          const a = x0 + k * bay - (k ? 0 : 0.6), c = x0 + (k + 1) * bay + (k < bays - 1 ? 0 : 0.6), l = x0 + (k + 0.25) * bay, r = x0 + (k + 0.75) * bay;
          pane(roof, a, c, 0, 0.4); pane(roof, a, l, 0.4, 0.8); pane(sky, l, r, 0.4, 0.8); pane(roof, r, c, 0.4, 0.8); pane(roof, a, c, 0.8, 1);
        }
        yard.box(iron, [x0 - 0.6, x1 + 0.6, Math.min(edge, edge + s * 0.14), Math.max(edge, edge + s * 0.14), low - 0.12, low + 0.04]);
      }
      const board = new THREE.Mesh(new THREE.PlaneGeometry(6, 0.75), hold.board(d.name, '#1d3f72', '#ffffff', false)), p = at(x0 - THICK - 0.1, mid);
      board.position.set(p.x, yard.z(x0, 6.75), p.y);
      board.rotation.y = Math.atan2(-d.along.x, -d.along.y);
      board.userData = { kind: 'depot', part: 'name', text: d.name, board: true };
      out.push(board);
    }

    // the fence, open where the tracks come in
    const pales: [number, number, boolean][] = [], corners: Vec2[] = [{ x: YARD.from, y: FENCE }, { x: YARD.to, y: FENCE }, { x: YARD.to, y: d.wide }, { x: YARD.from, y: d.wide }];
    corners.forEach((a, i) => {
      const b = corners[(i + 1) % 4], len = Math.hypot(b.x - a.x, b.y - a.y), n = Math.round(len / PALING.every), posts = Math.round(PALING.post / PALING.every);
      const spot = (t: number): [number, number] => [a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t], clear = (t: number): boolean => { const p = at(...spot(t)); return inside(p) && !d.tracks.some((q) => projectToPolyline(q.pts, p).dist < PALING.gate); };
      for (let k = 0; k < n; k++) {
        if (!clear(k / n)) continue;
        const [x, y] = spot(k / n);
        pales.push([x, y, k % posts === 0 || !clear((k - 1) / n)]);
        if (!clear((k + 1) / n)) continue;
        const [u, w] = spot((k + 1) / n);
        for (const h of [0.4, 1.75]) yard.quad(iron, [[x, y, h], [u, w, h], [u, w, h + 0.06], [x, y, h + 0.06]]);
      }
    });
    if (pales.length) {
      const m = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), kit.plain('#5f7168'), pales.length), to = new THREE.Matrix4(), turn = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -Math.atan2(d.along.y, d.along.x));
      pales.forEach(([x, y, post], i) => { const p = at(x, y), tall = PALING.tall + (post ? 0.1 : 0) + 0.3; m.setMatrixAt(i, to.compose(new THREE.Vector3(p.x, yard.z(x, tall / 2 - 0.3), p.y), turn, new THREE.Vector3(post ? 0.09 : 0.045, tall, post ? 0.09 : 0.045))); });
      m.userData = { kind: 'depot', part: 'fence' };
      out.push(m);
    }

    for (const [b, part, material] of [
      [gravel, 'gravel', kit.plain('#a39c90', { surface: 'gravel' })], [stones, 'stones', kit.plain('#8f877b', { surface: 'gravel' })], [sleepers, 'sleepers', kit.plain('#5a4c40')], [steel, 'rails', kit.plain('#b4b8ba', { offset: 5 })], [rust, 'rail_sides', kit.plain('#63483a')],
      [brick, 'wall', kit.plain('#9a5a45', { surface: 'brick' })], [stone, 'stone', kit.plain('#cdbf9f', { surface: 'stone' })], [roof, 'roof', kit.plain('#6f777c')], [sky, 'glass', kit.glass()], [iron, 'iron', kit.plain('#4c5a56')], [red, 'buffers', kit.plain('#b3322a')], [floor, 'floor', kit.plain('#98958e', { surface: 'paving' })],
    ] as const) {
      if (b.empty) continue;
      const m = new THREE.Mesh(b.build(THREE), material);
      m.userData = { kind: 'depot', part, ...(part === 'glass' ? { board: true } : {}) };
      out.push(m);
    }
    if (wires.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
      const m = new THREE.LineSegments(g, kit.wire());
      m.userData = { kind: 'wire' };
      out.push(m);
    }
  }
  return out;
}
