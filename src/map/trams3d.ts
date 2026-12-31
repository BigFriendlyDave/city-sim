// The trams and trains that run through a street view. They are not part of its scene: they stay as the viewer steps along, and only
// move. Where each is comes from street/services.ts.
import type * as ThreeNs from 'three';
import type { Vec2 } from '../core/geom';
import type { City, Depot } from '../model/types';
import { TRAM_REACH, TRAM_TRACK } from '../street/scene';
import { KIND, besideAt, placeOn, runningOn, trainServices, tramServices } from '../street/services';
import type { Kind, Service } from '../street/services';
import type { Scene, SceneLine } from '../street/types';
import { berthAt, depotPoint } from '../street/depots';
import { changesOf, parkedAt } from '../street/empties';
import { Faces, block } from './furniture3d';
import type { P3 } from './furniture3d';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';
import { RAIL_TOP, decked } from './tracks3d';
import { TRAIN_WIRE } from './wires3d';

/** Half a tram's width (m): two of them pass, and the viewer stands between. */
const HALF = 1.17;
const SECTION = KIND.tram.length;
/** The wheels' foot above the line's own height (m): the rails' top. */
const RAILS = { tram: 0.14, rail: RAIL_TOP };
/** Half of each kind's width (m), and where its board hangs: how far back from its nose, how high, its size, and its lean. */
const WIDE = { tram: HALF, rail: 1.36 }, BOARD = { tram: { back: 0.43, up: 2.85, size: [1.6, 0.24], lean: 0.165 }, rail: { back: 0.1, up: 3.04, size: [1.7, 0.22], lean: 0.09 } } as const;
/** A train fades over this far before a tunnel's mouth, or a bridge that its line is hidden in (m). */
const MOUTH = 6;
/** From one section's end to the next, half of what the bellows fill (m). */
const GAP = 0.22;
/** Where the viewer's eye is this near a section's side it starts to fade, and has gone at NEAR less FADES (m). */
const NEAR = 0.3, FADES = 0.25;
/** An eye this far above the rails is over the roof (m). */
const OVER = 4.2;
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

