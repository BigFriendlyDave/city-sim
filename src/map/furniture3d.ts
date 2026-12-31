// Street lamps, parked cars, benches and bins, each kind drawn once and placed as instances.
import type * as ThreeNs from 'three';
import { BENCH, CAR_SIZE } from '../street/furniture';
import type { SceneCar, SceneLamp, SceneThing } from '../street/types';
import type { Three } from './street3d';
import type { Kit } from './textures';

export type P3 = [x: number, y: number, z: number];

/** Flat-shaded faces, each with its own colour. */
export class Faces {
  private pos: number[] = [];
  private col: number[] = [];
  constructor(private THREE: Three) {}
  /** A flat convex polygon. */
  face(colour: string, ...pts: P3[]): void {
    const c = new this.THREE.Color(colour);
    for (let i = 1; i + 1 < pts.length; i++) for (const p of [pts[0], pts[i], pts[i + 1]]) { this.pos.push(...p); this.col.push(c.r, c.g, c.b); }
  }
  /** A solid between two outlines of as many points, closed at both, or at the second alone. */
  loft(colour: string, a: P3[], b: P3[], open = false): void {
    a.forEach((p, i) => { const j = (i + 1) % a.length; this.face(colour, p, a[j], b[j], b[i]); });
    if (!open) this.face(colour, ...a);
    this.face(colour, ...b);
  }
  build(): ThreeNs.BufferGeometry {
    const g = new this.THREE.BufferGeometry();
    g.setAttribute('position', new this.THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('color', new this.THREE.Float32BufferAttribute(this.col, 3));
    g.computeVertexNormals();
    return g;
  }
}

const ring = (n: number, at: (a: number) => P3): P3[] => Array.from({ length: n }, (_, i) => at((i / n) * 2 * Math.PI));

/** The side of each car from its back (0) to its front (1): the body's top edge, then the cabin's foot and roof. */
interface Side { top: [t: number, y: number][]; foot: [number, number]; roof: [number, number]; high: number }
const SIDE: Record<SceneCar['shape'], Side> = {
  hatch: { top: [[0, 0.5], [0.004, 0.72], [0.02, 0.95], [0.7, 0.98], [0.86, 0.9], [0.95, 0.79], [0.985, 0.68], [1, 0.5]], foot: [0.02, 0.76], roof: [0.13, 0.5], high: 1.47 },
  saloon: { top: [[0, 0.5], [0.004, 0.74], [0.02, 0.92], [0.2, 0.97], [0.7, 0.95], [0.86, 0.87], [0.95, 0.77], [0.988, 0.66], [1, 0.48]], foot: [0.13, 0.75], roof: [0.29, 0.53], high: 1.44 },
  estate: { top: [[0, 0.5], [0.004, 0.72], [0.02, 0.95], [0.7, 0.95], [0.86, 0.87], [0.95, 0.77], [0.988, 0.66], [1, 0.48]], foot: [0.015, 0.75], roof: [0.08, 0.53], high: 1.48 },
  van: { top: [[0, 0.5], [0, 1.12], [0.8, 1.12], [0.93, 0.98], [0.985, 0.8], [1, 0.52]], foot: [0, 0.88], roof: [0.015, 0.68], high: 1.95 },
};
const BELLY = 0.19, WHEEL = 0.3, AXLES = [0.19, 0.8];
const GLASS = '#42525e', TYRE = '#17181a', HUB = '#9a9da0', ARCH = '#0e0f10', TRIM = '#26282a';

/** A car facing +x with its wheels on y = 0: its painted parts (white, for the instance's colour), and the rest. */
function carShape(THREE: Three, shape: SceneCar['shape']): { paint: ThreeNs.BufferGeometry; trim: ThreeNs.BufferGeometry } {
  const { length, width } = CAR_SIZE[shape], { top, foot, roof, high } = SIDE[shape];
  const X = (t: number): number => (t - 0.5) * length;
  const half = width / 2;
  const paint = new Faces(THREE), trim = new Faces(THREE);
  // the body, a little narrower at the sills and along its shoulders
  const outline: [number, number][] = [...top, [0.98, BELLY], [0.02, BELLY]];
  const wide = (y: number): number => half - (y > 0.8 ? 0.06 : y < 0.3 ? 0.05 : 0);
  const waist = 0.55;
  const low = outline.map(([t]): P3 => [X(t), waist, 0]);
  for (const s of [1, -1]) {
    // each flank in two leaves, folded along the waist
    top.forEach(([t, y], i) => {
      const n = top[i + 1];
      if (n) paint.face('#ffffff', [X(t), y, s * wide(y)], [X(n[0]), n[1], s * wide(n[1])], [low[i + 1][0], waist, s * half], [low[i][0], waist, s * half]);
    });
    paint.face('#ffffff', [X(0), waist, s * half], [X(1), waist, s * half], [X(0.98), BELLY, s * wide(BELLY)], [X(0.02), BELLY, s * wide(BELLY)]);
  }
  outline.forEach(([t, y], i) => {
    const [u, v] = outline[(i + 1) % outline.length];
    const under = i === outline.length - 2;
    (under ? trim : paint).face(under ? TRIM : '#ffffff', [X(t), y, -wide(y)], [X(u), v, -wide(v)], [X(u), v, wide(v)], [X(t), y, wide(y)]);
  });

  // the cabin, leaning in towards its roof, with glass just proud of it
  const sill = top.find(([t]) => t >= foot[0] + 0.05)![1] - 0.02;
  const base = half - 0.08, crown = half - 0.24;
  const corner = (end: 0 | 1, up: number, s: number): P3 => [X(foot[end] + (roof[end] - foot[end]) * up), sill + (high - sill) * up, s * (base + (crown - base) * up)];
  const level = (up: number): P3[] => [corner(0, up, -1), corner(1, up, -1), corner(1, up, 1), corner(0, up, 1)];
  paint.loft('#ffffff', level(0), level(1));
  const pane = (a: P3, b: P3, c: P3, d: P3, u0: number, u1: number, out: P3): void => {
    // a to b along the foot, d to c along the roof
    const at = (u: number, v: number): P3 => [0, 1, 2].map((k) => (a[k] + (b[k] - a[k]) * u) * (1 - v) + (d[k] + (c[k] - d[k]) * u) * v + out[k] * 0.012) as P3;
    trim.face(GLASS, at(u0, 0.12), at(u1, 0.12), at(u1, 0.86), at(u0, 0.86));
  };
  const [bl, fl, fr, br] = level(0), [tbl, tfl, tfr, tbr] = level(1);
  const windows: [number, number][] = shape === 'van' ? [[0.7, 0.95]] : [[0.06, 0.3], [0.33, 0.62], [0.65, 0.95]];
  for (const [u0, u1] of windows) {
    pane(bl, fl, tfl, tbl, u0, u1, [0, 0, -1]);
    pane(br, fr, tfr, tbr, u0, u1, [0, 0, 1]);
  }
  pane(fl, fr, tfr, tfl, 0.05, 0.95, [1, 0.3, 0]);
  if (shape === 'van') { pane(bl, br, tbr, tbl, 0.08, 0.46, [-1, 0, 0]); pane(bl, br, tbr, tbl, 0.54, 0.92, [-1, 0, 0]); }
  else pane(bl, br, tbr, tbl, 0.06, 0.94, [-1, 0.3, 0]);

  for (const t of AXLES) for (const s of [1, -1]) {
    const x = X(t), disc = (r: number, z: number, n = 16): P3[] => ring(n, (a) => [x + Math.cos(a) * r, WHEEL + Math.sin(a) * r, s * z]);
    // the arch over it, as far down as the sill
    trim.face(ARCH, ...disc(WHEEL + 0.055, half + 0.004).map(([px, py, pz]): P3 => [px, Math.max(py, BELLY), pz]));
    trim.loft(TYRE, disc(WHEEL, half - 0.2), disc(WHEEL, half + 0.008), true);
    trim.face(HUB, ...disc(WHEEL * 0.66, half + 0.013, 10));
  }
  // lights, plates and bumpers at both ends
  const end = (colour: string, front: boolean, z0: number, z1: number, y0: number, y1: number): void => {
    const x = X(front ? 1 : 0) + (front ? 0.012 : -0.012);
    trim.loft(colour, [[x, y0, z0], [x, y0, z1], [x, y1, z1], [x, y1, z0]], [[x - (front ? 0.2 : -0.2), y0, z0], [x - (front ? 0.2 : -0.2), y0, z1], [x - (front ? 0.2 : -0.2), y1, z1], [x - (front ? 0.2 : -0.2), y1, z0]]);
  };
  for (const s of [1, -1]) {
    end('#e9edf0', true, s * (half - 0.42), s * (half - 0.1), 0.52, 0.66);
    end('#8e1f1c', false, s * (half - 0.28), s * (half - 0.08), 0.6, 0.84);
  }
  end(TRIM, true, -0.5, 0.5, 0.34, 0.48);
  end('#f2f2ee', true, -0.26, 0.26, 0.36, 0.46);
  end('#e3c33a', false, -0.26, 0.26, 0.46, 0.57);
  return { paint: paint.build(), trim: trim.build() };
}

/** A lamp on y = 0 with its arm reaching along +x. */
function lampShape(THREE: Three, tall: boolean): ThreeNs.BufferGeometry {
  const f = new Faces(THREE);
  const high = tall ? 8.5 : 5.5, arm = tall ? 1.8 : 0.9, thick = tall ? 0.085 : 0.06;
  const post = '#5f666b', head = '#3f4549';
  const disc = (r: number, y: number): P3[] => ring(8, (a) => [Math.cos(a) * r, y, Math.sin(a) * r]);
  f.loft(post, disc(thick * 1.7, -0.3), disc(thick * 1.6, 1.1));
  f.loft(post, disc(thick, 1.1), disc(thick * 0.65, high));
  const bar = (x: number, y: number, r: number): P3[] => [[x, y - r, -r], [x, y + r, -r], [x, y + r, r], [x, y - r, r]];
  f.loft(post, bar(-0.03, high - 0.05, 0.035), bar(arm, high + 0.12, 0.03));
  const long = tall ? 0.7 : 0.5, w = tall ? 0.15 : 0.12, y = high + 0.1;
  f.loft(head, [[arm - 0.1, y, -w], [arm + long, y, -w * 0.8], [arm + long, y, w * 0.8], [arm - 0.1, y, w]], [[arm - 0.1, y + 0.12, -w * 0.7], [arm + long - 0.05, y + 0.07, -w * 0.5], [arm + long - 0.05, y + 0.07, w * 0.5], [arm - 0.1, y + 0.12, w * 0.7]]);
  f.face('#f4efd9', [arm + 0.02, y - 0.006, -w * 0.7], [arm + long - 0.05, y - 0.006, -w * 0.6], [arm + long - 0.05, y - 0.006, w * 0.6], [arm + 0.02, y - 0.006, w * 0.7]);
  return f.build();
}

/** A box from one corner to the opposite one. */
export function block(f: Faces, colour: string, [x0, y0, z0]: P3, [x1, y1, z1]: P3): void {
  f.loft(colour, [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]]);
}

