// The stations below the street: the walls round them with a coping and a railing, the grass along the top, and the stairs down.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import type { Stair } from '../model/types';
import { AWNING, COPING, STAIR, stairPoint } from '../street/sunken';
import type { Awning, PitWall, Scene } from '../street/types';
import { Builder } from './roads3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Kit } from './textures';

/** The coping: how far it goes over the wall and back from it, and how thick it is (m). */
const OVER = 0.12, BACK = 0.4, THICK = COPING;
/** The railing: its rails above the coping, how thick they are, and from post to post; it stands so far back (m). */
const RAILS = [0.12, 0.6, 1.1], BAR = 0.05, POST = 2, SET = 0.14;
/** The sides of a stair go down this far below its foot, as its platform may slope (m). */
const DEEP = 0.9;
/** A wall's pieces are no longer than this, so that the gaps for the stairs are where they should be (m). */
const PIECE = 0.3;

/** The ends of two walls this near each other are at a corner (m). */
const MEET = 0.3;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** A bar from one point to another. */
function bar(b: Builder, p: Vec2, zp: number, q: Vec2, zq: number, thick = BAR): void {
  const dx = q.x - p.x, dy = q.y - p.y, l = Math.hypot(dx, dy), r = thick / 2, upright = l < 1e-6;
  const a = upright ? { x: r, y: 0 } : { x: (-dy / l) * r, y: (dx / l) * r }, c = upright ? { x: 0, y: r } : { x: 0, y: 0 }, up = upright ? 0 : r;
  const ring = (o: Vec2, z: number): number[] => [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([i, j]) => b.vert(o.x + a.x * i + c.x * j, o.y + a.y * i + c.y * j, z + up * j, 0, 0));
  const s = ring(p, zp), t = ring(q, zq);
  for (let k = 0; k < 4; k++) b.quad(0, s[k], t[k], t[(k + 1) % 4], s[(k + 1) % 4]);
}

interface Pens { wall: Builder; coping: Builder; rail: Builder; grass: Builder; steps: Builder; roof: Builder }

function wall(to: Pens, w: PitWall, stairs: Stair[], sq: Square): void {
  /** Whether a landing goes over the wall there. */
  const gap = (p: Vec2): boolean => stairs.some((s) => {
    const dx = p.x - s.at.x, dy = p.y - s.at.y, x = dx * s.along.x + dy * s.along.y, off = dx * s.out.x + dy * s.out.y;
    return x > 0 && x < STAIR.landing && off > STAIR.near && off < STAIR.over;
  });
  let along = 0, post = POST;
  for (let i = 1; i < w.pts.length; i++) {
    const a = w.pts[i - 1], b = w.pts[i], l = Math.hypot(b.x - a.x, b.y - a.y);
    if (Math.min(a.x, b.x) < sq.x0 || Math.max(a.x, b.x) > sq.x1 || Math.min(a.y, b.y) < sq.y0 || Math.max(a.y, b.y) > sq.y1) { along += l; continue; }
    const n = w.under ? 1 : Math.max(1, Math.ceil(l / PIECE));
    const at = (t: number, off: number): Vec2 => ({ x: lerp(a.x + w.out[i - 1].x * off, b.x + w.out[i].x * off, t), y: lerp(a.y + w.out[i - 1].y * off, b.y + w.out[i].y * off, t) });
    const z = (list: number[], t: number): number => lerp(list[i - 1], list[i], t), u = (t: number): number => along + l * t;
    to.wall.quad(0, ...([[0, w.foot], [1, w.foot], [1, w.top], [0, w.top]] as const).map(([t, list]) => to.wall.vert(at(t, 0).x, at(t, 0).y, z(list as number[], t), u(t), z(list as number[], t))) as [number, number, number, number]);
    if (!w.under) {
      const g0 = w.verge[i - 1], g1 = w.verge[i];
      const near = [0, 1].map((t) => { const p = at(t, 0.1); return to.grass.vert(p.x, p.y, z(w.top, t) + 0.03, p.x, p.y); });
      const far = [[a, w.out[i - 1], g0], [b, w.out[i], g1]].map((q) => { const [p, o, g] = q as [Vec2, Vec2, typeof g0]; return to.grass.vert(p.x + o.x * g.wide, p.y + o.y * g.wide, g.z + 0.03, p.x + o.x * g.wide, p.y + o.y * g.wide); });
      to.grass.quad(0, near[0], near[1], far[1], far[0]);
      for (let k = 0; k < n; k++) {
        const t0 = k / n, t1 = (k + 1) / n;
        if (gap(at((t0 + t1) / 2, 0))) { post = POST; continue; }
        const v = (t: number, off: number, up: number): number => { const p = at(t, off); return to.coping.vert(p.x, p.y, z(w.top, t) + up, u(t), off + up); };
        for (const [o0, h0, o1, h1] of [[-OVER, 0, -OVER, THICK], [-OVER, THICK, BACK, THICK], [BACK, THICK, BACK, -0.1], [-OVER, 0, 0, 0]]) to.coping.quad(0, v(t0, o0, h0), v(t1, o0, h0), v(t1, o1, h1), v(t0, o1, h1));
        for (const h of RAILS) bar(to.rail, at(t0, SET), z(w.top, t0) + THICK + h, at(t1, SET), z(w.top, t1) + THICK + h);
        post += l / n;
        if (post >= POST) { post = 0; const p = at(t0, SET), foot = z(w.top, t0) + THICK; bar(to.rail, p, foot, p, foot + RAILS[RAILS.length - 1]); }
      }
    }
    along += l;
  }
}

