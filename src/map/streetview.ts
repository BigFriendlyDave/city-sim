// The street view on the page: a three.js camera at eye level inside the scene built from the city data. It decides no
// look detail (street3d.ts and the Scene hold those); it owns the camera, the step arrows, the label and the overlay.
// three is loaded with a dynamic import, so the map's first load does not carry it.
import type * as ThreeNs from 'three';
import type { City } from '../model/types';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { SceneCar, Step, Viewpoint } from '../street/types';
import { angleBetween, keyStep, placeLabel, stepsFrom, whereabouts } from '../street/walk';
import { SCENE_RADIUS, arrowHeight, buildScene } from '../street/scene';
import { carWords, carsAround, plateOf } from '../street/cars';
import { nearFirst, parkedCars, type Parked } from './parked';
import { makeClocks } from './clocks3d';
import type { Clocks } from './clocks3d';
import { makeTrams } from './trams3d';
import type { Now } from '../street/walkers';
import { makeWalkers } from './walkers3d';
import type { Walkers } from './walkers3d';
import { disposeObject, replaceCars, sceneToObject } from './street3d';
import { makeKit, makeSky } from './textures';
import { SUN, makeLight } from './light';
import { showNotice } from './notice';

const SKY = '#bdd3e4';
/** How far along the view the eye stands (m), so that a road's corner right under the viewer is behind the camera and
 * not in its plane, where a software renderer draws the triangles wrongly. */
const EYE_AHEAD = 0.05;
const MAX_PITCH = Math.PI / 3;
const TURN_PER_PX = 0.005;
const KEY_TURN = Math.PI / 36;
/** The arrow sits this far ahead on the road (a step is 10 m). */
const ARROW_AHEAD = 6;
/** Where a step goes up or down by more than this, its arrow is tilted. */
const STEEP = 0.15;
/** A click this close (CSS px) to an arrow's centre takes that step. */
const ARROW_PICK_PX = 60;

/** A finger is less steady than a mouse: this much movement (CSS px) is still a click. */
const STILL = { touch: 12, other: 4 };
/** A plate can be read from this near (m). */
const PLATE_FROM = 35;
/** With a case open the cars this near are waited for before the street first shows (m), but no longer than this (ms). */
const CARS_NEAR = 120, CARS_WAIT = 4000;
/** And those this far out of view are asked about, to be known before they come into it (m). */
const CARS_BEYOND = 30;

/** `refresh` says that the case may have moved on. */
export interface StreetViewHandle { close(): void; refresh(): void }

/** What the case makes of a car: `go` is a plot by it, where the detective has first to travel. */
export type PlateRead = { how: 'refused'; reason: string; go?: string } | { how: 'read'; keeper: string; means: string; clock: string };
/** The case being played, for looking into cars; `open` says whether there is one. */
export interface CarDesk {
  open(): boolean;
  /** Settles once a saved case is taken up, or cannot be. */
  ready(): Promise<void>;
  /** The time in the case being played, in words, and the minute of the day; null if there is none. */
  clock(): { stamp: string; text: string; minute: number } | null;
  parked(spaces: string[]): Promise<Parked | null>;
  check(carId: string): Promise<PlateRead>;
  go(plotId: string): void;
}

interface DebugView {
  vp: Viewpoint;
  plotIds: string[];
  h: number;
  pitch: number;
  frames: number;
  arrows(): { x: number; y: number; heading: number; visible: boolean }[];
  setLook(h: number, pitch: number): void;
  /** The cars drawn: where each is on screen, and what it is. */
  cars(): { id: string; at: Vec2; x: number; y: number; visible: boolean; words: string; plate: string }[];
  /** Whether what stands in every space in view is known. */
  parked(): 'known' | 'asking';
  /** The trams and trains drawn, and a way to hold them at a time (s), and people at a minute of the day, or let them run again (null). */
  trams(): { id: string; at: Vec2; solid: number }[];
  holdTrams(t: number | null, minute?: number): void;
  /** The people drawn, who go by the same time. */
  walkers(): ReturnType<Walkers['shown']>;
  /** The clocks' faces, and what the station boards say. */
  clocks(): ReturnType<Clocks['shown']>;
  /** What the GPU holds, and how many textures the kit says there should be. */
  info(): { textures: number; geometries: number; kit: { shared: number; held: number }; drawn: number };
}
const debugRoot = (): { streetView?: DebugView } | undefined => (window as unknown as { __debug?: { streetView?: DebugView } }).__debug;

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    const gl = (c.getContext('webgl2') ?? c.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch { return false; }
}