/** A slatted bench on y = 0, facing +x. Its legs go into the ground, which may fall away a little. */
function benchShape(THREE: Three): ThreeNs.BufferGeometry {
  const f = new Faces(THREE), long = BENCH.length / 2, deep = BENCH.depth / 2;
  const wood = '#8a5f3a', iron = '#2f3336';
  for (const z of [-long + 0.15, long - 0.15]) {
    block(f, iron, [deep - 0.1, -0.3, z - 0.025], [deep - 0.04, 0.42, z + 0.025]);
    block(f, iron, [-deep + 0.08, -0.3, z - 0.025], [-deep + 0.14, 0.42, z + 0.025]);
    block(f, iron, [-deep + 0.08, 0.37, z - 0.025], [deep - 0.04, 0.42, z + 0.025]);
    // the back leans away
    f.loft(iron, [[-deep + 0.08, 0.42, z - 0.025], [-deep + 0.14, 0.42, z - 0.025], [-deep + 0.14, 0.42, z + 0.025], [-deep + 0.08, 0.42, z + 0.025]],
      [[-deep, 0.86, z - 0.025], [-deep + 0.05, 0.86, z - 0.025], [-deep + 0.05, 0.86, z + 0.025], [-deep, 0.86, z + 0.025]]);
  }
  for (const x of [-0.11, 0.02, 0.15]) block(f, wood, [x, 0.42, -long], [x + 0.11, 0.455, long]);
  for (const [x, y] of [[-deep + 0.11, 0.55], [-deep + 0.075, 0.72]]) block(f, wood, [x, y, -long], [x + 0.035, y + 0.12, long]);
  return f.build();
}

