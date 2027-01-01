// The clocks of the streets and stations, which show the city's time, and the boards in the stations, which list the trains.
import type * as ThreeNs from 'three';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City } from '../model/types';
import { dueIn, nextCalls } from '../street/calls';
import type { Call } from '../street/calls';
import { FRONT, THICK, WALL } from '../street/hall';
import { PLATFORM } from '../street/platforms';
import type { Scene } from '../street/types';
import { CLOCK_POST, Faces, block } from './furniture3d';
import type { P3 } from './furniture3d';
import { CLOCK } from './entrance3d';
import { GABLE_CLOCK, RIB, RISE, SPRING } from './hall3d';
import type { Three } from './street3d';
import type { Kit, Screen } from './textures';

/** The big boards in a hall, and the small one over each platform: width, height and foot over the floor (m), and lines. */
const BIG = { wide: 2.8, tall: 2.1, foot: 1.35, lines: 6 }, SMALL = { wide: 1.8, tall: 0.675, foot: 2.35, lines: 3 };
/** The hanging clock of a hall, and that over a small board. */
const HUNG = { r: 1.1, over: 3.4 }, LITTLE = 0.3;
const INK = '#ffc64a', PANEL = '#11161a', IRON = '#26382f';

export interface Clocks {
  all: ThreeNs.Group;
  street(scene: Scene): void;
  /** Puts them all right for a minute of the day and the trains' time (s); whether any looks different. */
  tell(minute: number, t: number): boolean;
  any(): boolean;
  /** How many faces there are, and what each board says: its title, the time, and a line for each train. */
  shown(): { faces: number; boards: { title: string; said: string }[] };
  dispose(): void;
}

export const timeText = (minute: number): string => `${`${Math.floor(minute / 60) % 24}`.padStart(2, '0')}:${`${Math.floor(minute) % 60}`.padStart(2, '0')}`;
/** How far round the hands are from twelve (radians). */
export const handsAt = (minute: number): { hour: number; minute: number } => ({ hour: ((minute % 720) / 720) * 2 * Math.PI, minute: ((minute % 60) / 60) * 2 * Math.PI });