/** At least this long between pictures that only trams ask for, and between looks for a tram when none is in view (ms). */
const TRAM_FRAME = 30, TRAM_LOOK = 250;
/** The clocks and boards are looked at so often (ms). */
const CLOCK_LOOK = 1000;
const nextPaint = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/**
 * Drop to eye level at `vp`: drag or the left and right keys turn the view, a click on a road arrow (or the up key)
 * steps about 10 m, a click on a car tells about it, and the Map button (or Escape) closes it, calling `onClose` with the last viewpoint's position.
 */
export function openStreetView(city: City, vp: Viewpoint, onClose: (at: Vec2) => void, desk?: CarDesk): StreetViewHandle {
  if (!webglAvailable()) {
    showNotice('Street view needs WebGL');
    return { close() {}, refresh() {} };
  }
  let cur = vp;
  let closed = false;
  let heading = vp.heading;
  let pitch = -0.05;
  let frames = 0;
  let plotIds: string[] = [];
  let steps: Step[] = [];
  let raf = 0;

  const root = document.createElement('div');
  root.id = 'streetview';
  const loading = document.createElement('div');
  loading.className = 'svloading';
  loading.textContent = 'Loading street view…';
  const mapBtn = document.createElement('button');
  mapBtn.type = 'button';
  mapBtn.className = 'svmap';
  mapBtn.textContent = 'Map';
  // from open ground the way back is behind the viewer: a button leads there
  const roadBtn = document.createElement('button');
  roadBtn.type = 'button';
  roadBtn.className = 'svroad';
  roadBtn.textContent = 'Back to the road';
  roadBtn.hidden = true;
  const labelEl = document.createElement('div');
  labelEl.className = 'svlabel';
  const whereEl = document.createElement('div');
  whereEl.className = 'svwhere';
  const clockEl = document.createElement('div');
  clockEl.className = 'svclock';
  const carEl = document.createElement('div');
  carEl.className = 'svcar';
  carEl.setAttribute('role', 'status');
  carEl.hidden = true;
  root.append(loading, mapBtn, roadBtn, labelEl, whereEl, clockEl, carEl);
  document.body.append(root);

  let teardown: () => void = () => {};
  const close = (): void => {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    teardown();
    window.removeEventListener('keydown', onKey, true);
    root.remove();
    const d = debugRoot();
    if (d) delete d.streetView;
    onClose({ x: cur.pos.x, y: cur.pos.y });
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA')) return;
    // a held arrow key would queue steps behind each rebuild and keep walking after release
    if (e.repeat && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); return; }
    const handler = keyHandler;
    if (handler && handler(e.key)) e.preventDefault();
  };
  let keyHandler: ((key: string) => boolean) | null = null;
  window.addEventListener('keydown', onKey, true);
  mapBtn.addEventListener('click', close);
  labelEl.textContent = '';

  /** Draws the cars again; nothing until there is a street. */
  let redrawCars = (): void => {};
  /** Puts the clocks and boards right, if there are any. */
  let retell = (): void => {};
  const parked = parkedCars({
    stamp: () => desk?.clock()?.stamp ?? null,
    ask: (spaces) => desk!.parked(spaces),
    wanted: () => nearFirst(carsAround(city, cur.pos, SCENE_RADIUS + CARS_BEYOND), cur.pos, CARS_NEAR),
    changed: () => { if (!closed) redrawCars(); },
  });
  const refresh = (): void => {
    if (closed) return;
    clockEl.textContent = desk?.clock()?.text ?? '';
    retell();
    void parked.refresh();
  };

  const run = async (): Promise<void> => {
    await nextPaint(); // the overlay shows before the first scene blocks the page
    if (closed) return;
    // three loads over the network while the first scene is built on this thread
    const threeP = import('three');
    const cars0 = desk?.open() ? desk.ready().then(() => { if (!closed) { refresh(); return parked.refresh(); } }) : null;
    const first = buildScene(city, cur);
    const THREE = await threeP;
    if (cars0) await Promise.race([cars0, new Promise((r) => setTimeout(r, CARS_WAIT))]);
    if (closed) return;

    let renderer: ThreeNs.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true });
    } catch {
      closed = true;
      window.removeEventListener('keydown', onKey, true);
      root.remove();
      showNotice('Street view needs WebGL');
      return;
    }
    const canvas = renderer.domElement;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    root.prepend(canvas);
    loading.remove();

    const scene3 = new THREE.Scene();
    scene3.fog = new THREE.Fog(SKY, 110, 255);
    const light = makeLight(THREE, renderer, scene3);
    const camera = new THREE.PerspectiveCamera(70, 1, 0.3, 420);
    const arrowGeo = (() => {
      // an arrow lying flat, pointing along local +X: tip, two wings and a notch
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([1.6, 0, 0, -1.1, 0, -1.3, -0.3, 0, 0, 1.6, 0, 0, -0.3, 0, 0, -1.1, 0, 1.3], 3));
      return g;
    })();
    // drawn over everything: the road follows the ground across it, and would swallow a wing of a flat arrow
    const arrowMat = new THREE.MeshBasicMaterial({ color: '#ffd23a', side: THREE.DoubleSide, depthTest: false, depthWrite: false, fog: false, toneMapped: false });

    const kit = makeKit(THREE);
    const sky = makeSky(THREE, SKY, SUN);
    scene3.add(sky);
    let group: ThreeNs.Group | null = null;
    const trams = makeTrams(THREE, kit, city);
    scene3.add(trams.all);
    const walkers = makeWalkers(THREE, city);
    scene3.add(walkers.all);
    /** The trams' time (s): it runs on from step to step, and stands still for those who ask for less motion. */
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let held: number | null = still ? performance.now() / 1000 : null;
    const tramTime = (): number => held ?? performance.now() / 1000;
    // the clocks show the time in the case being played, or else the time here; the boards go by the trains
    const clocks = makeClocks(THREE, kit, city);
    scene3.add(clocks.all);
    const tell = (): boolean => {
      const now = new Date();
      return clocks.any() && clocks.tell(desk?.clock()?.minute ?? now.getHours() * 60 + now.getMinutes(), tramTime());
    };
    retell = () => { if (!closed && tell()) schedule(); };
    const telling = window.setInterval(() => retell(), CLOCK_LOOK);
    /** By how much the minute of the day here is ahead of the trams' time, which people go by; a test may set the minute. */
    const ahead = new Date().getHours() * 60 + new Date().getMinutes() + new Date().getSeconds() / 60 - performance.now() / 60000;
    let minuteHeld: number | null = null;
    const nowFor = (t: number): Now => {
      const told = minuteHeld ?? desk?.clock()?.minute;
      return told === undefined ? { t, minute: ahead + t / 60, runs: true } : { t, minute: told, runs: false };
    };
    let drawnAt = 0, tick = 0;
    /** Puts everything that moves where it is now. */
    const placeAll = (): void => {
      const t = tramTime(), eye = { x: camera.position.x, y: camera.position.z, z: camera.position.y };
      trams.place(t, eye);
      walkers.place(nowFor(t), eye, still);
    };
    /** Goes on drawing while a tram or anybody walking is in view, and otherwise looks now and then whether one has come. */
    const runTrams = (): void => {
      clearTimeout(tick);
      tick = 0;
      if (closed || held !== null) return;
      if (trams.inView(camera) || walkers.inView(camera)) { schedule(true); return; }
      tick = window.setTimeout(() => {
        if (closed) return;
        const was = trams.shown().length;
        placeAll();
        if (trams.inView(camera) || walkers.inView(camera) || trams.shown().length !== was) schedule(); else runTrams();
      }, TRAM_LOOK);
    };
    let arrowMeshes: ThreeNs.Mesh[] = [];

    const resize = (): void => {
      const w = Math.max(1, root.clientWidth), h = Math.max(1, root.clientHeight);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      schedule();
    };

    const arrowInfo = (): { x: number; y: number; heading: number; visible: boolean }[] => {
      camera.updateMatrixWorld();
      const w = root.clientWidth, h = root.clientHeight;
      return arrowMeshes.map((m, i) => {
        const p = m.position.clone().project(camera);
        return { x: (p.x * 0.5 + 0.5) * w, y: (-p.y * 0.5 + 0.5) * h, heading: steps[i].heading, visible: p.z < 1 && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1 };
      });
    };
    /** The street's own cars, one to a space, and what is drawn. */
    let own: SceneCar[] = [], cars: SceneCar[] = [];
    let picked: string | null = null;
    /** The card holds the answer to a check, which stays as the viewer walks on. */
    let answered = false;
    /** Over the car that the card is about. */
    const pinGeo = new THREE.ConeGeometry(0.28, 0.6, 4).rotateX(Math.PI);
    const pin = new THREE.Mesh(pinGeo, arrowMat);
    pin.renderOrder = 2;
    pin.visible = false;
    scene3.add(pin);
    const carInfo = (): ReturnType<DebugView['cars']> => {
      camera.updateMatrixWorld();
      return cars.map((c) => {
        const p = new THREE.Vector3(c.at.x, c.z + 0.8, c.at.y).project(camera);
        return { id: c.id, at: c.at, x: (p.x * 0.5 + 0.5) * root.clientWidth, y: (-p.y * 0.5 + 0.5) * root.clientHeight, visible: p.z < 1 && Math.abs(p.x) <= 1 && Math.abs(p.y) <= 1, words: carWords(c), plate: plateOf(city, c.id) };
      });
    };
    /** The card about a car, or none. */
    const showCar = (id: string | null): void => {
      const c = cars.find((x) => x.id === id);
      picked = c ? c.id : null;
      answered = false;
      pin.visible = !!c;
      carEl.hidden = !c;
      carEl.textContent = '';
      schedule();
      if (!c) return;
      pin.position.set(c.at.x, c.z + (c.shape === 'van' ? 2.6 : 2.1), c.at.y);
      const add = <K extends keyof HTMLElementTagNameMap>(tag: K, text: string, cls = ''): HTMLElementTagNameMap[K] => {
        const e = document.createElement(tag);
        e.textContent = text;
        if (cls) e.className = cls;
        carEl.append(e);
        return e;
      };
      const button = (text: string, cls: string, on: (b: HTMLButtonElement) => void): void => {
        const b = add('button', text, cls);
        b.type = 'button';
        b.addEventListener('click', () => { b.blur(); on(b); });
      };
      const words = carWords(c);
      add('h3', words[0].toUpperCase() + words.slice(1));
      button('×', 'svcarclose', () => showCar(null));
      carEl.lastElementChild!.setAttribute('aria-label', 'Close');
      if (Math.hypot(c.at.x - cur.pos.x, c.at.y - cur.pos.y) > PLATE_FROM) { add('p', 'Too far away to read the plate. Step closer.'); return; }
      add('span', plateOf(city, c.id), 'plate');
      if (!desk?.open()) return;
      carEl.append(document.createElement('br'));
      button('Check the plate (20 min)', 'svcheck', (b) => {
        b.disabled = true;
        const answer = desk.check(c.id).catch((): PlateRead => ({ how: 'refused', reason: 'That did not work. Try again.' }));
        void answer.then((a) => {
          if (closed || picked !== c.id || !b.isConnected) return;
          carEl.querySelectorAll('p, .svgo').forEach((e) => e.remove());
          if (a.how === 'refused') {
            b.disabled = false;
            add('p', a.reason);
            const { go } = a;
            if (go !== undefined) button('Plan the journey', 'svgo', () => { close(); desk.go(go); });
            return;
          }
          b.remove();
          answered = true;
          for (const line of [a.keeper, a.means, a.clock]) add('p', line);
        });
      });
    };
    /** The car under a point of the canvas, unless something solid or a step arrow is in front of it. */
    const carUnder = (px: number, py: number): string | null => {
      if (!group) return null;
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((px / root.clientWidth) * 2 - 1, 1 - (py / root.clientHeight) * 2), camera);
      if (ray.intersectObjects(arrowMeshes).length) return null;
      const solid = group.children.filter((o) => (o as ThreeNs.Mesh).isMesh && o.userData.kind !== 'lamp');
      const hit = [...ray.intersectObjects(solid, false), ...ray.intersectObject(trams.all, true).filter((h) => h.object.userData.kind === 'tram' && h.object.parent!.visible)].sort((a, b) => a.distance - b.distance)[0];
      return hit?.object.userData.kind === 'car' && hit.instanceId !== undefined ? (hit.object.userData.ids as string[])[hit.instanceId] : null;
    };
    const publish = (): void => {
      const d = debugRoot();
      if (d) d.streetView = { vp: cur, plotIds, h: heading, pitch, frames, arrows: arrowInfo, setLook, info, trams: () => trams.shown(), walkers: () => walkers.shown(), holdTrams, clocks: () => clocks.shown(), cars: carInfo, parked: () => (parked.busy() ? 'asking' : 'known') };
    };
    const info = (): ReturnType<DebugView['info']> => {
      const geos = new Set<ThreeNs.BufferGeometry>();
      scene3.traverse((o) => { const g = (o as ThreeNs.Mesh).geometry; if (g) geos.add(g); });
      return { textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, kit: kit.counts(), drawn: geos.size };
    };
    /** The street label for the way the camera faces; rebuilt when it turns round, so left and right swap. */
    let labelHeading = heading;
    const writeLabel = (): void => {
      labelHeading = heading;
      const pl = placeLabel(city, { ...cur, heading });
      const sides = [pl.left ? `left ${pl.left}` : '', pl.right ? `right ${pl.right}` : ''].filter((x) => x !== '').join(' · ');
      labelEl.textContent = `${pl.street ?? (pl.path ? 'Footpath' : 'Unnamed road')}${sides ? ` — ${sides}` : ''}`;
    };
    const setLook = (h: number, p: number): void => {
      heading = h;
      if (angleBetween(heading, labelHeading) > Math.PI / 2) writeLabel();
      pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, p));
      schedule();
    };

    const holdTrams = (t: number | null, minute: number | null = null): void => { held = t; minuteHeld = minute; schedule(); };
    /** Whether something other than the trams asks for a new picture. */
    let asked = false;
    const render = (): void => {
      raf = 0;
      if (closed) return;
      // trams alone need no more than about thirty pictures a second
      const now = performance.now();
      if (!asked && now - drawnAt < TRAM_FRAME) { schedule(true); return; }
      asked = false;
      drawnAt = now;
      const cp = Math.cos(pitch);
      camera.position.set(cur.pos.x + Math.cos(heading) * EYE_AHEAD, cur.z, cur.pos.y + Math.sin(heading) * EYE_AHEAD);
      sky.position.copy(camera.position);
      camera.lookAt(camera.position.x + Math.cos(heading) * cp, cur.z + Math.sin(pitch), camera.position.z + Math.sin(heading) * cp);
      // the same size to the eye from anywhere, up to its full size
      pin.scale.setScalar(Math.min(1, camera.position.distanceTo(pin.position) / 14));
      camera.updateMatrixWorld();
      placeAll();
      tell();
      renderer.render(scene3, camera);
      const where = whereabouts(city.size, cur.pos, heading);
      if (whereEl.textContent !== where) whereEl.textContent = where;
      frames++;
      publish();
      runTrams();
    };
    function schedule(trams = false): void {
      if (!trams) asked = true;
      if (!raf && !closed) raf = requestAnimationFrame(render);
    }

    /** Build the scene around `cur` in place of the old one (freed first), with an arrow on the road for each step. */
    const rebuild = (prebuilt?: ReturnType<typeof buildScene>): void => {
      const built = prebuilt ?? buildScene(city, cur), sc = { ...built, cars: parked.dress(built.cars) };
      own = built.cars;
      const next = sceneToObject(THREE, sc, kit, placeLabel(city, cur).street);
      if (group) { scene3.remove(group); disposeObject(group); }
      group = next;
      scene3.add(group);
      trams.street(sc);
      walkers.street(sc);
      clocks.street(sc);
      light.at(cur.pos.x, cur.z, cur.pos.y);
      plotIds = sc.buildings.map((b) => b.plotId);
      cars = sc.cars;
      for (const m of arrowMeshes) scene3.remove(m);
      steps = stepsFrom(city, cur);
      roadBtn.hidden = !cur.open;
      arrowMeshes = steps.map((s) => {
        const m = new THREE.Mesh(arrowGeo, arrowMat);
        m.position.set(cur.pos.x + Math.cos(s.heading) * ARROW_AHEAD, arrowHeight(city, sc.ground, cur, s, ARROW_AHEAD), cur.pos.y + Math.sin(s.heading) * ARROW_AHEAD);
        m.rotation.y = -s.heading; // local +X (the arrow's tip) to (cos h, 0, sin h)
        // on a stair it lies along that: flat, it would be at the eye's own height there, and not seen
        const far = dist(cur.pos, s.to.pos), slope = cur.open || far < 1 ? 0 : (s.to.z - cur.z) / far;
        if (Math.abs(slope) > STEEP && Math.abs(slope) < 1) m.rotation.z = Math.atan(slope);
        m.renderOrder = 2;
        scene3.add(m);
        return m;
      });
      writeLabel();
      if (!answered || !cars.some((c) => c.id === picked)) showCar(picked); // from here its plate may be near enough to read, or it may be out of sight
      publish();
      schedule();
    };

    redrawCars = () => {
      if (!group) return;
      const now = parked.dress(own);
      if (now.length === cars.length && now.every((c, i) => c.id === cars[i].id && c.at === cars[i].at)) return;
      const before = cars.find((c) => c.id === picked);
      cars = now;
      replaceCars(THREE, group, kit, cars);
      light.again();
      const after = cars.find((c) => c.id === picked);
      // a car that has driven off leaves the answer about it, but nothing to press
      if (before && after?.at !== before.at) { if (answered) pin.visible = false; else showCar(null); }
      publish();
      schedule();
    };

    const stepTo = (s: Step): void => {
      cur = s.to;
      heading = s.to.heading;
      rebuild();
      if (desk) refresh();
    };
    roadBtn.addEventListener('click', () => {
      roadBtn.blur(); // so Enter or space afterwards does not press it again
      if (cur.open && steps.length) stepTo(steps[0]);
    });

    keyHandler = (key) => {
      if (key === 'ArrowLeft') { setLook(heading - KEY_TURN, pitch); return true; }
      if (key === 'ArrowRight') { setLook(heading + KEY_TURN, pitch); return true; }
      if (key === 'ArrowUp' || key === 'ArrowDown') {
        const s = keyStep(cur, steps, heading, key);
        if (s) stepTo(s);
        return true;
      }
      return false;
    };

    // drag to look; a click that did not drag takes the step whose arrow is nearest
    let drag: { id: number; x: number; y: number; moved: number } | null = null;
    canvas.addEventListener('pointerdown', (e) => {
      if (drag) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: 0 };
      canvas.setPointerCapture(e.pointerId);
      canvas.classList.add('drag');
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved += Math.abs(dx) + Math.abs(dy);
      drag.x = e.clientX; drag.y = e.clientY;
      setLook(heading + dx * TURN_PER_PX, pitch - dy * TURN_PER_PX);
    });
    const endDrag = (e: PointerEvent): void => {
      if (!drag || e.pointerId !== drag.id) return;
      const wasClick = e.type === 'pointerup' && drag.moved < (e.pointerType === 'touch' ? STILL.touch : STILL.other);
      drag = null;
      canvas.classList.remove('drag');
      if (!wasClick) return;
      const r = canvas.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const car = carUnder(px, py);
      if (car !== null) { showCar(car); return; }
      let best = -1, bd = ARROW_PICK_PX;
      arrowInfo().forEach((a, i) => {
        const d = Math.hypot(a.x - px, a.y - py);
        if (a.visible && d < bd) { bd = d; best = i; }
      });
      if (best >= 0) stepTo(steps[best]);
      else showCar(null);
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    // a phone takes the GPU away when the page is left for another app; three sets itself up again when it is back, but
    // nothing draws until asked. (The canvas goes with the view, so there is nothing to take off.)
    canvas.addEventListener('webglcontextrestored', () => schedule());
    window.addEventListener('resize', resize);

    teardown = (): void => {
      window.removeEventListener('resize', resize);
      if (group) { scene3.remove(group); disposeObject(group); group = null; }
      clearTimeout(tick);
      clearInterval(telling);
      scene3.remove(clocks.all);
      clocks.dispose();
      scene3.remove(walkers.all);
      walkers.dispose();
      scene3.remove(trams.all);
      trams.dispose();
      kit.dispose();
      light.dispose();
      sky.geometry.dispose();
      sky.material.dispose();
      arrowGeo.dispose();
      pinGeo.dispose();
      arrowMat.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
    };

    resize();
    rebuild(first);
  };
  run().catch((err) => {
    console.error('street view failed:', err);
    if (!closed) { closed = true; teardown(); window.removeEventListener('keydown', onKey, true); root.remove(); showNotice('Street view failed'); }
  });
  return { close, refresh };
}