/** A litter bin on y = 0 with its mouth towards +x. */
function binShape(THREE: Three): ThreeNs.BufferGeometry {
  const f = new Faces(THREE), body = '#2f4b3c', dark = '#121513';
  block(f, dark, [-0.2, -0.1, -0.2], [0.2, 0.06, 0.2]);
  block(f, body, [-0.24, 0.06, -0.24], [0.24, 0.98, 0.24]);
  f.loft(body, [[-0.27, 0.98, -0.27], [0.27, 0.98, -0.27], [0.27, 0.98, 0.27], [-0.27, 0.98, 0.27]], [[-0.18, 1.1, -0.18], [0.18, 1.1, -0.18], [0.18, 1.1, 0.18], [-0.18, 1.1, 0.18]]);
  for (const s of [1, -1]) {
    f.face(dark, [s * 0.246, 0.76, -0.17], [s * 0.246, 0.76, 0.17], [s * 0.246, 0.91, 0.17], [s * 0.246, 0.91, -0.17]);
    f.face('#c9b458', [s * 0.246, 0.62, -0.24], [s * 0.246, 0.62, 0.24], [s * 0.246, 0.66, 0.24], [s * 0.246, 0.66, -0.24]);
  }
  return f.build();
}

/** The clocks in the streets: the middle of the faces over the ground, their radius, and from one to the other (m). */
export const CLOCK_POST = { up: 3.55, r: 0.42, deep: 0.3 } as const;
/** An iron post with a drum on it, whose ends look along +x and -x. */
function clockShape(THREE: Three): ThreeNs.BufferGeometry {
  const f = new Faces(THREE), post = '#26382f', gilt = '#b89a4a', { up, r, deep } = CLOCK_POST;
  const flat = (q: number, y: number): P3[] => ring(10, (a) => [Math.cos(a) * q, y, Math.sin(a) * q]), drum = (x: number): P3[] => ring(24, (a) => [x, up + Math.cos(a) * r * 1.12, Math.sin(a) * r * 1.12]);
  f.loft(post, flat(0.2, -0.3), flat(0.19, 0.35));
  f.loft(post, flat(0.13, 0.35), flat(0.11, 0.95));
  f.loft(gilt, flat(0.14, 0.95), flat(0.14, 1.02));
  f.loft(post, flat(0.075, 1.02), flat(0.06, up - r));
  f.loft(gilt, flat(0.1, up - r - 0.16), flat(0.1, up - r - 0.1));
  f.loft(post, drum(-deep / 2), drum(deep / 2));
  f.loft(gilt, flat(0.06, up + r), flat(0.015, up + r + 0.28));
  return f.build();
}