/** Where two walls meet at an angle, the coping and the railing go on round the corner. */
function corners(to: Pens, walls: PitWall[], sq: Square): void {
  const ends = walls.flatMap((w, k) => (w.under ? [] : [0, w.pts.length - 1].map((i) => ({ k, p: w.pts[i], out: w.out[i], top: w.top[i] }))));
  ends.forEach((a, i) => {
    const b = ends.find((q, j) => j > i && q.k !== a.k && Math.hypot(q.p.x - a.p.x, q.p.y - a.p.y) < MEET && Math.abs(q.top - a.top) < 0.5);
    if (!b || a.p.x < sq.x0 || a.p.x > sq.x1 || a.p.y < sq.y0 || a.p.y > sq.y1) return;
    const at = (q: typeof a, off: number): Vec2 => ({ x: q.p.x + q.out.x * off, y: q.p.y + q.out.y * off }), v = (q: typeof a, off: number, up: number): number => { const p = at(q, off); return to.coping.vert(p.x, p.y, q.top + up, p.x, p.y); };
    to.coping.quad(0, v(a, 0, THICK), v(a, BACK, THICK), v(b, BACK, THICK), v(b, 0, THICK));
    to.coping.quad(0, v(a, BACK, THICK), v(b, BACK, THICK), v(b, BACK, -0.1), v(a, BACK, -0.1));
    for (const h of RAILS) bar(to.rail, at(a, SET), a.top + THICK + h, at(b, SET), b.top + THICK + h);
    for (const q of [a, b]) bar(to.rail, at(q, SET), q.top + THICK, at(q, SET), q.top + THICK + RAILS[RAILS.length - 1]);
  });
}

function stair(to: Pens, s: Stair): void {
  const { near, far, landing, over } = STAIR, count = Math.round(s.run / STAIR.tread), rise = (s.top - s.foot) / count;
  const face = (b: Builder, q: [number, number, number][], uv: (p: [number, number, number]) => [number, number]): void => {
    const [i, j, k, l] = q.map((p) => { const o = stairPoint(s, p[0], p[1]), [u, v] = uv(p); return b.vert(o.x, o.y, p[2], u, v); });
    b.quad(0, i, j, k, l);
  };
  const flat = (b: Builder, x0: number, x1: number, o0: number, o1: number, z: number): void => face(b, [[x0, o0, z], [x1, o0, z], [x1, o1, z], [x0, o1, z]], (p) => [p[0], p[1]]);
  const across = (b: Builder, x: number, o0: number, o1: number, z0: number, z1: number): void => face(b, [[x, o0, z0], [x, o1, z0], [x, o1, z1], [x, o0, z1]], (p) => [p[1], p[2]]);
  const beside = (b: Builder, x0: number, x1: number, o: number, z0: number, z1: number): void => face(b, [[x0, o, z0], [x1, o, z0], [x1, o, z1], [x0, o, z1]], (p) => [p[0], p[2]]);
  // the landing, over the wall and on to the ground
  flat(to.steps, 0, landing, near, over, s.top + THICK);
  for (const x of [0, landing]) across(to.steps, x, far, over, s.top - 0.3, s.top + THICK);
  across(to.wall, 0, near, 6.95, s.foot - DEEP, s.top + THICK);
  beside(to.wall, 0, landing, near, s.foot - DEEP, s.top + THICK);
  // a low step off it
  flat(to.steps, 0, landing, over, over + 0.3, s.top + THICK / 2);
  beside(to.steps, 0, landing, over, s.top, s.top + THICK);
  beside(to.steps, 0, landing, over + 0.3, s.top - 0.2, s.top + THICK / 2);
  for (let k = 0; k < count; k++) {
    const x = landing + k * STAIR.tread, z = s.top - (k + 1) * rise;
    across(to.steps, x, near, far, z, k ? z + rise : s.top + THICK);
    flat(to.steps, x, x + STAIR.tread, near, far, z);
    for (const o of [near, far]) beside(to.wall, x, x + STAIR.tread, o, s.foot - DEEP, z);
  }
  // rails on the side of the track
  const in0 = near + 0.08, top = s.top + THICK, p = (x: number, o = in0): Vec2 => stairPoint(s, x, o), line = (x: number): number => s.top - ((x - landing) / STAIR.tread) * rise, end = landing + s.run;
  for (const h of RAILS.slice(1)) {
    bar(to.rail, p(0.06, 6.9), top + h, p(0.06), top + h);
    bar(to.rail, p(0.06), top + h, p(landing), top + h);
    bar(to.rail, p(landing), top + h, p(end), line(end) + h);
  }
  for (const [x, z] of [[0.06, top], [landing, top], [landing + s.run / 3, line(landing + s.run / 3)], [landing + (2 * s.run) / 3, line(landing + (2 * s.run) / 3)], [end, line(end)]]) bar(to.rail, p(x), z - 0.1, p(x), z + RAILS[2]);
}

