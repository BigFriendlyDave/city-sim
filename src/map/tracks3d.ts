// The railway (stones, sleepers, rails, and boards where a footpath crosses) and the tram tracks set in the streets.
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { across } from '../street/crossovers';
import { RAIL_BED, RAIL_FOOT, RAIL_TRACK, ROAD_LIFT, TRAM_REACH, TRAM_TRACK } from '../street/scene';
import type { Scene, SceneLine } from '../street/types';
import { Builder, ribbon } from './roads3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Kit } from './textures';

/** From the middle of a track to the middle of each rail, and a rail's width (m). */
export const RAIL_AT = 0.7525, RAIL_W = 0.07;
/** The tops of the stones, the sleepers, the rails and a crossing's boards above the line's own height (m). */
export const RAIL_TOP = 0.34;
export const BED_TOP = 0.16, SLEEPER_TOP = 0.2;
const BOARD_TOP = 0.325;
export const SLEEPER_GAP = 0.65, SLEEPER_LONG = 2.5, SLEEPER_WIDE = 0.25;
/** Sleepers further than this from the middle of the scene are not told from the stones (m). */
const SLEEPERS_TO = 150;
/** A crossing's boards reach this far to each side, and its ramps down to the path further still (m). */
const BOARDS = RAIL_TRACK + 1.5, RAMP = BOARDS + 1.4, PLANK = 0.24, SPLIT = 0.02;
/** However slantwise a path crosses, its boards are no longer than this along the track (m). */
const LONGEST = 7;
/** A path this far below the rails goes under them (m). */
const UNDER = 3.3;
/** Nor do they lean along it further than this for each metre across. */
const LEAN = 1;
/** A tram track's paving, half its width; its rails, and the groove beside each (m). */
const SETTS = 1, TRAM_RAIL = 0.06, GROOVE = 0.05;
/** Buffers: how far the beam stands from the end of the track, its height over the rails, and its size (m). */
const BUFFER = { on: 1.6, up: 0.95, wide: 2.5, tall: 0.42, deep: 0.3 } as const;
const TRAM_LIFT = ROAD_LIFT + 0.02;

/** The ways over between a line's two tracks: each by its middle, and the line's height there and how far along it is. */
export function joins(l: SceneLine): { pts: Vec2[]; z: number[]; s: number[] }[] {
  const out: ReturnType<typeof joins> = [];
  for (const [a, b] of l.cross ?? []) for (const k of [1, -1]) {
    const run: ReturnType<typeof joins>[number] = { pts: [], z: [], s: [] };
    let from = l.from ?? 0, i = 1;
    for (let s = a; s <= b + 0.01; s += (b - a) / 24) {
      if (s < from - 0.01) continue;
      let len = 0;
      for (; i < l.pts.length; i++) { len = Math.hypot(l.pts[i].x - l.pts[i - 1].x, l.pts[i].y - l.pts[i - 1].y); if (s <= from + len + 0.02) break; from += len; }
      if (i >= l.pts.length) break;
      const p = l.pts[i - 1], q = l.pts[i], t = len ? Math.max(0, Math.min(1, (s - from) / len)) : 0, off = k * RAIL_TRACK * across((s - a) / (b - a)), dx = (q.x - p.x) / (len || 1), dy = (q.y - p.y) / (len || 1);
      run.pts.push({ x: p.x + (q.x - p.x) * t - dy * off, y: p.y + (q.y - p.y) * t + dx * off });
      run.z.push(l.z[i - 1] + (l.z[i] - l.z[i - 1]) * t);
      run.s.push(s);
    }
    if (run.pts.length > 1) out.push(run);
  }
  return out;
}

