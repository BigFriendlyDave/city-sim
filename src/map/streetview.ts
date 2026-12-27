// The street view on the page: a three.js camera at eye level inside the scene built from the city data. It decides no
// look detail (street3d.ts and the Scene hold those); it owns the camera, the step arrows, the label and the overlay.
// three is loaded with a dynamic import, so the map's first load does not carry it.
import type * as ThreeNs from 'three';
import type { City } from '../model/types';
import type { Vec2 } from '../core/geom';
import type { Step, Viewpoint } from '../street/types';
import { angleBetween, keyStep, placeLabel, stepsFrom, whereabouts } from '../street/walk';
import { arrowHeight, buildScene } from '../street/scene';
import { disposeObject, sceneToObject } from './street3d';
import { makeKit, makeSky } from './textures';
import { showNotice } from './notice';

const SKY = '#a9c4d8';
/** How far along the view the eye stands (m), so that a road's corner right under the viewer is behind the camera and
 * not in its plane, where a software renderer draws the triangles wrongly. */
const EYE_AHEAD = 0.05;
const MAX_PITCH = Math.PI / 3;
const TURN_PER_PX = 0.005;
const KEY_TURN = Math.PI / 36;
/** The arrow sits this far ahead on the road (a step is 10 m). */
const ARROW_AHEAD = 6;
/** A click this close (CSS px) to an arrow's centre takes that step. */
const ARROW_PICK_PX = 60;

export interface StreetViewHandle { close(): void }

interface DebugView {
  vp: Viewpoint;
  plotIds: string[];
  h: number;
  pitch: number;
  frames: number;
  arrows(): { x: number; y: number; heading: number; visible: boolean }[];
  setLook(h: number, pitch: number): void;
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

const nextPaint = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

/**
 * Drop to eye level at `vp`: drag or the left and right keys turn the view, a click on a road arrow (or the up key)
 * steps about 10 m, and the Map button (or Escape) closes it, calling `onClose` with the last viewpoint's position.
 */
export function openStreetView(city: City, vp: Viewpoint, onClose: (at: Vec2) => void): StreetViewHandle {
  if (!webglAvailable()) {
    showNotice('Street view needs WebGL');
    return { close() {} };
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
  root.append(loading, mapBtn, roadBtn, labelEl, whereEl);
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

  const run = async (): Promise<void> => {
    await nextPaint(); // the overlay shows before the first scene blocks the page
    if (closed) return;
    // three loads over the network while the first scene is built on this thread
    const threeP = import('three');
    const first = buildScene(city, cur);
    const THREE = await threeP;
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
    scene3.background = new THREE.Color(SKY);
    scene3.fog = new THREE.Fog(SKY, 110, 255);
    scene3.add(new THREE.AmbientLight('#ffffff', 1.5));
    const sun = new THREE.DirectionalLight('#fff4e0', 1.9);
    sun.position.set(80, 140, 50);
    scene3.add(sun);
    const camera = new THREE.PerspectiveCamera(70, 1, 0.3, 420);
    const arrowGeo = (() => {
      // an arrow lying flat, pointing along local +X: tip, two wings and a notch
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([1.6, 0, 0, -1.1, 0, -1.3, -0.3, 0, 0, 1.6, 0, 0, -0.3, 0, 0, -1.1, 0, 1.3], 3));
      return g;
    })();
    // drawn over everything: the road follows the ground across it, and would swallow a wing of a flat arrow
    const arrowMat = new THREE.MeshBasicMaterial({ color: '#ffd23a', side: THREE.DoubleSide, depthTest: false, depthWrite: false, fog: false });

    const kit = makeKit(THREE);
    const sky = makeSky(THREE, SKY);
    scene3.add(sky);
    let group: ThreeNs.Group | null = null;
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
    const publish = (): void => {
      const d = debugRoot();
      if (d) d.streetView = { vp: cur, plotIds, h: heading, pitch, frames, arrows: arrowInfo, setLook, info };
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

    const render = (): void => {
      raf = 0;
      if (closed) return;
      const cp = Math.cos(pitch);
      camera.position.set(cur.pos.x + Math.cos(heading) * EYE_AHEAD, cur.z, cur.pos.y + Math.sin(heading) * EYE_AHEAD);
      sky.position.copy(camera.position);
      camera.lookAt(camera.position.x + Math.cos(heading) * cp, cur.z + Math.sin(pitch), camera.position.z + Math.sin(heading) * cp);
      renderer.render(scene3, camera);
      const where = whereabouts(city.size, cur.pos, heading);
      if (whereEl.textContent !== where) whereEl.textContent = where;
      frames++;
      publish();
    };
    function schedule(): void {
      if (!raf && !closed) raf = requestAnimationFrame(render);
    }

    /** Build the scene around `cur` in place of the old one (freed first), with an arrow on the road for each step. */
    const rebuild = (prebuilt?: ReturnType<typeof buildScene>): void => {
      const sc = prebuilt ?? buildScene(city, cur);
      const next = sceneToObject(THREE, sc, kit, placeLabel(city, cur).street);
      if (group) { scene3.remove(group); disposeObject(group); }
      group = next;
      scene3.add(group);
      plotIds = sc.buildings.map((b) => b.plotId);
      for (const m of arrowMeshes) scene3.remove(m);
      steps = stepsFrom(city, cur);
      roadBtn.hidden = !cur.open;
      arrowMeshes = steps.map((s) => {
        const m = new THREE.Mesh(arrowGeo, arrowMat);
        m.position.set(cur.pos.x + Math.cos(s.heading) * ARROW_AHEAD, arrowHeight(city, sc.ground, cur, s, ARROW_AHEAD), cur.pos.y + Math.sin(s.heading) * ARROW_AHEAD);
        m.rotation.y = -s.heading; // local +X (the arrow's tip) to (cos h, 0, sin h)
        m.renderOrder = 2;
        scene3.add(m);
        return m;
      });
      writeLabel();
      publish();
      schedule();
    };

    const stepTo = (s: Step): void => {
      cur = s.to;
      heading = s.to.heading;
      rebuild();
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
      const wasClick = e.type === 'pointerup' && drag.moved < 4;
      drag = null;
      canvas.classList.remove('drag');
      if (!wasClick) return;
      const r = canvas.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      let best = -1, bd = ARROW_PICK_PX;
      arrowInfo().forEach((a, i) => {
        const d = Math.hypot(a.x - px, a.y - py);
        if (a.visible && d < bd) { bd = d; best = i; }
      });
      if (best >= 0) stepTo(steps[best]);
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    // a phone takes the GPU away when the page is left for another app; three sets itself up again when it is back, but
    // nothing draws until asked. (The canvas goes with the view, so there is nothing to take off.)
    canvas.addEventListener('webglcontextrestored', schedule);
    window.addEventListener('resize', resize);

    teardown = (): void => {
      window.removeEventListener('resize', resize);
      if (group) { scene3.remove(group); disposeObject(group); group = null; }
      kit.dispose();
      sky.geometry.dispose();
      sky.material.dispose();
      arrowGeo.dispose();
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
  return { close };
}
