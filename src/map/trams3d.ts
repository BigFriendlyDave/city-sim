// The trams that run through a street view. They are not part of its scene: they stay as the viewer steps along, and only
// move. Where each is comes from street/services.ts.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import type { City } from '../model/types';
import { TRAM_REACH, TRAM_TRACK } from '../street/scene';
import { SECTION, SECTIONS, placeOn, runningOn, tramServices } from '../street/services';
import type { Service } from '../street/services';
import type { SceneLine } from '../street/types';
import { Faces, block } from './furniture3d';
import type { P3 } from './furniture3d';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';

/** Half a tram's width (m): two of them pass, and the viewer stands between. */
const HALF = 1.17;
/** The wheels' foot above the street's own height (m): the rails' top. */
const RAILS = 0.14;
/** From one section's end to the next, half of what the bellows fill (m). */
const GAP = 0.22;
/** Where the viewer's eye is this near a section's side it starts to fade, and has gone at NEAR less FADES (m). */
const NEAR = 0.3, FADES = 0.25;
/** Drawn as far off as the street is, about (m). */
const FAR = 250;
const DARK = '#23272b', GLASS = '#34424d', PALE = '#ece8dc', ROOF = '#8d9296';

/** A section facing +x with its wheels on y = 0; an end one has the driver's cab at its front. */
function sectionShape(THREE: Three, colour: string, cab: boolean): ThreeNs.BufferGeometry {
  const f = new Faces(THREE), back = -SECTION / 2 + GAP, front = SECTION / 2 - (cab ? 0.9 : GAP);
  const FOOT = 0.32, BELT = 1.2, SILL = 1.28, HEAD = 2.55, TOP = 3.15;
  const across = (x: number, y: number, w = HALF): [P3, P3] => [[x, y, -w], [x, y, w]];
  const box = (hue: string, y0: number, y1: number, w = HALF): void => block(f, hue, [back, y0, -w], [front, y1, w]);
  box(DARK, 0.12, FOOT, HALF - 0.12);
  box(colour, FOOT, BELT);
  box(PALE, BELT, TOP);
  f.loft(ROOF, [...across(back, TOP), ...across(front, TOP).reverse() as [P3, P3]], [...across(back, TOP + 0.14, HALF - 0.25), ...across(front, TOP + 0.14, HALF - 0.25).reverse() as [P3, P3]]);
  // glass and doors lie a hair proud of the side
  const pane = (hue: string, x0: number, x1: number, y0: number, y1: number, out = 0.012): void => {
    for (const s of [1, -1]) f.face(hue, [x0, y0, s * (HALF + out)], [x1, y0, s * (HALF + out)], [x1, y1, s * (HALF + out)], [x0, y1, s * (HALF + out)]);
  };
  const long = front - back, door = back + long * 0.52, wide = 1.3;
  pane(DARK, door - wide / 2 - 0.06, door + wide / 2 + 0.06, FOOT + 0.04, HEAD + 0.06);
  for (const s of [-1, 1]) pane(GLASS, door + (s * wide) / 4 - wide / 4 + 0.04, door + (s * wide) / 4 + wide / 4 - 0.04, FOOT + 0.14, HEAD, 0.02);
  for (const [a, b] of [[back + 0.15, door - wide / 2 - 0.2], [door + wide / 2 + 0.2, front - 0.15]]) {
    const n = Math.max(1, Math.round((b - a) / 1.3)), w = (b - a) / n;
    for (let k = 0; k < n; k++) pane(GLASS, a + k * w + 0.04, a + (k + 1) * w - 0.04, SILL, HEAD);
  }
  for (const x of [back + 1.3, front - 1.2]) for (const s of [1, -1]) block(f, '#17181a', [x - 0.75, 0, s * 0.6], [x + 0.75, 0.3, s * 0.85]);
  if (cab) {
    // the nose narrows and leans back: skirt, windscreen, and the board's brow
    const tip = SECTION / 2, w = HALF - 0.3;
    f.loft(colour, [[front, FOOT, -HALF], [front, FOOT, HALF], [front, BELT, HALF], [front, BELT, -HALF]], [[tip, FOOT, -w], [tip, FOOT, w], [tip - 0.05, BELT, w], [tip - 0.05, BELT, -w]]);
    f.loft(GLASS, [[front, BELT, -HALF], [front, BELT, HALF], [front, HEAD, HALF], [front, HEAD, -HALF]], [[tip - 0.05, BELT, -w], [tip - 0.05, BELT, w], [tip - 0.4, HEAD, w], [tip - 0.4, HEAD, -w]]);
    f.loft(PALE, [[front, HEAD, -HALF], [front, HEAD, HALF], [front, TOP, HALF], [front, TOP, -HALF]], [[tip - 0.4, HEAD, -w], [tip - 0.4, HEAD, w], [tip - 0.5, TOP, w], [tip - 0.5, TOP, -w]]);
    for (const s of [1, -1]) block(f, '#fff6d8', [tip - 0.02, 0.62, s * 0.5 - 0.12], [tip + 0.015, 0.8, s * 0.5 + 0.12]);
    block(f, DARK, [front, 0.12, -w], [tip - 0.1, FOOT, w]);
  } else {
    // the arm up to the wire
    for (const s of [1, -1]) {
      f.loft(DARK, [[-0.9, TOP + 0.1, s * 0.4 - 0.03], [-0.84, TOP + 0.1, s * 0.4 - 0.03], [-0.84, TOP + 0.1, s * 0.4 + 0.03], [-0.9, TOP + 0.1, s * 0.4 + 0.03]], [[0.5, 4.4, s * 0.25 - 0.03], [0.56, 4.4, s * 0.25 - 0.03], [0.56, 4.4, s * 0.25 + 0.03], [0.5, 4.4, s * 0.25 + 0.03]]);
      f.loft(DARK, [[0.5, 4.4, s * 0.25 - 0.03], [0.56, 4.4, s * 0.25 - 0.03], [0.56, 4.4, s * 0.25 + 0.03], [0.5, 4.4, s * 0.25 + 0.03]], [[-0.4, 5.42, s * 0.4 - 0.02], [-0.35, 5.42, s * 0.4 - 0.02], [-0.35, 5.42, s * 0.4 + 0.02], [-0.4, 5.42, s * 0.4 + 0.02]]);
    }
    block(f, DARK, [-0.48, 5.4, -0.75], [-0.28, 5.45, 0.75]);
  }
  // what joins it to the next
  for (const x of cab ? [back] : [back, front]) { const o = x < 0 ? -GAP - 0.04 : GAP + 0.04; block(f, DARK, [Math.min(x, x + o), 0.4, -HALF + 0.12], [Math.max(x, x + o), TOP - 0.05, HALF - 0.12]); }
  return f.build();
}

