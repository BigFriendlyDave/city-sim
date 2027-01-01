// The people in the streets, drawn. Each figure is put together from the same few solid parts, which are drawn all at once
// for everybody (instanced); the arms and legs swing by how far their owner has walked, so that no foot slides.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import { dist, projectToPolyline } from '../core/geom';
import { makeRng } from '../core/rng';
import type { City } from '../model/types';
import { heightOn, worldOf } from '../street/scene';
import type { Scene, SceneRoad } from '../street/types';
import { everyoneNear } from '../street/riders';
import { along, progress } from '../street/walkers';
import type { Doorstep, Now, Walker } from '../street/walkers';
import { SUN } from './light';
import type { Three } from './street3d';

/** People are drawn within this of the viewer (m), and no more than so many of them, the nearest. */
const SEEN = 95, MOST = 120;
/** Who is out is looked at again after so long (s). */
const LOOK = 0.5;
/** Two who meet pass so far apart (m), turning aside from so far off; and no one goes further out of their way than this, or nearer to a wall. */
const APART = 0.62, AHEAD = 1.8, ASIDE = 0.38, TO_WALL = 0.08;
/** They step aside no faster than this (m/s). */
const SIDLE = 0.8;
/** Nobody is drawn this near to the viewer's eyes (m), who would be inside them. */
const TOO_NEAR = 0.8;
/** Someone who stops takes so long to turn, and then to sit down (s); sitting, their hips are so high over the ground (m). */
const TURNS = 0.7, SITS = 0.9, SEATED = 0.53;
/** A figure 1.75 m tall: how high its joints are, how far apart, and how long its limbs. */
const TALL = 1.75, HIP = 0.09, THIGH = 0.43, SHIN = 0.41, ANKLE = 0.08, BODY = 0.52, SHOULDER = 0.2, UPPER = 0.28, FORE = 0.24;
/** Two steps take them so far. */
const STRIDE = 1.45;

const SKIN = ['#f1cdb0', '#e8bb98', '#d9a47c', '#b97f56', '#956546', '#704b35'], HAIR = ['#1d1815', '#33241b', '#54382a', '#7b5a3c', '#a88454', '#77756f', '#a39f97', '#7a3b22'];
const COATS = ['#23282f', '#2f3d55', '#4a4f57', '#6e2f32', '#3d5145', '#8a7658', '#7d8791', '#b0553a', '#c7b48f', '#59466a', '#2e6a73', '#d4d1c8'];
const LEGS = ['#22252b', '#2c3a52', '#3a3d42', '#5b5346', '#4a5a72', '#75695a'], SHOES = ['#1a1a1c', '#3b2a20', '#d8d6d0', '#55504a'], BAGS = ['#2a2320', '#6b4a30', '#7a2f34', '#3a4a5a'];

interface Figure {
  size: number; wide: number; skin: string; hair: string; coat: string; legs: string; shoes: string; bag: string | null;
  /** What is on the head, and whether a coat or skirt hangs over the thighs. */
  head: 'short' | 'long' | 'hat'; hat: string; skirt: string | null;
}
/** How someone looks. */
export function figureOf(seed: number): Figure {
  const r = makeRng(seed), of = (l: string[]): string => l[r.int(0, l.length - 1)];
  const coat = of(COATS), legs = of(LEGS), k = r.next(), h = r.next();
  return {
    size: r.range(1.52, 1.9) / TALL, wide: r.range(0.92, 1.18), skin: of(SKIN), hair: of(HAIR), coat, legs, shoes: of(SHOES), bag: r.next() < 0.3 ? of(BAGS) : null,
    head: h < 0.5 ? 'short' : h < 0.82 ? 'long' : 'hat', hat: of(COATS), skirt: k < 0.32 ? coat : k < 0.45 ? of(COATS) : null,
  };
}

export interface Walkers {
  all: ThreeNs.Group;
  /** The scene that they walk in from now on. */
  street(scene: Scene): void;
  /** Puts everybody where they are at a time, seen from a point. `still`: they stand rather than being caught in mid-step. */
  place(now: Now, eye: { x: number; y: number; z: number }, still: boolean): void;
  inView(camera: ThreeNs.PerspectiveCamera): boolean;
  shown(): { id: string; at: Vec2; z: number; doing: 'walk' | 'stand' | 'sit' }[];
  dispose(): void;
}