export function makeClocks(THREE: Three, kit: Kit, city: City): Clocks {
  const all = new THREE.Group();
  let hold = kit.hold(), made: ThreeNs.BufferGeometry[] = [];
  let hands: { hour: ThreeNs.Mesh; minute: ThreeNs.Mesh }[] = [];
  let boards: { screen: Screen; said: string; meshes: ThreeNs.Mesh[]; read(t: number): Call[]; title: string; platform: boolean; lines: number }[] = [];
  let shown = -1;

  // a face of radius 1, facing +x: whoever reads it has -z on the right
  const at = (r: number, a: number, x: number): P3 => [x, Math.cos(a) * r, -Math.sin(a) * r];
  const face = ((): ThreeNs.BufferGeometry => {
    const f = new Faces(THREE), round = (r: number, x: number): P3[] => Array.from({ length: 32 }, (_, k) => at(r, (k * Math.PI) / 16, x));
    f.face('#1e2224', ...round(1.08, 0));
    f.face('#f4f1e6', ...round(0.95, 0.025));
    for (let k = 0; k < 12; k++) {
      const a = (k * Math.PI) / 6, w = k % 3 ? 0.022 : 0.045, from = k % 3 ? 0.78 : 0.7;
      f.face('#1e2224', at(from, a - w / from, 0.045), at(0.88, a - w / 0.88, 0.045), at(0.88, a + w / 0.88, 0.045), at(from, a + w / from, 0.045));
    }
    return f.build();
  })();
  const hand = (long: number, wide: number, x: number): ThreeNs.BufferGeometry => {
    const f = new Faces(THREE);
    f.face('#1e2224', [x, -0.14, wide], [x, long * 0.92, wide * 0.6], [x, long, 0], [x, long * 0.92, -wide * 0.6], [x, -0.14, -wide]);
    return f.build();
  };
  const hour = hand(0.52, 0.055, 0.065), minute = hand(0.82, 0.038, 0.085);

  /** A clock's face at a height, towards a unit vector on the map. */
  const clock = (p: Vec2, z: number, to: Vec2, r: number, where: string): void => {
    const g = new THREE.Group(), paint = kit.painted(), h = new THREE.Mesh(hour, paint), m = new THREE.Mesh(minute, paint);
    g.add(new THREE.Mesh(face, paint), h, m);
    g.position.set(p.x, z, p.y);
    g.rotation.y = -Math.atan2(to.y, to.x);
    g.scale.setScalar(r);
    g.userData = { kind: 'clock', where };
    all.add(g);
    hands.push({ hour: h, minute: m });
  };
  /** Metalwork in the directions of a place: +x towards `to`. */
  const iron = (p: Vec2, z: number, to: Vec2, draw: (f: Faces) => void): void => {
    const f = new Faces(THREE);
    draw(f);
    const g = f.build(), m = new THREE.Mesh(g, kit.painted());
    made.push(g);
    m.position.set(p.x, z, p.y);
    m.rotation.y = -Math.atan2(to.y, to.x);
    m.userData = { kind: 'clock', part: 'iron' };
    m.castShadow = true;
    all.add(m);
  };
  /** The same board at each of some places, by its middle and which way it looks. */
  const board = (key: string, size: { wide: number; tall: number; lines: number }, title: string, platform: boolean, places: { p: Vec2; z: number; to: Vec2 }[], read: (t: number) => Call[]): void => {
    const screen = hold.screen(key, 512, Math.round((512 * size.tall) / size.wide), PANEL), g = new THREE.PlaneGeometry(size.wide, size.tall);
    made.push(g);
    const meshes = places.map(({ p, z, to }) => {
      const m = new THREE.Mesh(g, screen.material);
      m.position.set(p.x, z, p.y);
      m.rotation.y = Math.atan2(to.x, to.y);
      m.userData = { kind: 'train_board', title };
      all.add(m);
      return m;
    });
    boards.push({ screen, said: '', meshes, read, title, platform, lines: size.lines });
  };

  const paint = (b: typeof boards[number], calls: Call[], time: string): void => b.screen.paint((g, w, h) => {
    const row = h / (b.lines + 1), big = Math.round(row * 0.62), cut = b.platform ? w - 16 : w - 122;
    g.fillStyle = PANEL;
    g.fillRect(0, 0, w, h);
    g.textBaseline = 'middle';
    g.fillStyle = '#26323b';
    g.fillRect(0, 0, w, row);
    g.fillStyle = '#ffffff';
    g.font = `bold ${big}px sans-serif`;
    g.textAlign = 'left';
    g.fillText(b.title, 16, row * 0.54, w * 0.45);
    if (!b.platform) { g.font = `${Math.round(big * 0.62)}px sans-serif`; g.textAlign = 'center'; g.fillText('Platform', cut - 34, row * 0.58); g.font = `bold ${big}px sans-serif`; }
    g.textAlign = 'right';
    g.fillText(time, w - 12, row * 0.54);
    calls.forEach((c, k) => {
      const y = (k + 1.52) * row, due = dueIn(c.due);
      g.fillStyle = c.colour;
      g.fillRect(12, y - row * 0.3, 12, row * 0.6);
      g.fillStyle = INK;
      g.font = `${big}px sans-serif`;
      g.textAlign = 'right';
      g.fillText(due, w - 12, y);
      g.textAlign = 'left';
      g.fillText(c.place, 34, y, (b.platform ? w - 140 : cut - 64) - 34);
      if (!b.platform) { g.textAlign = 'center'; g.fillText(c.platform ? `${c.platform}` : '', cut - 34, y); }
    });
  });

  const clear = (): void => {
    all.clear();
    for (const g of made) g.dispose();
    made = []; hands = []; boards = []; shown = -1;
  };

  return {
    all,
    street(scene) {
      const old = hold;
      hold = kit.hold();
      clear();
      const within = (p: Vec2): boolean => dist(p, scene.centre) <= scene.radius;
      for (const c of scene.clocks ?? []) for (const s of [1, -1]) {
        const to = { x: c.facing.x * s, y: c.facing.y * s }, d = CLOCK_POST.deep / 2 + 0.01;
        clock({ x: c.at.x + to.x * d, y: c.at.y + to.y * d }, c.z + CLOCK_POST.up, to, CLOCK_POST.r, 'street');
      }
      for (const h of scene.halls ?? []) {
        const { along, side, floor } = h, on = (x: number, y: number): Vec2 => ({ x: h.at.x + along.x * x - along.y * y, y: h.at.y + along.y * x + along.x * y });
        const out = { x: -along.y * side, y: along.x * side }, back = { x: -out.x, y: -out.y };
        // on the front
        clock(on(0, side * (h.half + 2 * WALL + (h.up ? h.up.deep : FRONT.deep) + 0.05)), h.up ? h.up.floor + CLOCK : floor + GABLE_CLOCK, out, h.up ? 0.8 : 0.97, 'front');
        // under the arch, to be seen from both ends
        const z = h.top + SPRING + HUNG.over;
        for (const s of [1, -1]) clock(on(s * 0.16, 0), z, { x: along.x * s, y: along.y * s }, HUNG.r, 'hall');
        iron(on(0, 0), z, along, (f) => {
          const round = (x: number): P3[] => Array.from({ length: 24 }, (_, k) => at(HUNG.r * 1.1, (k * Math.PI) / 12, x));
          f.loft(IRON, round(-0.15), round(0.15));
          for (const w of [-0.6, 0.6]) block(f, IRON, [-0.03, HUNG.r * 0.8, w - 0.03], [0.03, RISE + 0.3 - RIB - HUNG.over - 0.05, w + 0.03]);
        });
        // departures on the left and arrivals on the right, between the doors: for those who come in, and for those on the platforms
        for (const [title, way, k] of [['Departures', 'from', -3], ['Arrivals', 'to', 3]] as const) {
          const places = [out, back].map((to) => {
            const low = to === out && h.up, wall = low ? h.half + 2 * WALL + 0.12 : h.half + WALL + (to === out ? 1 : -1) * (THICK + 0.05), m = on(0, side * wall), right = { x: to.y, y: -to.x };
            return { p: { x: m.x + right.x * k, y: m.y + right.y * k }, z: (low ? low.floor : floor) + BIG.foot + BIG.tall / 2, to };
          });
          board(`${title}|${h.node}`, BIG, title, false, places, (t) => nextCalls(city, h.node, way, t, BIG.lines));
        }
      }
      for (const f of scene.platforms ?? []) {
        if (f.node === undefined || f.number === undefined) continue;
        const n = f.pts.length, i = Math.max(1, Math.round((n - 1) * (f.board && f.board.at < n / 2 ? 0.75 : 0.25))), a = f.pts[i - 1], b = f.pts[i], l = dist(a, b), u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
        const post = PLATFORM.far - (f.board?.back ?? 0.5), mid = Math.min(post, PLATFORM.near + 0.55 + SMALL.wide / 2), off = (o: number): Vec2 => ({ x: b.x - u.y * f.side * o, y: b.y + u.x * f.side * o });
        if (!within(b)) continue;
        const top = f.z[i] + PLATFORM.top, z = top + SMALL.foot + SMALL.tall / 2, high = SMALL.foot + SMALL.tall, open = !f.board || (f.island && f.side > 0);
        // across the platform, from its back to the track
        const to = [1, -1].map((s) => ({ x: u.x * s, y: u.y * s }));
        board(`platform|${f.node}|${f.number}`, SMALL, `Platform ${f.number}`, true, to.map((d) => ({ p: { x: off(mid).x + d.x * 0.075, y: off(mid).y + d.y * 0.075 }, z, to: d })), (t) => nextCalls(city, f.node!, 'from', t, SMALL.lines, f.number));
        iron(off(mid), top, u, (g) => {
          const w = SMALL.wide / 2 + 0.04, p = f.side * (post - mid);
          block(g, IRON, [-0.065, SMALL.foot - 0.04, -w], [0.065, high + 0.04, w]);
          block(g, IRON, [-0.05, -0.1, p - 0.05], [0.05, high, p + 0.05]);
          if (open) block(g, IRON, [-0.07, high, -0.05], [0.07, high + 0.1, 0.05]);
          if (open) g.loft(IRON, Array.from({ length: 20 }, (_, k): P3 => { const q = at(LITTLE * 1.1, (k * Math.PI) / 10, -0.07); return [q[0], q[1] + high + 0.42, q[2]]; }), Array.from({ length: 20 }, (_, k): P3 => { const q = at(LITTLE * 1.1, (k * Math.PI) / 10, 0.07); return [q[0], q[1] + high + 0.42, q[2]]; }));
        });
        if (open) for (const d of to) clock({ x: off(mid).x + d.x * 0.075, y: off(mid).y + d.y * 0.075 }, top + high + 0.42, d, LITTLE, 'platform');
      }
      // after the new are held, so that those in both are not made again
      old.release();
    },
    tell(now, t) {
      const m = Math.floor(now), time = timeText(m);
      let changed = false;
      if (m !== shown) {
        const a = handsAt(m);
        for (const h of hands) { h.hour.rotation.x = -a.hour; h.minute.rotation.x = -a.minute; }
        shown = m;
        changed = hands.length > 0;
      }
      for (const b of boards) {
        const calls = b.read(t), said = [time, ...calls.map((c) => `${c.place} ${c.platform} ${dueIn(c.due)}`)].join('\n');
        if (said === b.said) continue;
        b.said = said;
        paint(b, calls, time);
        for (const x of b.meshes) x.userData.text = said;
        changed = true;
      }
      return changed;
    },
    any: () => hands.length > 0 || boards.length > 0,
    shown: () => ({ faces: hands.length, boards: boards.map(({ title, said }) => ({ title, said })) }),
    dispose() {
      clear();
      for (const g of [face, hour, minute]) g.dispose();
      hold.release();
    },
  };
}