interface Section { all: ThreeNs.Group; body: ThreeNs.Mesh; paint: ThreeNs.MeshLambertMaterial; shade: ThreeNs.Mesh; dark: ThreeNs.MeshBasicMaterial; board: ThreeNs.Mesh | null }
interface Tram { sections: Section[] }

export interface TramView {
  /** What to put in the scene. */
  all: ThreeNs.Group;
  /** Takes up the tram lines of a new street. */
  street(lines: readonly SceneLine[]): void;
  /** Puts every tram in its place at a time (s), for an eye at `eye`; says whether any is within sight's reach. */
  place(t: number, eye: Vec2): boolean;
  /** Whether the camera sees one, were nothing in the way. */
  inView(camera: ThreeNs.PerspectiveCamera): boolean;
  /** Whether trams run here at all. */
  any(): boolean;
  /** Those drawn: which, where, and how solid. */
  shown(): { id: string; at: Vec2; solid: number }[];
  dispose(): void;
}

export function makeTrams(THREE: Three, kit: Kit, city: City): TramView {
  const all = new THREE.Group(), hold: Hold = kit.hold();
  const shapes = new Map<string, ThreeNs.BufferGeometry>();
  const shape = (colour: string, cab: boolean): ThreeNs.BufferGeometry => {
    const key = `${colour}|${cab}`;
    let g = shapes.get(key);
    if (!g) { g = sectionShape(THREE, colour, cab); shapes.set(key, g); }
    return g;
  };
  const pools = new Map<Service, Tram[]>();
  let lines: SceneLine[] = [], shown: { id: string; at: Vec2; solid: number }[] = [];
  let shadeGeo: ThreeNs.PlaneGeometry | null = null, boardGeo: ThreeNs.PlaneGeometry | null = null;

  const make = (v: Service): Tram => {
    shadeGeo ??= new THREE.PlaneGeometry(SECTION, HALF * 2 + 0.5).rotateX(-Math.PI / 2);
    boardGeo ??= new THREE.PlaneGeometry(1.6, 0.24).rotateY(Math.PI / 2);
    // the number and the place, without what tells it from others of the name
    const text = `${v.route.name.replace(/^Tram /, '')}  ${v.to.replace(/ \(.*\)$/, '')}`;
    const sections = Array.from({ length: SECTIONS }, (_, k): Section => {
      const cab = k === 0 || k === SECTIONS - 1, paint = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true });
      const dark = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.35, depthWrite: false });
      const body = new THREE.Mesh(shape(v.route.colour, cab), paint), shade = new THREE.Mesh(shadeGeo!, dark), group = new THREE.Group();
      body.receiveShadow = true;
      body.userData = { kind: 'tram' };
      shade.position.y = 0.02 - RAILS + 0.12;
      group.add(body, shade);
      let board: ThreeNs.Mesh | null = null;
      if (cab) {
        board = new THREE.Mesh(boardGeo!, hold.board(text, '#15181a', '#ffc64a', false));
        // on the brow, which leans back a little
        board.position.set(SECTION / 2 - 0.43, 2.85, 0);
        board.rotation.z = 0.165;
        body.add(board);
      }
      if (k === SECTIONS - 1) body.rotation.y = Math.PI;
      all.add(group);
      return { all: group, body, paint, shade, dark, board };
    });
    return { sections };
  };

  /** The rails' height `s` along a service's line, on its own side of the street; null where the street does not reach. */
  const heightAt = (v: Service, s: number): number | null => {
    const along = v.way > 0 ? s : v.along[v.along.length - 1] - s;
    for (const l of lines) {
      if (l.route !== v.route.id || !l.sides) continue;
      let d = l.from ?? 0;
      if (along < d - 0.01) continue;
      for (let i = 1; i < l.pts.length; i++) {
        const len = Math.hypot(l.pts[i].x - l.pts[i - 1].x, l.pts[i].y - l.pts[i - 1].y);
        if (along <= d + len + 0.01) {
          const t = len ? Math.max(0, Math.min(1, (along - d) / len)) : 0, at = (z: number[]): number => z[i - 1] + (z[i] - z[i - 1]) * t;
          // the driver's left: the line's right, going along it
          const mid = at(l.z);
          return mid + ((at(v.way > 0 ? l.sides.right : l.sides.left) - mid) * TRAM_TRACK) / TRAM_REACH + RAILS;
        }
        d += len;
      }
    }
    return null;
  };
  /** A joint of a tram: a point over the middle of its track. */
  const joint = (v: Service, s: number): { x: number; y: number; z: number } | null => {
    const z = heightAt(v, s);
    if (z === null) return null;
    const { at } = placeOn(v, s), a = placeOn(v, s - 1).at, b = placeOn(v, s + 1).at, l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: at.x + ((b.y - a.y) / l) * TRAM_TRACK, y: at.y - ((b.x - a.x) / l) * TRAM_TRACK, z };
  };

  const ahead = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), frustum = new THREE.Frustum(), sphere = new THREE.Sphere(), basis = new THREE.Matrix4();
  const place = (t: number, eye: Vec2): boolean => {
    shown = [];
    if (!lines.length) { all.visible = false; return false; }
    all.visible = true;
    for (const v of tramServices(city)) {
      let pool = pools.get(v), used = 0;
      if (lines.some((l) => l.route === v.route.id)) for (const r of runningOn(v, t)) {
        const { at } = placeOn(v, r.s);
        if (Math.hypot(at.x - eye.x, at.y - eye.y) > FAR) continue;
        // front to back
        const joints = Array.from({ length: SECTIONS + 1 }, (_, k) => joint(v, r.s + (SECTIONS / 2 - k) * SECTION));
        if (joints.some((j) => j === null)) continue;
        if (!pool) { pool = []; pools.set(v, pool); }
        const tram = (pool[used] ??= make(v));
        used++;
        let solid = 1;
        tram.sections.forEach((sec, k) => {
          const a = joints[k]!, b = joints[k + 1]!;
          ahead.set(a.x - b.x, a.z - b.z, a.y - b.y).normalize();
          side.set(-ahead.z, 0, ahead.x).normalize();
          up.crossVectors(side, ahead);
          basis.makeBasis(ahead, up, side);
          sec.all.quaternion.setFromRotationMatrix(basis);
          sec.all.position.set((a.x + b.x) / 2, (a.z + b.z) / 2, (a.y + b.y) / 2);
          // how far the eye is from its sides, in plan
          const dx = eye.x - sec.all.position.x, dy = eye.y - sec.all.position.z, l = Math.hypot(ahead.x, ahead.z) || 1;
          const f = Math.abs((dx * ahead.x + dy * ahead.z) / l) - SECTION / 2, w = Math.abs((dx * -ahead.z + dy * ahead.x) / l) - HALF;
          const off = f > 0 && w > 0 ? Math.hypot(f, w) : Math.max(f, w);
          const here = Math.min(r.there, Math.max(0, Math.min(1, (off - NEAR + FADES) / FADES)));
          solid = Math.min(solid, here);
          sec.all.visible = here > 0.02;
          if (sec.paint.transparent !== here < 1) { sec.paint.transparent = here < 1; sec.paint.needsUpdate = true; }
          sec.paint.opacity = here;
          sec.dark.opacity = 0.35 * here;
          if (sec.board) sec.board.visible = here > 0.6;
        });
        shown.push({ id: r.id, at: { x: tram.sections[1].all.position.x, y: tram.sections[1].all.position.z }, solid });
      }
      pool?.slice(used).forEach((x) => x.sections.forEach((s) => { s.all.visible = false; }));
    }
    return shown.length > 0;
  };

  return {
    all, place,
    street(next) { lines = next.filter((l) => l.kind === 'tram'); },
    any: () => lines.length > 0,
    inView(camera) {
      if (!shown.length) return false;
      frustum.setFromProjectionMatrix(basis.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      return all.children.some((g) => g.visible && frustum.intersectsSphere(sphere.set(g.position, SECTION)));
    },
    shown: () => shown,
    dispose() {
      for (const p of pools.values()) for (const x of p) for (const s of x.sections) { s.paint.dispose(); s.dark.dispose(); }
      for (const g of shapes.values()) g.dispose();
      shadeGeo?.dispose();
      boardGeo?.dispose();
      hold.release();
    },
  };
}