/** A railway line as far as there is track on it. */
export function laid(l: SceneLine): SceneLine {
  if (!l.laid) return l;
  const at: number[] = [], [lo, hi] = l.laid;
  l.pts.forEach((p, i) => at.push(i ? at[i - 1] + Math.hypot(p.x - l.pts[i - 1].x, p.y - l.pts[i - 1].y) : l.from ?? 0));
  const last = at[at.length - 1], a = Math.max(lo, at[0]), b = Math.min(hi, last);
  if (a <= at[0] && b >= last) return l;
  if (b - a < 0.1) return { ...l, pts: [], z: [], sides: { left: [], right: [] }, wide: [], from: a };
  const cut = <T>(list: T[], mix: (x: T, y: T, t: number) => T): T[] => {
    const on = (s: number): T => { const i = Math.max(1, at.findIndex((x) => x >= s)); return mix(list[i - 1], list[i], (s - at[i - 1]) / (at[i] - at[i - 1] || 1)); };
    return [on(a), ...list.filter((_, i) => at[i] > a + 0.01 && at[i] < b - 0.01), on(b)];
  };
  const mix = (x: number, y: number, t: number): number => x + (y - x) * t, sides = l.sides ?? { left: l.z, right: l.z };
  return { ...l, from: a, pts: cut(l.pts, (p, q, t) => ({ x: mix(p.x, q.x, t), y: mix(p.y, q.y, t) })), z: cut(l.z, mix), sides: { left: cut(sides.left, mix), right: cut(sides.right, mix) }, ...(l.wide ? { wide: cut(l.wide, mix) } : {}) };
}

const share = (a: number[], b: number[], t: number): number[] => a.map((z, i) => z + (b[i] - z) * t);

/** The least there must be between the railway and a road bridge over it for a train to go through (m). */
const THROUGH = 4;
/** Whether a point of a railway line is inside a road bridge that it does not dip under: it is hidden in there. */
export function decked(scene: Pick<Scene, 'roads'>, l: SceneLine): ((p: Vec2, within?: number) => boolean) | undefined {
  const decks = scene.roads.filter((r) => {
    if (!r.bridge || r.cls === 'footpath') return false;
    /** The deck's height at p. */
    const at = (p: Vec2): number => r.z[r.pts.reduce((best, q, i) => (Math.hypot(q.x - p.x, q.y - p.y) < Math.hypot(r.pts[best].x - p.x, r.pts[best].y - p.y) ? i : best), 0)];
    return l.pts.some((p, i) => projectToPolyline(r.pts, p).dist < r.width / 2 + r.pavement + 6 && at(p) > l.z[i] - 1 && at(p) < l.z[i] + THROUGH);
  });
  if (!decks.length) return undefined;
  return (p, within = 0) => decks.some((r) => projectToPolyline(r.pts, p).dist < r.width / 2 + r.pavement + within);
}

/** `lean` is how far along the line the path has got for each metre to the left. */
interface Crossing { at: Vec2; dir: Vec2; z: number; half: number; lean: number; sides: [number, number]; wide: number /* how much further out the tracks are there */ }
/** Where footpaths cross a railway line or end on it. */
export function crossings(scene: Pick<Scene, 'roads' | 'lines'>, l: SceneLine): Crossing[] {
  const out: Crossing[] = [];
  const add = (at: Vec2, i: number, t: number, path: Vec2, width: number): void => {
    const a = l.pts[i - 1], b = l.pts[i], len = Math.hypot(b.x - a.x, b.y - a.y) || 1, dir = { x: (b.x - a.x) / len, y: (b.y - a.y) / len };
    const over = dir.x * path.y - dir.y * path.x, sin = Math.abs(over) / (Math.hypot(path.x, path.y) || 1);
    const lean = Math.max(-LEAN, Math.min(LEAN, (dir.x * path.x + dir.y * path.y) / over));
    const half = Math.min(LONGEST, width / Math.max(sin, 0.2)) / 2;
    const old = out.find((c) => Math.hypot(c.at.x - at.x, c.at.y - at.y) < c.half + half);
    if (old) { old.half = Math.max(old.half, half); return; }
    const z = (list: number[]): number => list[i - 1] + (list[i] - list[i - 1]) * t;
    out.push({ at, dir, z: z(l.z), wide: l.wide ? z(l.wide) : 0, half, lean, sides: l.sides ? [z(l.sides.left), z(l.sides.right)] : [z(l.z), z(l.z)] });
  };
  for (const r of scene.roads) {
    if (r.cls !== 'footpath' || r.bridge) continue;
    for (let j = 1; j < r.pts.length; j++) {
      const p = r.pts[j - 1], q = r.pts[j], wx = q.x - p.x, wy = q.y - p.y;
      const w = Math.hypot(wx, wy);
      if (w < 1e-6) continue;
      // a path that ends on the line, or a hair short of it, still reaches it
      const slack = 0.3 / w;
      for (let i = 1; i < l.pts.length; i++) {
        const a = l.pts[i - 1], b = l.pts[i], rx = b.x - a.x, ry = b.y - a.y, k = rx * wy - ry * wx;
        if (Math.abs(k) < 1e-9) continue;
        const t = ((p.x - a.x) * wy - (p.y - a.y) * wx) / k, u = ((p.x - a.x) * ry - (p.y - a.y) * rx) / k;
        if (t < -1e-6 || t > 1 + 1e-6 || u < -slack || u > 1 + slack) continue;
        // it goes under a raised line
        if (l.z[i] - r.z[j] > UNDER) continue;
        add({ x: a.x + rx * t, y: a.y + ry * t }, i, t, { x: wx, y: wy }, r.width);
      }
    }
  }
  return out;
}