/** A railway carriage facing +x with its wheels on y = 0; an end one has the driver's cab at its front. */
function carriageShape(THREE: Three, colour: string, cab: boolean): ThreeNs.BufferGeometry {
  const f = new Faces(THREE), W = WIDE.rail, LONG = KIND.rail.length, back = -LONG / 2 + 0.3, front = LONG / 2 - (cab ? 0.6 : 0.3);
  const FLOOR = 0.78, BELT = 1.55, HEAD = 2.6, TOP = 3.3, BODY = '#d9dcdb';
  block(f, '#26292c', [back + 0.4, 0.42, -W + 0.25], [front - 0.4, FLOOR, W - 0.25]);
  block(f, colour, [back, FLOOR, -W], [front, BELT, W]);
  block(f, BODY, [back, BELT, -W], [front, TOP, W]);
  // the roof is rounded off
  f.loft(ROOF, [[back, TOP, -W], [front, TOP, -W], [front, TOP, W], [back, TOP, W]], [[back, TOP + 0.32, -W * 0.55], [front, TOP + 0.32, -W * 0.55], [front, TOP + 0.32, W * 0.55], [back, TOP + 0.32, W * 0.55]]);
  const pane = (hue: string, x0: number, x1: number, y0: number, y1: number, out = 0.012): void => {
    for (const s of [1, -1]) f.face(hue, [x0, y0, s * (W + out)], [x1, y0, s * (W + out)], [x1, y1, s * (W + out)], [x0, y1, s * (W + out)]);
  };
  const doors = [-LONG * 0.2, LONG * 0.2], edges = [back, ...doors.flatMap((d) => [d - 0.85, d + 0.85]), front];
  for (const d of doors) {
    pane('#4a5055', d - 0.72, d + 0.72, FLOOR + 0.03, HEAD + 0.12);
    for (const s of [-1, 1]) pane(GLASS, d + s * 0.35 - 0.24, d + s * 0.35 + 0.24, BELT, HEAD, 0.02);
  }
  for (let e = 0; e < edges.length; e += 2) {
    const a = edges[e] + 0.25, b = edges[e + 1] - 0.25, n = Math.max(1, Math.round((b - a) / 1.7)), w = (b - a) / n;
    for (let k = 0; k < n; k++) pane(GLASS, a + k * w + 0.08, a + (k + 1) * w - 0.08, BELT + 0.12, HEAD);
  }
  // two bogies, two pairs of wheels each
  for (const x of [back + 2.6, front - 2.6]) {
    for (const s of [1, -1]) block(f, '#1c1e20', [x - 1.3, 0.28, s * 0.86 - 0.08], [x + 1.3, 0.62, s * 0.86 + 0.08]);
    for (const o of [-0.9, 0.9]) for (const s of [1, -1]) {
      const ring = (z: number): P3[] => Array.from({ length: 10 }, (_, k): P3 => [x + o + Math.cos((k / 10) * 2 * Math.PI) * 0.4, 0.4 + Math.sin((k / 10) * 2 * Math.PI) * 0.4, z]);
      f.loft('#3a3d40', ring(s * 0.7), ring(s * 0.82));
    }
  }
  if (!cab) {
    // the arm up to the wire
    const roof = TOP + 0.3, top = TRAIN_WIRE - RAIL_TOP, mid = (roof + top) / 2;
    block(f, DARK, [-1, roof, -0.6], [1, roof + 0.1, 0.6]);
    for (const s of [1, -1]) {
      const bar = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void => {
        const end = (x: number, y: number, z: number): P3[] => [[x - 0.03, y, z - 0.03], [x + 0.03, y, z - 0.03], [x + 0.03, y, z + 0.03], [x - 0.03, y, z + 0.03]];
        f.loft(DARK, end(x0, y0, s * z0), end(x1, y1, s * z1));
      };
      bar(-0.7, roof + 0.1, 0.4, 0.6, mid, 0.25);
      bar(0.6, mid, 0.25, -0.3, top - 0.03, 0.4);
    }
    block(f, DARK, [-0.4, top - 0.06, -0.8], [-0.18, top, 0.8]);
  }
  if (cab) {
    const tip = LONG / 2, w = W - 0.12;
    const step = (hue: string, y0: number, y1: number, t0: number, t1: number): void => f.loft(hue, [[front, y0, -W], [front, y0, W], [front, y1, W], [front, y1, -W]], [[t0, y0, -w], [t0, y0, w], [t1, y1, w], [t1, y1, -w]]);
    step('#f0c419', FLOOR, 1.75, tip, tip);
    step(GLASS, 1.75, 2.85, tip, tip - 0.1);
    step(BODY, 2.85, TOP, tip - 0.1, tip - 0.16);
    f.loft(ROOF, [[front, TOP, -W], [front, TOP, W], [tip - 0.16, TOP, w], [tip - 0.16, TOP, -w]], [[front, TOP + 0.32, -W * 0.55], [front, TOP + 0.32, W * 0.55], [front + 0.05, TOP + 0.3, W * 0.5], [front + 0.05, TOP + 0.3, -W * 0.5]]);
    for (const s of [1, -1]) block(f, '#fff6d8', [tip - 0.02, 1.1, s * 0.85 - 0.13], [tip + 0.02, 1.32, s * 0.85 + 0.13]);
    for (const s of [1, -1]) block(f, '#2b2e31', [tip - 0.1, 0.62, s * 0.8 - 0.12], [tip + 0.25, 0.86, s * 0.8 + 0.12]);
  }
  for (const x of cab ? [back] : [back, front]) { const o = x < 0 ? -0.36 : 0.36; block(f, DARK, [Math.min(x, x + o), 0.9, -0.75], [Math.max(x, x + o), TOP - 0.15, 0.75]); }
  return f.build();
}

