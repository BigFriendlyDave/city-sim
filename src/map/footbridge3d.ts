// A station's footbridge: a walkway over the tracks between two landings on legs, and a covered stair down from each to its
// platform, all of green iron with glass over a solid rail.
import type * as ThreeNs from 'three';
import { flightAt } from '../street/footbridges';
import type { Scene, SceneFlight } from '../street/types';
import { Pen } from './hallpen';
import { Builder } from './roads3d';
import type { Kit } from './textures';

type Three = typeof ThreeNs;
type P3 = [number, number, number];
/** Over the floor: the top of the solid part of a side and of the glass, and the roof; how thick floor and roof are (m). */
const SOLID = 1, GLAZED = 2.15, ROOF = 2.5, THICK = 0.28, LID = 0.09;
/** Half a post and half a side's thickness, how far apart the posts are, and how far the roof reaches over the sides (m). */
const POST = 0.05, SIDE = 0.03, EVERY = 2.2, EAVES = 0.25;
/** The handrails down the middle and the sides of the stairs (m). */
const HAND = 0.92, BAR = 0.03;

export function footbridgeMeshes(THREE: Three, kit: Kit, scene: Scene): ThreeNs.Mesh[] {
  const iron = new Builder(), glass = new Builder(), lid = new Builder(), floor = new Builder(), stone = new Builder();
  const flat = (p: P3): [number, number] => [p[0], p[1]];
  for (const b of scene.footbridges ?? []) {
    const pen = new Pen(b), { deck, half } = b;
    /** A slab between two places at any slope, so thick downwards. */
    const slab = (to: Builder, a: P3, c: P3, across: [number, number], deep: number): void => {
      const [dx, dy] = across, at = (p: P3, s: number, z: number): P3 => [p[0] + dx * s, p[1] + dy * s, p[2] + z];
      for (const z of [0, -deep]) pen.quad(to, [at(a, 0, z), at(c, 0, z), at(c, 1, z), at(a, 1, z)], flat);
      for (const s of [0, 1]) pen.quad(to, [at(a, s, -deep), at(c, s, -deep), at(c, s, 0), at(a, s, 0)]);
      for (const p of [a, c]) pen.quad(to, [at(p, 0, -deep), at(p, 1, -deep), at(p, 1, 0), at(p, 0, 0)]);
    };
    /** One side from a to c, whose heights are the floor's there: solid, then glass, with posts up to the roof. */
    const side = (a: P3, c: P3): void => {
      const dx = c[0] - a[0], dy = c[1] - a[1], l = Math.hypot(dx, dy), n: [number, number] = [(-dy / l) * SIDE, (dx / l) * SIDE];
      const at = (p: P3, s: number, z: number): P3 => [p[0] + n[0] * s, p[1] + n[1] * s, p[2] + z];
      for (const s of [1, -1]) pen.quad(iron, [at(a, s, -THICK), at(c, s, -THICK), at(c, s, SOLID), at(a, s, SOLID)]);
      for (const z of [-THICK, SOLID]) pen.quad(iron, [at(a, -1, z), at(c, -1, z), at(c, 1, z), at(a, 1, z)], flat);
      for (const p of [a, c]) pen.quad(iron, [at(p, -1, -THICK), at(p, 1, -THICK), at(p, 1, SOLID), at(p, -1, SOLID)]);
      pen.quad(glass, [at(a, 0, SOLID), at(c, 0, SOLID), at(c, 0, GLAZED), at(a, 0, GLAZED)]);
      for (const s of [1, -1]) pen.quad(iron, [at(a, s, GLAZED), at(c, s, GLAZED), at(c, s, ROOF), at(a, s, ROOF)]);
      pen.quad(iron, [at(a, -1, GLAZED), at(c, -1, GLAZED), at(c, 1, GLAZED), at(a, 1, GLAZED)], flat);
      const k = Math.max(1, Math.round(l / EVERY));
      for (let i = 0; i <= k; i++) { const t = i / k, x = a[0] + dx * t, y = a[1] + dy * t, z = a[2] + (c[2] - a[2]) * t; pen.box(iron, x - POST, x + POST, y - POST, y + POST, z, z + ROOF); }
    };
    const leg = (x: number, y: number, z0: number, z1: number, r = 0.11): void => pen.box(iron, x - r, x + r, y - r, y + r, z0, z1);

    const ends = b.flights.map((t) => t.side * t.y1), y0 = Math.min(...ends), y1 = Math.max(...ends);
    pen.box(iron, -half, half, y0, y1, deck - THICK, deck);
    pen.quad(floor, [[-half, y0, deck + 0.01], [half, y0, deck + 0.01], [half, y1, deck + 0.01], [-half, y1, deck + 0.01]], flat);
    slab(lid, [-half - EAVES, y0 - EAVES, deck + ROOF + LID], [-half - EAVES, y1 + EAVES, deck + ROOF + LID], [2 * (half + EAVES), 0], LID);
    for (const y of ends) side([-half, y, deck], [half, y, deck]);
    for (const x of [half, -half]) {
      // open where a stair goes down
      let lo = y0, hi = y1;
      for (const t of b.flights) if (Math.sign(x) === t.dir) { if (t.side > 0) hi = t.y0; else lo = -t.y0; }
      side([x, lo, deck], [x, hi, deck]);
    }
    for (const t of b.flights) stair(t);

    function stair(t: SceneFlight): void {
      const X = (x: number): number => t.dir * (half + x), Y = (y: number): number => t.side * y, wide = t.y1 - t.y0, mid = (t.y0 + t.y1) / 2, top = (t.steps - t.rest) * t.tread;
      const stops = [0, top, top + t.landing, t.run], z = (x: number): number => t.foot + flightAt(t, x);
      for (const x of [-half, half]) for (const y of [t.y0 + 0.11, t.y1 - 0.11]) leg(x - Math.sign(x) * 0.11, Y(y), t.low, deck - THICK);
      for (const x of [top + 0.15, top + t.landing - 0.15]) for (const y of [t.y0 + 0.08, t.y1 - 0.08]) leg(X(x), Y(y), t.low, z(x) - THICK, 0.08);
      // the steps, over a sloping plate
      let x = 0, h = t.steps;
      for (let k = 0; k < t.steps; k++) {
        const from = t.foot + h * t.rise, to = from - t.rise, next = k + 1 === t.steps ? x : x + (k + 1 === t.steps - t.rest ? t.landing + t.tread : t.tread);
        pen.quad(stone, [[X(x), Y(t.y0), to], [X(x), Y(t.y1), to], [X(x), Y(t.y1), from], [X(x), Y(t.y0), from]]);
        if (next > x) pen.quad(floor, [[X(x), Y(t.y0), to], [X(next), Y(t.y0), to], [X(next), Y(t.y1), to], [X(x), Y(t.y1), to]], flat);
        x = next; h--;
      }
      for (let k = 1; k < stops.length; k++) {
        const a = stops[k - 1], c = stops[k];
        for (const y of [t.y0 + SIDE, t.y1 - SIDE]) side([X(a), Y(y), z(a)], [X(c), Y(y), z(c)]);
        slab(iron, [X(a), Y(t.y0), z(a) - 0.2], [X(c), Y(t.y0), z(c) - 0.2], [0, t.side * wide], 0.1);
        slab(lid, [X(a), Y(t.y0 - EAVES), z(a) + ROOF + LID], [X(c), Y(t.y0 - EAVES), z(c) + ROOF + LID], [0, t.side * (wide + 2 * EAVES)], LID);
        for (const y of [t.y0 + 0.12, mid, t.y1 - 0.12]) slab(stone, [X(a), Y(y) - BAR, z(a) + HAND + BAR], [X(c), Y(y) - BAR, z(c) + HAND + BAR], [0, 2 * BAR], 2 * BAR);
      }
      for (const q of [0.1, top / 2, top, top + t.landing, (top + t.landing + t.run) / 2, t.run]) pen.box(stone, X(q) - BAR, X(q) + BAR, Y(mid) - BAR, Y(mid) + BAR, z(q) - 0.1, z(q) + HAND);
      // the floor at its foot, as far as the platform's back, with a rail round the rest
      const open = t.till - t.turn, ring: P3[] = [[X(t.run), Y(t.y0), t.foot], [X(open), Y(t.y0), t.foot], ...t.inner.map((p): P3 => [X(p.x), Y(p.y), t.foot]), [X(t.till), Y(t.y1), t.foot], [X(t.run), Y(t.y1), t.foot]];
      pen.quad(floor, [[X(t.run), Y(t.y0), t.foot], [X(t.till), Y(t.y0), t.foot], [X(t.till), Y(t.y1), t.foot], [X(t.run), Y(t.y1), t.foot]], flat);
      t.inner.forEach((p, i) => { const q = t.inner[i + 1]; if (q) pen.quad(floor, [[X(p.x), Y(p.y), t.foot], [X(q.x), Y(q.y), t.foot], [X(q.x), Y(t.y0), t.foot], [X(p.x), Y(t.y0), t.foot]], flat); });
      ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; pen.quad(stone, [[p[0], p[1], t.low], [q[0], q[1], t.low], q, p]); });
      const rail = (a: P3, c: P3): void => {
        const l = Math.hypot(c[0] - a[0], c[1] - a[1]), k = Math.max(1, Math.round(l / 1.6)), along = Math.abs(c[0] - a[0]) > Math.abs(c[1] - a[1]);
        for (const up of [1.05, 0.55]) slab(iron, [a[0] - (along ? 0 : BAR), a[1] - (along ? BAR : 0), a[2] + up], [c[0] - (along ? 0 : BAR), c[1] - (along ? BAR : 0), c[2] + up], along ? [0, 2 * BAR] : [2 * BAR, 0], 2 * BAR);
        for (let i = 0; i <= k; i++) { const u = i / k, x = a[0] + (c[0] - a[0]) * u, y = a[1] + (c[1] - a[1]) * u; pen.box(iron, x - BAR, x + BAR, y - BAR, y + BAR, a[2] - 0.05, a[2] + 1.05); }
      };
      const out = t.y1 - 0.06, end = t.till - 0.06;
      rail([X(t.run), Y(out), t.foot], [X(end), Y(out), t.foot]);
      if (!t.ground) rail([X(end), Y(t.y0), t.foot], [X(end), Y(out), t.foot]);
      if (open - t.run > 0.3) rail([X(t.run), Y(t.y0 + 0.06), t.foot], [X(open), Y(t.y0 + 0.06), t.foot]);
    }
  }
  const out: ThreeNs.Mesh[] = [];
  for (const [to, part, material] of [
    [iron, 'iron', kit.plain('#3f6b58')], [glass, 'glass', kit.glass()], [lid, 'roof', kit.plain('#7d868c')], [floor, 'floor', kit.plain('#aca79d', { surface: 'paving' })], [stone, 'stone', kit.plain('#b9b4a8')],
  ] as const) {
    if (to.empty) continue;
    const m = new THREE.Mesh(to.build(THREE), material);
    m.userData = { kind: 'footbridge', part };
    out.push(m);
  }
  return out;
}