export function trackMeshes(THREE: Three, kit: Kit, scene: Scene, sq: Square): ThreeNs.Mesh[] {
  const stones = new Builder(), sleepers = new Builder(), steel = new Builder(), rust = new Builder(), boards = new Builder(), ramps = new Builder();
  const setts = new Builder(), groove = new Builder(), beams = new Builder(), frames = new Builder();
  const drawn = new Set<string>();
  for (const line of scene.lines) {
    const l = laid(line);
    if (l.pts.length < 2) continue;
    const sides = l.sides ?? { left: l.z, right: l.z };
    if (l.kind === 'tram') {
      for (const pts of undrawn(l, sides, drawn)) for (const s of [1, -1]) {
        const far = s > 0 ? pts.left : pts.right;
        const at = (off: number): number[] => share(pts.z, far, off / TRAM_REACH);
        const strip = (b: Builder, from: number, to: number, lift: number): void => {
          if (s > 0) ribbon(b, 0, pts.pts, sq, from, at(from), to, at(to), lift);
          else ribbon(b, 0, pts.pts, sq, -to, at(to), -from, at(from), lift);
        };
        strip(setts, TRAM_TRACK - SETTS, TRAM_TRACK + SETTS, TRAM_LIFT);
        for (const rail of [TRAM_TRACK - RAIL_AT + 0.033, TRAM_TRACK + RAIL_AT - 0.033]) {
          strip(steel, rail - TRAM_RAIL / 2, rail + TRAM_RAIL / 2, TRAM_LIFT + 0.012);
          // the wheel's flange runs on the inside of the rail
          const in0 = rail < TRAM_TRACK ? rail + TRAM_RAIL / 2 : rail - TRAM_RAIL / 2 - GROOVE;
          strip(groove, in0, in0 + GROOVE, TRAM_LIFT + 0.012);
        }
      }
      continue;
    }
    const cut = decked(scene, l);
    /** Round an island everything is further out. */
    const wide = (k0: number, k1: number): Parameters<typeof ribbon>[12] => l.wide && { by: l.wide, k0, k1 };
    ribbon(stones, 0, l.pts, sq, -RAIL_BED, l.z, RAIL_BED, l.z, BED_TOP, cut, 0, undefined, wide(-1, 1));
    // the shoulders run down to the ground, a little into it
    const down = (z: number[]): number[] => z.map((h) => h - BED_TOP - 0.1);
    ribbon(stones, 0, l.pts, sq, RAIL_BED, l.z, RAIL_FOOT, down(sides.left), BED_TOP, cut, 0, undefined, wide(1, 1));
    ribbon(stones, 0, l.pts, sq, -RAIL_FOOT, down(sides.right), -RAIL_BED, l.z, BED_TOP, cut, 0, undefined, wide(-1, -1));
    for (const track of [RAIL_TRACK, -RAIL_TRACK]) for (const s of [1, -1]) {
      const a = track + s * RAIL_AT - RAIL_W / 2, b = a + RAIL_W, k = Math.sign(track);
      ribbon(steel, 0, l.pts, sq, a, l.z, b, l.z, RAIL_TOP, cut, 0, undefined, wide(k, k));
      for (const x of [a, b]) ribbon(rust, 0, l.pts, sq, x, l.z, x, l.z, BED_TOP, cut, RAIL_TOP - BED_TOP, undefined, wide(k, k));
    }
    for (const j of joins(l)) for (const s of [1, -1]) {
      const a = s * RAIL_AT - RAIL_W / 2, b = a + RAIL_W;
      ribbon(steel, 0, j.pts, sq, a, j.z, b, j.z, RAIL_TOP, cut);
      for (const x of [a, b]) ribbon(rust, 0, j.pts, sq, x, j.z, x, j.z, BED_TOP, cut, RAIL_TOP - BED_TOP);
    }
    let s0 = l.from ?? 0;
    for (let i = 1; i < l.pts.length; i++) {
      const a = l.pts[i - 1], b = l.pts[i], len = Math.hypot(b.x - a.x, b.y - a.y), start = s0;
      s0 += len;
      if (len < 1e-6) continue;
      const dx = (b.x - a.x) / len, dy = (b.y - a.y) / len;
      for (let k = Math.ceil(start / SLEEPER_GAP); k * SLEEPER_GAP < s0; k++) for (const track of (l.cross ?? []).some(([f, to]) => k * SLEEPER_GAP > f && k * SLEEPER_GAP < to) ? [0] : [RAIL_TRACK, -RAIL_TRACK]) {
        // where the tracks are joined one goes under both
        const long = track ? SLEEPER_LONG : SLEEPER_LONG + 2 * RAIL_TRACK;
        const t = k * SLEEPER_GAP - start, off = track + (l.wide ? Math.sign(track) * (l.wide[i - 1] + ((l.wide[i] - l.wide[i - 1]) * t) / len) : 0), p = { x: a.x + dx * t - dy * off, y: a.y + dy * t + dx * off };
        if (Math.hypot(p.x - scene.centre.x, p.y - scene.centre.y) > SLEEPERS_TO || cut?.(p, SLEEPER_WIDE)) continue;
        const z = l.z[i - 1] + ((l.z[i] - l.z[i - 1]) * t) / len;
        const v = (f: number, r: number, h: number): number => sleepers.vert(p.x + (dx * f * SLEEPER_WIDE - dy * r * long) / 2, p.y + (dy * f * SLEEPER_WIDE + dx * r * long) / 2, z + h);
        sleepers.quad(0, v(-1, -1, SLEEPER_TOP), v(1, -1, SLEEPER_TOP), v(1, 1, SLEEPER_TOP), v(-1, 1, SLEEPER_TOP));
        for (const f of [1, -1]) sleepers.quad(0, v(f, -1, BED_TOP), v(f, 1, BED_TOP), v(f, 1, SLEEPER_TOP), v(f, -1, SLEEPER_TOP));
      }
    }
    for (const c of crossings(scene, l)) {
      if (cut?.(c.at)) continue;
      const strip = (b: Builder, o0: number, z0: number, o1: number, z1: number): void => {
        const v = (f: number, off: number, z: number): number => { const u = f * c.half + c.lean * off, x = c.at.x + c.dir.x * u - c.dir.y * off, y = c.at.y + c.dir.y * u + c.dir.x * off; return b.vert(x, y, z, f * c.half, off); };
        b.quad(0, v(-1, o0, z0), v(1, o0, z0), v(1, o1, z1), v(-1, o1, z1));
        // its ends go down into the stones
        for (const f of [-1, 1]) b.quad(0, v(f, o0, Math.min(z0, c.z)), v(f, o1, Math.min(z1, c.z)), v(f, o1, z1), v(f, o0, z0));
      };
      const top = c.z + BOARD_TOP, outer = RAIL_AT + RAIL_W / 2, inner = RAIL_AT - RAIL_W;
      const T = RAIL_TRACK + c.wide, B = BOARDS + c.wide;
      for (const [from, to] of [[-B, -T - outer], [-T - inner, -T + inner], [-T + outer, T - outer], [T - inner, T + inner], [T + outer, B]]) {
        const n = Math.max(1, Math.round((to - from) / PLANK)), w = (to - from) / n;
        for (let k = 0; k < n; k++) strip(boards, from + k * w + SPLIT / 2, top, from + (k + 1) * w - SPLIT / 2, top);
      }
      strip(ramps, B, top, RAMP + c.wide, c.sides[0] + ROAD_LIFT);
      strip(ramps, -RAMP - c.wide, c.sides[1] + ROAD_LIFT, -B, top);
    }
  }
  for (const { at, dir, z, half = RAIL_TRACK } of scene.buffers ?? []) for (const track of [half, -half]) {
    /** A block by its middle: along the track, across it and up from the rails, and its size the same way. */
    const block = (b: Builder, x: number, y: number, h: number, l: number, w: number, t: number, slant = 0): void => {
      const v = (i: number, j: number, k: number): number => { const u = x + (i * l) / 2 + (k > 0 ? 0 : slant), o = track + y + (j * w) / 2; return b.vert(at.x + dir.x * u - dir.y * o, at.y + dir.y * u + dir.x * o, z + RAIL_TOP + h + (k * t) / 2, i + j, k); };
      for (const s of [1, -1]) {
        b.quad(0, v(s, -1, -1), v(s, 1, -1), v(s, 1, 1), v(s, -1, 1));
        b.quad(0, v(-1, s, -1), v(1, s, -1), v(1, s, 1), v(-1, s, 1));
      }
      b.quad(0, v(-1, -1, 1), v(1, -1, 1), v(1, 1, 1), v(-1, 1, 1));
    };
    block(beams, BUFFER.on, 0, BUFFER.up, BUFFER.deep, BUFFER.wide, BUFFER.tall);
    for (const s of [1, -1]) {
      block(frames, BUFFER.on - 0.25, s * RAIL_AT, 0.45, 0.16, 0.16, 1.2);
      block(frames, BUFFER.on - 0.35, s * RAIL_AT, 0.4, 0.14, 0.12, 1, -0.9);
    }
  }
  const out: ThreeNs.Mesh[] = [];
  for (const [b, line, part, material] of [
    [stones, 'rail', 'stones', kit.plain('#8f877b', { surface: 'gravel' })], [sleepers, 'rail', 'sleepers', kit.plain('#5a4c40')],
    [steel, 'rail', 'rails', kit.plain('#b4b8ba', { offset: 5 })], [rust, 'rail', 'rail_sides', kit.plain('#63483a')], [boards, 'rail', 'boards', kit.plain('#77695a')], [ramps, 'rail', 'ramps', kit.plain('#b9ad94', { surface: 'gravel' })],
    [beams, 'rail', 'buffers', kit.plain('#b3322a')], [frames, 'rail', 'buffer_frames', kit.plain('#3d4348')],
    [setts, 'tram', 'setts', kit.plain('#66635f', { offset: 3, surface: 'paving' })], [groove, 'tram', 'grooves', kit.plain('#1d1e20', { offset: 5 })],
  ] as const) {
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), material);
    m.userData = { kind: 'line', line, part };
    out.push(m);
  }
  return out;
}

interface Run { pts: Vec2[]; z: number[]; left: number[]; right: number[] }
/** The parts of a tram line that no route before it runs along, either way: streets shared by routes have one pair of tracks. */
export function undrawn(l: SceneLine, sides: { left: number[]; right: number[] }, drawn: Set<string>): Run[] {
  const out: Run[] = [];
  const name = (p: Vec2): string => `${Math.round(p.x * 100)},${Math.round(p.y * 100)}`;
  let run: Run | null = null;
  for (let i = 1; i < l.pts.length; i++) {
    const a = name(l.pts[i - 1]), b = name(l.pts[i]), key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (drawn.has(key)) { run = null; continue; }
    drawn.add(key);
    const push = (r: Run, k: number): void => { r.pts.push(l.pts[k]); r.z.push(l.z[k]); r.left.push(sides.left[k]); r.right.push(sides.right[k]); };
    if (!run) { run = { pts: [], z: [], left: [], right: [] }; out.push(run); push(run, i - 1); }
    push(run, i);
  }
  return out;
}