interface Section { all: ThreeNs.Group; body: ThreeNs.Mesh; paint: ThreeNs.MeshLambertMaterial; shade: ThreeNs.Mesh; dark: ThreeNs.MeshBasicMaterial; board: ThreeNs.Mesh | null }
interface Tram { sections: Section[] }

export interface TramView {
  /** What to put in the scene. */
  all: ThreeNs.Group;
  /** Takes up the lines of a new street. */
  street(scene: Pick<Scene, 'lines' | 'roads' | 'depots'>): void;
  /** Puts every tram and train in its place at a time (s), for an eye at `eye`; says whether any is within sight's reach. */
  place(t: number, eye: Vec2 & { z: number }): boolean;
  /** Whether the camera sees one, were nothing in the way. */
  inView(camera: ThreeNs.PerspectiveCamera): boolean;
  /** Whether there are lines for them here at all. */
  any(): boolean;
  /** Those drawn: which, where, and how solid. */
  shown(): { id: string; at: Vec2; solid: number }[];
  dispose(): void;
}

export function makeTrams(THREE: Three, kit: Kit, city: City): TramView {
  const all = new THREE.Group(), hold: Hold = kit.hold();
  const shapes = new Map<string, ThreeNs.BufferGeometry>();
  const shape = (kind: Kind, colour: string, cab: boolean): ThreeNs.BufferGeometry => {
    const key = `${kind}|${colour}|${cab}`;
    let g = shapes.get(key);
    if (!g) { g = (kind === 'rail' ? carriageShape : sectionShape)(THREE, colour, cab); shapes.set(key, g); }
    return g;
  };
  const pools = new Map<Service, Tram[]>();
  let lines: SceneLine[] = [], hidden = new Map<SceneLine, (p: Vec2, within?: number) => boolean>(), shown: { id: string; at: Vec2; solid: number }[] = [];
  const shades = new Map<Kind, ThreeNs.PlaneGeometry>(), boards = new Map<Kind, ThreeNs.PlaneGeometry>();
  /** Those that run where there are such lines. */
  const services = (): Service[] => [...(lines.some((l) => l.kind === 'tram') ? tramServices(city) : []), ...(lines.some((l) => l.kind === 'rail') ? trainServices(city) : []), ...(lines.some((l) => l.kind === 'rail') ? changesOf(city).flatMap((c) => c.runs) : [])];

  const make = (v: Service): Tram => {
    const { sections: SECTIONS, length } = KIND[v.kind], hung = BOARD[v.kind];
    if (!shades.has(v.kind)) shades.set(v.kind, new THREE.PlaneGeometry(length, WIDE[v.kind] * 2 + 0.5).rotateX(-Math.PI / 2));
    if (!boards.has(v.kind)) boards.set(v.kind, new THREE.PlaneGeometry(...hung.size).rotateY(Math.PI / 2));
    // the number and the place, without what tells it from others of the name
    const place = v.to.replace(/ \(.*\)$/, ''), text = v.kind === 'tram' ? `${v.route.name.replace(/^Tram /, '')}  ${place}` : place.replace(/ Station$/, '');
    const sections = Array.from({ length: SECTIONS }, (_, k): Section => {
      const cab = k === 0 || k === SECTIONS - 1, paint = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true });
      const dark = new THREE.MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0.35, depthWrite: false });
      const body = new THREE.Mesh(shape(v.kind, v.route.colour, cab), paint), shade = new THREE.Mesh(shades.get(v.kind)!, dark), group = new THREE.Group();
      body.receiveShadow = true;
      body.userData = { kind: 'tram' };
      shade.position.y = v.kind === 'tram' ? 0 : -0.1;
      group.add(body, shade);
      let board: ThreeNs.Mesh | null = null;
      if (cab) {
        board = new THREE.Mesh(boards.get(v.kind)!, hold.board(text, '#15181a', '#ffc64a', false));
        // on the brow, which leans back a little
        board.position.set(length / 2 - hung.back, hung.up, 0);
        board.rotation.z = hung.lean;
        body.add(board);
      }
      if (k === SECTIONS - 1) body.rotation.y = Math.PI;
      all.add(group);
      return { all: group, body, paint, shade, dark, board };
    });
    return { sections };
  };

  // those that stand in the depots, a place for each track; which are there is seen to as time goes by
  const parked = new THREE.Group(), idle = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true });
  let yards: { depot: Depot; other: string; berths: { all: ThreeNs.Group; bodies: ThreeNs.Mesh[]; colour: string }[] }[] = [];
  const stable = (depots: NonNullable<Scene['depots']>): void => {
    parked.clear();
    if (depots.length) all.add(parked); else all.remove(parked);
    yards = depots.map((d) => {
      const { sections: N, length } = KIND.rail, tilt = Math.atan(d.rise), hung = BOARD.rail;
      // of a line that goes by
      const other = trainServices(city).find((v) => v.track!.some((t) => t?.edge === d.edge))?.route.colour ?? '#5a6b7a';
      return { depot: d, other, berths: d.tracks.map((t, track) => {
        const berth = new THREE.Group(), bodies: ThreeNs.Mesh[] = [];
        for (let k = 0; k < N; k++) {
          const cab = k === 0 || k === N - 1, u = berthAt(d, track) + ((N - 1) / 2 - k) * length, p = depotPoint(d, u, t.y), body = new THREE.Mesh(shape('rail', other, cab), idle), group = new THREE.Group();
          if (k === N - 1) body.rotation.y = Math.PI;
          body.receiveShadow = true;
          body.userData = { kind: 'parked_train' };
          group.add(body);
          bodies.push(body);
          if (cab) {
            if (!boards.has('rail')) boards.set('rail', new THREE.PlaneGeometry(...hung.size).rotateY(Math.PI / 2));
            const board = new THREE.Mesh(boards.get('rail')!, hold.board('Not in service', '#15181a', '#ffc64a', false));
            board.position.set(length / 2 - hung.back, hung.up, 0);
            board.rotation.z = hung.lean;
            body.add(board);
          }
          group.position.set(p.x, d.base + d.rise * u + RAIL_TOP, p.y);
          group.rotation.set(0, -Math.atan2(d.along.y, d.along.x), tilt, 'YXZ');
          berth.add(group);
        }
        parked.add(berth);
        return { all: berth, bodies, colour: other };
      }) };
    });
  };
  /** Those that are in at a time, none beyond the ground that is drawn. */
  const attend = (t: number, eye: Vec2): void => {
    for (const y of yards) {
      // the timetable comes a little after the city does
      const { depot } = y, here = parkedAt(changesOf(city).find((c) => c.depot === depot) ?? { depot, lines: [], berths: depot.tracks.length, period: 0, runs: [] }, t);
      y.berths.forEach((b, track) => {
        const one = here.find((h) => h.track === track);
        b.all.visible = !!one;
        if (!one) return;
        const colour = one.route?.colour ?? y.other;
        if (colour !== b.colour) { b.colour = colour; b.bodies.forEach((m, k) => { m.geometry = shape('rail', colour, k !== 1); }); }
        for (const g of b.all.children) g.visible = Math.hypot(g.position.x - eye.x, g.position.z - eye.y) < FAR;
      });
    }
  };

  /** The height of the middle of a railway edge so far along it, where that is drawn; null where it is not, or is hidden. */
  const edgeAt = (edge: number, along: number, at: Vec2): number | null => {
    for (const l of lines) {
      if (l.route !== `${edge}`) continue;
      if (hidden.get(l)?.(at)) return null;
      let d = l.from ?? 0;
      if (along < d - 0.01) continue;
      for (let i = 1; i < l.pts.length; i++) {
        const len = Math.hypot(l.pts[i].x - l.pts[i - 1].x, l.pts[i].y - l.pts[i - 1].y);
        if (along <= d + len + 0.01) return l.z[i - 1] + (l.z[i] - l.z[i - 1]) * (len ? Math.max(0, Math.min(1, (along - d) / len)) : 0);
        d += len;
      }
    }
    return null;
  };
  /** The same for an empty train's own way: on the railway, or in a depot. */
  const wayAt = (v: Service, s: number): number | null => {
    const { on, z } = v.empty!, { at, piece: i } = placeOn(v, s), t = Math.max(0, Math.min(1, (s - v.along[i]) / (v.along[i + 1] - v.along[i] || 1)));
    const end = (k: number): number | null => { const e = on[k]; return e ? edgeAt(e.edge, e.s, at) : z[k]; }, a = end(i), b = end(i + 1);
    return a === null || b === null ? null : a + (b - a) * t + RAIL_TOP;
  };
  /** The rails' height `s` along a service's line, on its own side; null where the scene does not reach, in a tunnel, or inside a bridge. */
  const heightAt = (v: Service, s: number): number | null => {
    if (v.empty) return wayAt(v, s);
    let along = v.way > 0 ? s : v.along[v.along.length - 1] - s, route = v.route.id;
    if (v.track) {
      const { at, piece } = placeOn(v, s), t = v.track[piece];
      if (!t) return null;
      route = `${t.edge}`;
      along = t.from + (t.back ? -1 : 1) * (s - v.along[piece]);
      for (const [l, inside] of hidden) if (l.route === route && inside(at)) return null;
    }
    for (const l of lines) {
      if (l.route !== route || !l.sides) continue;
      let d = l.from ?? 0;
      if (along < d - 0.01) continue;
      for (let i = 1; i < l.pts.length; i++) {
        const len = Math.hypot(l.pts[i].x - l.pts[i - 1].x, l.pts[i].y - l.pts[i - 1].y);
        if (along <= d + len + 0.01) {
          const t = len ? Math.max(0, Math.min(1, (along - d) / len)) : 0, at = (z: number[]): number => z[i - 1] + (z[i] - z[i - 1]) * t;
          // the driver's left: the line's right, going along it
          const mid = at(l.z);
          if (v.kind === 'rail') return mid + RAILS.rail;
          return mid + ((at(v.way > 0 ? l.sides.right : l.sides.left) - mid) * TRAM_TRACK) / TRAM_REACH + RAILS.tram;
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
    const side = besideAt(v, s);
    return { x: at.x + ((b.y - a.y) / l) * side, y: at.y - ((b.x - a.x) / l) * side, z };
  };

  /** How much of a carriage from `s0` to `s1` there is to see: none of it in a tunnel or a bridge, and less just before one. */
  const open = (v: Service, s0: number, s1: number): number => {
    if (v.kind === 'tram') return 1;
    for (let s = s0; s <= s1; s += (s1 - s0) / 5) if (heightAt(v, s) === null) return 0;
    // the end of the line is no tunnel
    const shut = (s: number): boolean => s >= 0 && s <= v.along[v.along.length - 1] && heightAt(v, s) === null;
    for (const o of [MOUTH / 3, (MOUTH * 2) / 3, MOUTH]) if (shut(s0 - o) || shut(s1 + o)) return (o / MOUTH) * 0.75;
    return 1;
  };

  const ahead = new THREE.Vector3(), side = new THREE.Vector3(), up = new THREE.Vector3(), frustum = new THREE.Frustum(), sphere = new THREE.Sphere(), basis = new THREE.Matrix4();
  const place = (t: number, eye: Vec2 & { z: number }): boolean => {
    shown = [];
    if (!lines.length) { all.visible = false; return false; }
    all.visible = true;
    attend(t, eye);
    for (const v of services()) {
      const { sections: SECTIONS, length: SECTION } = KIND[v.kind], HALF = WIDE[v.kind];
      let pool = pools.get(v), used = 0;
      for (const r of runningOn(v, t)) {
        const { at } = placeOn(v, r.s);
        if (Math.hypot(at.x - eye.x, at.y - eye.y) > FAR) continue;
        // front to back
        const joints = Array.from({ length: SECTIONS + 1 }, (_, k) => joint(v, r.s + (SECTIONS / 2 - k) * SECTION));
        if (joints.every((j, k) => !k || j === null || joints[k - 1] === null)) continue;
        if (!pool) { pool = []; pools.set(v, pool); }
        const tram = (pool[used] ??= make(v));
        used++;
        let solid = 1, some: Section | null = null;
        tram.sections.forEach((sec, k) => {
          const a = joints[k], b = joints[k + 1];
          if (!a || !b) { sec.all.visible = false; return; }
          const front = r.s + (SECTIONS / 2 - k) * SECTION;
          ahead.set(a.x - b.x, a.z - b.z, a.y - b.y).normalize();
          side.set(-ahead.z, 0, ahead.x).normalize();
          up.crossVectors(side, ahead);
          basis.makeBasis(ahead, up, side);
          sec.all.quaternion.setFromRotationMatrix(basis);
          sec.all.position.set((a.x + b.x) / 2, (a.z + b.z) / 2, (a.y + b.y) / 2);
          // how far the eye is from its sides, in plan
          const dx = eye.x - sec.all.position.x, dy = eye.y - sec.all.position.z, l = Math.hypot(ahead.x, ahead.z) || 1;
          const f = Math.abs((dx * ahead.x + dy * ahead.z) / l) - SECTION / 2, w = Math.abs((dx * -ahead.z + dy * ahead.x) / l) - HALF;
          const above = eye.z - sec.all.position.y; // from a bridge it is seen going by below
          const off = above > OVER ? NEAR : f > 0 && w > 0 ? Math.hypot(f, w) : Math.max(f, w);
          const here = Math.min(r.there, open(v, front - SECTION, front), Math.max(0, Math.min(1, (off - NEAR + FADES) / FADES)));
          solid = Math.min(solid, here);
          sec.all.visible = here > 0.02;
          if (sec.all.visible && (!some || k === 1)) some = sec;
          if (sec.paint.transparent !== here < 1) { sec.paint.transparent = here < 1; sec.paint.needsUpdate = true; }
          sec.paint.opacity = here;
          sec.dark.opacity = 0.35 * here;
          if (sec.board) sec.board.visible = here > 0.6;
        });
        const seen = some as Section | null;
        if (seen) shown.push({ id: r.id, at: { x: seen.all.position.x, y: seen.all.position.z }, solid });
      }
      pool?.slice(used).forEach((x) => x.sections.forEach((s) => { s.all.visible = false; }));
    }
    return shown.length > 0;
  };

  return {
    all, place,
    street(scene) {
      lines = scene.lines.filter((l) => l.pts.length > 1);
      stable(scene.depots ?? []);
      hidden = new Map();
      for (const l of lines) { const inside = l.kind === 'rail' ? decked(scene, l) : undefined; if (inside) hidden.set(l, inside); }
      // where no service runs a pool of an earlier street is not looked at again
      const now = new Set(services());
      for (const [v, p] of pools) if (!now.has(v)) p.forEach((x) => x.sections.forEach((s) => { s.all.visible = false; }));
    },
    any: () => lines.length > 0,
    inView(camera) {
      if (!shown.length) return false;
      frustum.setFromProjectionMatrix(basis.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      return all.children.some((g) => g !== parked && g.visible && frustum.intersectsSphere(sphere.set(g.position, 10)));
    },
    shown: () => shown,
    dispose() {
      for (const p of pools.values()) for (const x of p) for (const s of x.sections) { s.paint.dispose(); s.dark.dispose(); }
      for (const g of shapes.values()) g.dispose();
      for (const g of [...shades.values(), ...boards.values()]) g.dispose();
      idle.dispose();
      hold.release();
    },
  };
}