const SHAPES = ['hatch', 'saloon', 'estate', 'van'] as const;

/** The scene's lamps, a mesh for each height, its benches and bins, and its cars, two for each shape: the paint, and all else. */
export function furnitureMeshes(THREE: Three, kit: Kit, { lamps, cars, benches, bins, clocks = [] }: { clocks?: SceneThing[]; lamps: SceneLamp[]; cars: SceneCar[]; benches: SceneThing[]; bins: SceneThing[] }): ThreeNs.InstancedMesh[] {
  const out: ThreeNs.InstancedMesh[] = [];
  const material = kit.painted();
  const stand = (kind: string, of: SceneThing[], shape: () => ThreeNs.BufferGeometry): void => {
    if (!of.length) return;
    const m = new THREE.InstancedMesh(shape(), material, of.length);
    const at = new THREE.Matrix4();
    of.forEach((l, i) => m.setMatrixAt(i, at.makeRotationY(-Math.atan2(l.facing.y, l.facing.x)).setPosition(l.at.x, l.z, l.at.y)));
    m.userData = { kind };
    out.push(m);
  };
  for (const tall of [false, true]) stand('lamp', lamps.filter((l) => l.tall === tall).map((l) => ({ at: l.at, z: l.z, facing: l.toRoad })), () => lampShape(THREE, tall));
  stand('bench', benches, () => benchShape(THREE));
  stand('bin', bins, () => binShape(THREE));
  stand('clock_post', clocks, () => clockShape(THREE));
  return [...out, ...carMeshes(THREE, kit, cars)];
}

/** The cars alone, so that they can come and go without the street being built again. */
export function carMeshes(THREE: Three, kit: Kit, cars: SceneCar[]): ThreeNs.InstancedMesh[] {
  const out: ThreeNs.InstancedMesh[] = [], material = kit.painted();
  for (const shape of SHAPES) {
    const of = cars.filter((c) => c.shape === shape);
    if (!of.length) continue;
    const { paint, trim } = carShape(THREE, shape);
    const body = new THREE.InstancedMesh(paint, material, of.length), rest = new THREE.InstancedMesh(trim, material, of.length);
    const at = new THREE.Matrix4(), tint = new THREE.Color();
    of.forEach((c, i) => {
      const ahead = new THREE.Vector3(c.along.x, c.rise, c.along.y).normalize();
      const up = new THREE.Vector3(-c.along.y, c.lean, c.along.x).cross(ahead).normalize();
      at.makeBasis(ahead, up, new THREE.Vector3().crossVectors(ahead, up)).setPosition(c.at.x, c.z, c.at.y);
      body.setMatrixAt(i, at);
      rest.setMatrixAt(i, at);
      body.setColorAt(i, tint.set(c.colour));
    });
    // which car each instance is, for a click on it
    const ids = of.map((c) => c.id);
    body.userData = { kind: 'car', part: 'paint', ids };
    rest.userData = { kind: 'car', part: 'trim', ids };
    out.push(body, rest);
  }
  return out;
}