/** A flat roof on posts, from near the platform's edge back to the wall. */
function awning(to: Pens, a: Awning): void {
  const pts = a.pts.map((p, i) => {
    const q = a.pts[Math.min(i + 1, a.pts.length - 1)], o = a.pts[Math.max(0, i - 1)], l = Math.hypot(q.x - o.x, q.y - o.y), n = { x: (-(q.y - o.y) / l) * a.side, y: ((q.x - o.x) / l) * a.side };
    return (off: number): Vec2 => ({ x: p.x + n.x * off, y: p.y + n.y * off });
  });
  const ring: [number, number][] = [[AWNING.near, 0], [AWNING.near, 0.22], [6.9, 0.45], [6.9, 0.2]], corner = (i: number, k: number): number => { const [off, up] = ring[k % 4], p = pts[i](off); return to.roof.vert(p.x, p.y, a.z[i] + AWNING.high + up, i * 2.8, off + up); };
  for (let i = 1; i < pts.length; i++) for (let k = 0; k < 4; k++) to.roof.quad(0, corner(i - 1, k), corner(i, k), corner(i, k + 1), corner(i - 1, k + 1));
  for (const i of [0, pts.length - 1]) to.roof.quad(0, corner(i, 0), corner(i, 1), corner(i, 2), corner(i, 3));
  for (let i = 0; i < pts.length; i++) { const p = pts[i](5.2); if (i !== 2 && i !== 3) bar(to.rail, p, a.z[i], p, a.z[i] + AWNING.high + 0.2, 0.14); }
}

export function pitMeshes(THREE: Three, kit: Kit, scene: Scene, sq: Square): ThreeNs.Mesh[] {
  const to: Pens = { wall: new Builder(), coping: new Builder(), rail: new Builder(), grass: new Builder(), steps: new Builder(), roof: new Builder() };
  for (const p of scene.pits ?? []) {
    for (const w of p.walls) wall(to, w, p.stairs, sq);
    corners(to, p.walls, sq);
    for (const s of p.stairs) if (s.at.x > sq.x0 && s.at.x < sq.x1 && s.at.y > sq.y0 && s.at.y < sq.y1) stair(to, s);
    for (const a of p.awnings) if (a.pts.every((q) => q.x > sq.x0 && q.x < sq.x1 && q.y > sq.y0 && q.y < sq.y1)) awning(to, a);
  }
  return ([
    [to.roof, 'roof', kit.plain('#8c8f96')],
    [to.wall, 'wall', kit.plain('#9b8f7c', { surface: 'stone' })], [to.coping, 'coping', kit.plain('#c9c2b2')], [to.rail, 'railing', kit.plain('#34423d')],
    [to.grass, 'verge', kit.plain('#62804a', { surface: 'grass' })], [to.steps, 'steps', kit.plain('#b9b4a8', { surface: 'paving' })],
  ] as const).filter(([b]) => !b.empty).map(([b, part, material]) => {
    const m = new THREE.Mesh(b.build(THREE), material);
    m.userData = { kind: 'pit', part };
    return m;
  });
}