export function makeWalkers(THREE: Three, city: City): Walkers {
  const all = new THREE.Group(), world = worldOf(city);
  const geos: ThreeNs.BufferGeometry[] = [], cloth = new THREE.MeshLambertMaterial(), shade = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.2, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  const parts: { mesh: ThreeNs.InstancedMesh; n: number }[] = [];
  const part = (g: ThreeNs.BufferGeometry, each = 1, m: ThreeNs.Material = cloth): number => {
    const mesh = new THREE.InstancedMesh(g, m, MOST * each);
    mesh.userData = { kind: 'walker' };
    mesh.frustumCulled = false;
    mesh.count = 0;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // the colours are there from the first, as the shader is made with them or without
    mesh.setColorAt(0, new THREE.Color('#ffffff'));
    geos.push(g);
    all.add(mesh);
    return parts.push({ mesh, n: 0 }) - 1;
  };
  /** A solid turned round the upright, from its outline (radius, height), and flattened front to back. */
  const turned = (outline: [number, number][], deep = 1, sides = 10): ThreeNs.BufferGeometry => {
    const g = new THREE.LatheGeometry(outline.map(([x, y]) => new THREE.Vector2(x, y)), sides).scale(deep, 1, 1);
    g.computeVertexNormals();
    return g;
  };
  /** A limb that hangs down from its joint. */
  const limb = (top: number, end: number, long: number): ThreeNs.BufferGeometry => turned([[0.001, -long - end * 0.5], [end * 0.8, -long - end * 0.2], [end, -long + end * 0.3], [top, -top * 0.4], [top * 0.8, top * 0.4], [0.001, top * 0.75]], 1, 7);
  const TORSO = part(turned([[0.001, -0.06], [0.13, -0.05], [0.168, 0.02], [0.158, 0.2], [0.185, 0.36], [0.2, 0.45], [0.16, 0.51], [0.07, 0.545], [0.001, 0.55]], 0.62, 12));
  const SKIRT = part(turned([[0.215, -0.42], [0.19, -0.2], [0.166, -0.06], [0.135, 0.03], [0.09, 0.11]], 0.7, 12));
  const HEAD = part(turned([[0.001, -0.02], [0.052, -0.02], [0.05, 0.07], [0.078, 0.1], [0.094, 0.17], [0.093, 0.24], [0.07, 0.3], [0.001, 0.325]], 1.08, 12));
  const SHORT = part(turned([[0.1, 0.19], [0.104, 0.24], [0.082, 0.31], [0.04, 0.34], [0.001, 0.345]], 1.08, 12).translate(-0.012, 0, 0));
  const LONG = part(new THREE.LatheGeometry([[0.085, 0.0], [0.108, 0.06], [0.112, 0.2], [0.09, 0.305], [0.04, 0.345], [0.001, 0.35]].map(([x, y]) => new THREE.Vector2(x, y)), 10, Math.PI * 1.02, Math.PI * 0.96).translate(-0.004, 0, 0));
  const HAT = part(turned([[0.106, 0.185], [0.11, 0.2], [0.108, 0.235], [0.09, 0.315], [0.045, 0.355], [0.001, 0.362]], 1.08, 12));
  const THIGHS = part(limb(0.082, 0.058, THIGH), 2), SHINS = part(limb(0.058, 0.044, SHIN), 2);
  const FEET = part(turned([[0.001, -0.045], [0.05, -0.045], [0.052, 0], [0.04, 0.035], [0.001, 0.05]], 1, 8).scale(2.5, 1, 0.9).translate(0.055, -ANKLE + 0.045, 0), 2);
  const UPPERS = part(limb(0.056, 0.044, UPPER), 2), FORES = part(limb(0.044, 0.035, FORE), 2), HANDS = part(new THREE.SphereGeometry(0.042, 7, 5).scale(0.9, 1.25, 0.7).translate(0, -FORE - 0.05, 0), 2);
  const BAG = part(new THREE.BoxGeometry(0.3, 0.24, 0.1).translate(0.02, 0.02, 0.25));
  const SHADE = part(new THREE.CircleGeometry(0.5, 16).rotateX(-Math.PI / 2), 1, shade);

  let roads = new Map<number, SceneRoad>(), out: Walker[] = [], asked = { t: NaN, minute: NaN, at: { x: NaN, y: NaN } };
  let drawn: { id: string; at: Vec2; z: number; doing: 'walk' | 'stand' | 'sit' }[] = [];
  const looks = new Map<string, Figure>(), steps = new Map<string, { t: number; z: number; off: Vec2 }>(), seats = new Map<string, Vec2>(), colours = new Map<string, ThreeNs.Color>();
  const colour = (c: string): ThreeNs.Color => { let k = colours.get(c); if (!k) colours.set(c, (k = new THREE.Color(c))); return k; };

  /** The height of the ground, pavement or steps where someone is; null if their road is not drawn. */
  const footing = (w: Walker, s: number, p: Vec2, on: number): number | null => {
    const { level, at } = w.way;
    if (level) {
      let i = 1;
      while (i + 1 < at.length && at[i] < s) i++;
      const a = level[i - 1], b = level[i];
      if (a !== null && b !== null) return a + (b - a) * Math.max(0, Math.min(1, (s - at[i - 1]) / (at[i] - at[i - 1] || 1)));
    }
    const r = roads.get(on);
    if (!r) return null;
    const near = projectToPolyline(r.pts, p), reach = r.width / 2 + r.pavement;
    const paved = heightOn(r, r, p, (near.side === 1 ? -1 : 1) * Math.min(near.dist, reach));
    let z = near.dist <= reach ? paved : Math.max(world.surface(p), near.dist < reach + 1 ? paved - (near.dist - reach) : -Infinity);
    const up = (d: Doorstep | null, from: number): void => { if (d && d.climb > 0 && from < d.run + 0.3) z = Math.max(z, world.surface(d.at) + d.climb * Math.min(1, 1 - (from - 0.15) / (d.run + 0.15))); };
    up(w.way.from, s);
    up(w.way.to, w.way.length - s);
    return z;
  };

  const root = new THREE.Matrix4(), m = new THREE.Matrix4(), k4 = new THREE.Matrix4();
  const put = (i: number, c: string, at: ThreeNs.Matrix4): void => {
    const p = parts[i];
    p.mesh.setMatrixAt(p.n, at);
    p.mesh.setColorAt(p.n, colour(c));
    p.n++;
  };
  /** A part at a joint, turned forwards by `a` about the line across the body. */
  const joint = (i: number, c: string, a: number, x: number, y: number, z: number, wide = 1, deep = wide): void => {
    m.makeRotationZ(a);
    if (wide !== 1 || deep !== 1) m.multiply(k4.makeScale(deep, 1, wide));
    put(i, c, m.setPosition(x, y, z).premultiply(root));
  };

  /** `step` is how full their steps are, from 0 when they stand to 1, `sit` how far they have sat down, and `look` how far their head is turned. */
  const pose = (f: Figure, at: Vec2, z: number, dir: Vec2, gone: number, step: number, sit: number, look: number): void => {
    const turn = (gone / (STRIDE * f.size)) * 2 * Math.PI, swing = 0.03 + 0.39 * step, low0 = SEATED / f.size - SHIN - ANKLE, bent = sit * Math.acos(Math.max(0, Math.min(1, low0 / THIGH)));
    const legs = [0, Math.PI].map((o) => {
      const hip = Math.sin(turn + o) * swing + bent, knee = 0.02 + step * (0.06 + 0.85 * Math.max(0, Math.cos(turn + o + 0.35)) ** 1.5) + bent;
      return { hip, knee, reach: THIGH * Math.cos(hip) + SHIN * Math.cos(hip - knee) };
    });
    // the lower foot is on the ground
    const hips = Math.max(legs[0].reach, legs[1].reach) + ANKLE;
    root.makeRotationY(-Math.atan2(dir.y, dir.x)).scale(new THREE.Vector3(f.size, f.size, f.size)).setPosition(at.x, z, at.y);
    legs.forEach(({ hip, knee }, i) => {
      const side = (i ? HIP : -HIP) * (f.skirt ? 0.65 : 1), kx = Math.sin(hip) * THIGH, ky = hips - Math.cos(hip) * THIGH, low = hip - knee;
      joint(THIGHS, f.legs, hip, 0, hips, side, f.skirt ? 0.92 : f.wide);
      joint(SHINS, f.skirt && f.skirt !== f.coat ? f.skin : f.legs, low, kx, ky, side);
      joint(FEET, f.shoes, Math.min(0.25, low * 0.7), kx + Math.sin(low) * SHIN, ky - Math.cos(low) * SHIN, side);
    });
    const lean = -0.04 * step + 0.06 * sit;
    joint(TORSO, f.coat, lean, 0, hips, 0, f.wide);
    // it hangs over both legs, however far apart they are
    if (f.skirt) joint(SKIRT, f.skirt, bent * 0.92, 0, hips, 0, f.wide * 1.1, f.wide * (1.12 + 0.42 * Math.abs(Math.sin(turn)) * step));
    const top = hips + BODY;
    for (const [i, c] of [[HEAD, f.skin], [f.head === 'long' ? LONG : f.head === 'hat' ? HAT : SHORT, f.head === 'hat' ? f.hat : f.hair]] as const) put(i, c, m.makeRotationY(look).setPosition(0.02, top, 0).premultiply(root));
    legs.forEach((_, i) => {
      const a = (0.03 + 0.35 * step) * Math.sin(turn + (i ? 0 : Math.PI)) + 0.25 * sit, bend = a + 0.12 + 0.26 * step + 0.75 * sit, side = (i ? 1 : -1) * SHOULDER * f.wide, y = hips + BODY - 0.1;
      joint(UPPERS, f.coat, a, 0, y, side);
      const ex = Math.sin(a) * UPPER, ey = y - Math.cos(a) * UPPER;
      joint(FORES, f.coat, bend, ex, ey, side);
      joint(HANDS, f.skin, bend, ex, ey, side);
    });
    if (f.bag) joint(BAG, f.bag, 0, 0, hips, 0);
    // a dark patch from the feet away from the sun
    const long = 1.25 * f.size, flat = Math.hypot(SUN.x, SUN.z);
    root.makeRotationY(-Math.atan2(-SUN.z, -SUN.x)).scale(new THREE.Vector3(long, 1, 0.5 * f.size)).setPosition(at.x - (SUN.x / flat) * long * 0.32, z + 0.03, at.y - (SUN.z / flat) * long * 0.32);
    put(SHADE, '#000000', root);
  };

  return {
    all,
    street(scene) {
      roads = new Map(scene.roads.flatMap((r) => (r.edge === undefined ? [] : [[r.edge, r]])));
      asked = { t: NaN, minute: NaN, at: { x: NaN, y: NaN } };
      steps.clear();
    },
    place(time, eye, still) {
      const here = { x: eye.x, y: eye.y }, { t } = time;
      if (!(Math.abs(t - asked.t) < LOOK) || !(Math.abs(time.minute - asked.minute) < LOOK) || !(dist(here, asked.at) < 2)) { out = everyoneNear(world, here, SEEN, time); asked = { t, minute: time.minute, at: here }; }
      const now = out.flatMap((w) => {
        const { s, stop, since, left } = progress(w, t);
        if (s < 0 || s > w.way.length) return [];
        const a = along(w.way, s), d = dist(a.at, here);
        return d < SEEN ? [{ w, s, ...a, d, stop, since, left, aside: 0 }] : [];
      }).sort((a, b) => a.d - b.d || (a.w.id < b.w.id ? -1 : 1)).slice(0, MOST);
      // they make room for each other as they pass
      for (let i = 0; i < now.length; i++) for (let j = i + 1; j < now.length; j++) {
        const a = now[i], b = now[j], x = b.at.x - a.at.x, y = b.at.y - a.at.y;
        if (Math.abs(x) > AHEAD || Math.abs(y) > AHEAD) continue;
        for (const [p, q, sign] of [[a, b, 1], [b, a, -1]] as const) {
          // whoever stands or sits leaves it to those who come by
          if (p.stop && !q.stop) continue;
          const on = Math.abs(x * p.dir.x + y * p.dir.y), side = sign * (y * p.dir.x - x * p.dir.y), over = Math.abs(side) > 1e-6 ? side : a.dir.x * b.dir.x + a.dir.y * b.dir.y > 0 ? sign * 1e-6 : 1e-6, need = APART - Math.abs(over);
          if (on < AHEAD && need > 0) p.aside -= (over < 0 ? -1 : 1) * (q.stop && !p.stop ? need : need / 2) * Math.min(1, (AHEAD - on) / (AHEAD - 0.5));
        }
      }
      for (const p of parts) p.n = 0;
      drawn = [];
      const kept = new Set<string>();
      for (const { w, s, at, dir, on, stop, since, left, aside } of now) {
        // at a door they keep straight on
        const free = Math.min(1, Math.max(0, Math.min(s, w.way.length - s) - 1.5)), wish = Math.max(w.way.wall > 0 ? -ASIDE : -TO_WALL, Math.min(w.way.wall > 0 ? TO_WALL : ASIDE, aside)) * free;
        const was = steps.get(w.id), ago = was ? Math.abs(t - was.t) : Infinity, off = { x: -dir.y * wish, y: dir.x * wish };
        if (was && ago < 1) { const far = dist(was.off, off), k = far > SIDLE * ago ? (SIDLE * ago) / far : 1; off.x = was.off.x + (off.x - was.off.x) * k; off.y = was.off.y + (off.y - was.off.y) * k; }
        const p = { x: at.x + off.x, y: at.y + off.y };
        if (dist(p, here) < TOO_NEAR) continue;
        const under = footing(w, s, p, on);
        if (under === null) continue;
        // over a kerb or from one road's pavement to another's, a little at a time
        const z = was && ago < 1 ? was.z + (under - was.z) * Math.min(1, ago * 9) : under;
        steps.set(w.id, { t, z, off });
        kept.add(w.id);
        let f = looks.get(w.id);
        if (!f) looks.set(w.id, (f = figureOf(w.seed)));
        // round a corner they turn within a step or so
        const u = { x: 0, y: 0 };
        for (const by of [-0.4, -0.2, 0, 0.2, 0.4]) { const q = along(w.way, s + by).dir; u.x += q.x; u.y += q.y; }
        const l = Math.hypot(u.x, u.y);
        let face = l > 0.1 ? { x: u.x / l, y: u.y / l } : dir, sit = 0;
        const ease = (x: number): number => { const k = Math.max(0, Math.min(1, x)); return k * k * (3 - 2 * k); }, stay = Math.min(since, left);
        if (stop) {
          // they turn to what they stopped for, and when they go, to the way they go on
          const go = along(w.way, since < left ? s - 0.1 : s + 0.1).dir, from = Math.atan2(go.y, go.x), by = Math.atan2(stop.facing.y, stop.facing.x) - from, angle = from + Math.atan2(Math.sin(by), Math.cos(by)) * ease(stay / TURNS);
          face = { x: Math.cos(angle), y: Math.sin(angle) };
          if (stop.seat) {
            sit = ease((stay - TURNS) / SITS);
            // whoever comes second takes the other end of the bench, and keeps it
            let to = seats.get(w.id);
            if (!to) seats.set(w.id, (to = [...seats.values()].some((q) => dist(q, stop.seat!) < 0.3) ? stop.other! : stop.seat));
            p.x += (to.x - p.x) * sit;
            p.y += (to.y - p.y) * sit;
          }
        }
        // the steps shorten as they come to a stop
        const step = still || stop ? 0 : Math.min(1, ...w.way.stops.map((x) => Math.abs(s - x.at) / 0.6), 0.25 + s, 0.25 + w.way.length - s);
        pose(f, p, z, face, s, step, sit, stop ? 0.55 * ease(stay - 1) * Math.sin(t * 0.45 + (w.seed % 7)) : 0);
        drawn.push({ id: w.id, at: p, z, doing: stop ? (stop.seat ? 'sit' : 'stand') : 'walk' });
      }
      for (const id of steps.keys()) if (!kept.has(id)) { steps.delete(id); looks.delete(id); }
      for (const id of seats.keys()) if (!now.some((x) => x.w.id === id && x.stop?.seat)) seats.delete(id);
      for (const { mesh, n } of parts) {
        mesh.count = n;
        mesh.visible = n > 0;
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      }
    },
    inView(camera) {
      const see = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)), ball = new THREE.Sphere(new THREE.Vector3(), 1);
      return drawn.some((d) => { ball.center.set(d.at.x, d.z + 0.9, d.at.y); return see.intersectsSphere(ball); });
    },
    shown: () => drawn,
    dispose() {
      for (const { mesh } of parts) mesh.dispose();
      for (const g of geos) g.dispose();
      cloth.dispose();
      shade.dispose();
    },
  };
}
