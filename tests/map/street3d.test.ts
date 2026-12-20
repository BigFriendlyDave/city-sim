import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import { buildScene } from '../../src/street/scene';
import type { Scene, SceneBuilding } from '../../src/street/types';
import { viewpointAt } from '../../src/street/walk';

let scene: Scene;
let busy: Scene;

const box = (o: THREE.Object3D): THREE.Box3 => new THREE.Box3().setFromObject(o);
const buildingsOf = (g: THREE.Group): THREE.Mesh[] => g.children.filter((c) => c.userData.kind === 'building') as THREE.Mesh[];

beforeAll(() => {
  const city = generateCity(1, { size: 15000 });
  const plot = city.plots[Math.floor(city.plots.length / 2)];
  const c = { x: plot.footprint[0].x, y: plot.footprint[0].y };
  const vp = viewpointAt(city, c);
  if (!vp) throw new Error('no viewpoint');
  scene = buildScene(city, vp);
  // a busy city-centre scene: the viewpoint with the most buildings among plots near the middle of the sorted list
  let best: Scene = scene;
  for (let k = 0; k < 15; k++) {
    const p = city.plots[Math.floor((city.plots.length * (k + 1)) / 17)];
    const v = viewpointAt(city, p.footprint[0]);
    if (!v) continue;
    const s = buildScene(city, v);
    if (s.buildings.length > best.buildings.length) best = s;
  }
  busy = best;
}, 300_000);

describe('sceneToObject', () => {
  it('draws one mesh per building, matching the footprints and heights', () => {
    const g = sceneToObject(THREE, scene);
    const ms = buildingsOf(g);
    expect(ms.length).toBe(scene.buildings.length);
    expect(ms.length).toBeGreaterThan(0);
    const by = new Map(ms.map((m) => [m.userData.plotId as string, m]));
    for (const bd of scene.buildings) {
      const bb = box(by.get(bd.plotId)!);
      const xs = bd.footprint.map((p) => p.x);
      const ys = bd.footprint.map((p) => p.y);
      expect(bb.min.x).toBeCloseTo(Math.min(...xs), 2);
      expect(bb.max.x).toBeCloseTo(Math.max(...xs), 2);
      expect(bb.min.z).toBeCloseTo(Math.min(...ys), 2);
      expect(bb.max.z).toBeCloseTo(Math.max(...ys), 2);
      expect(bb.min.y).toBeCloseTo(bd.base, 2);
      const eaves = bd.base + bd.plinth + bd.height;
      if (bd.roof === 'flat') expect(bb.max.y).toBeCloseTo(eaves, 2);
      else expect(bb.max.y).toBeGreaterThan(eaves + 0.5);
      expect(by.get(bd.plotId)!.userData.storeys).toBe(bd.storeys);
      expect(by.get(bd.plotId)!.userData.windows).toEqual(bd.windows);
    }
  });

  it('draws pitched and hipped roofs above the walls and flat roofs as a cap', () => {
    const kinds = new Set<string>();
    const g = sceneToObject(THREE, busy);
    for (const bd of busy.buildings) kinds.add(bd.roof);
    expect(kinds.has('flat') || kinds.has('pitched') || kinds.has('hipped')).toBe(true);
    const flat: SceneBuilding = { ...busy.buildings[0], roof: 'flat', plinth: 0 };
    const pitched: SceneBuilding = { ...flat, roof: 'pitched' };
    const hipped: SceneBuilding = { ...flat, roof: 'hipped' };
    const top = (bd: SceneBuilding): number => box(buildingsOf(sceneToObject(THREE, { ...busy, buildings: [bd] }))[0]).max.y;
    const eaves = flat.base + flat.height;
    expect(top(flat)).toBeCloseTo(eaves, 3);
    expect(top(pitched)).toBeGreaterThan(eaves + 0.5);
    expect(top(hipped)).toBeGreaterThan(eaves + 0.5);
    expect(g.children.length).toBeGreaterThan(0);
  });

  it('keeps the map orientation: east is +X, south is +Z, height is Y', () => {
    const g = sceneToObject(THREE, scene);
    const c = scene.centre;
    const by = new Map(buildingsOf(g).map((m) => [m.userData.plotId as string, m]));
    let checked = 0;
    for (const bd of scene.buildings) {
      const mx = bd.footprint.reduce((s, p) => s + p.x, 0) / bd.footprint.length;
      const my = bd.footprint.reduce((s, p) => s + p.y, 0) / bd.footprint.length;
      const centre = box(by.get(bd.plotId)!).getCenter(new THREE.Vector3());
      expect(Math.sign(centre.x - c.x)).toBe(Math.sign(mx - c.x));
      expect(Math.sign(centre.z - c.y)).toBe(Math.sign(my - c.y)); // y south on the map = +Z
      expect(centre.y).toBeGreaterThan(bd.base);
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    // a building put 50 m east of the viewpoint, and one 50 m north
    const mk = (dx: number, dy: number): SceneBuilding => ({ ...scene.buildings[0], plotId: 'x', base: 0, plinth: 0, roof: 'flat', doors: [], sign: null, footprint: [{ x: c.x + dx, y: c.y + dy }, { x: c.x + dx + 5, y: c.y + dy }, { x: c.x + dx + 5, y: c.y + dy + 5 }, { x: c.x + dx, y: c.y + dy + 5 }] });
    const east = box(buildingsOf(sceneToObject(THREE, { ...scene, buildings: [mk(50, 0)] }))[0]);
    const north = box(buildingsOf(sceneToObject(THREE, { ...scene, buildings: [mk(0, -50)] }))[0]);
    expect(east.min.x).toBeGreaterThan(c.x);
    expect(north.max.z).toBeLessThan(c.y);
  });

  it('keeps every road and line mesh inside the scene square', () => {
    const g = sceneToObject(THREE, busy);
    const { centre: c, radius: r } = busy;
    let n = 0;
    for (const m of g.children) {
      if (m.userData.kind !== 'road' && m.userData.kind !== 'line') continue;
      const b = box(m);
      expect(b.min.x).toBeGreaterThanOrEqual(c.x - r - 1e-3);
      expect(b.max.x).toBeLessThanOrEqual(c.x + r + 1e-3);
      expect(b.min.z).toBeGreaterThanOrEqual(c.y - r - 1e-3);
      expect(b.max.z).toBeLessThanOrEqual(c.y + r + 1e-3);
      n++;
    }
    expect(n).toBeGreaterThan(0);
  });

  it('draws ground and water at the scene heights', () => {
    const g = sceneToObject(THREE, busy);
    const ground = g.children.find((c) => c.userData.kind === 'ground')!;
    const gb = box(ground);
    expect(gb.min.y).toBeCloseTo(Math.min(...busy.ground.z), 3);
    expect(gb.max.y).toBeCloseTo(Math.max(...busy.ground.z), 3);
    for (const m of g.children.filter((c) => c.userData.kind === 'water')) {
      const b = box(m);
      expect(b.min.y).toBeCloseTo(m.userData.level, 4);
      expect(b.max.y).toBeCloseTo(m.userData.level, 4);
    }
  });

  it('keeps marker text and building sign text in userData', () => {
    const sc: Scene = {
      ...scene,
      markers: [
        { kind: 'station', at: { x: scene.centre.x + 10, y: scene.centre.y }, z: 5, text: 'Test Cross' },
        { kind: 'bus_stop', at: { x: scene.centre.x, y: scene.centre.y + 10 }, z: 6, text: 'Mill Road' },
      ],
      buildings: [{ ...scene.buildings[0], sign: 'Corner Bakery' }],
    };
    const g = sceneToObject(THREE, sc);
    const texts = new Set<string>();
    g.traverse((o) => { if (o.userData.text) texts.add(o.userData.text as string); });
    expect(texts).toEqual(new Set(['Test Cross', 'Mill Road', 'Corner Bakery']));
    const st = g.children.find((c) => c.userData.text === 'Test Cross')!;
    expect(st.position.x).toBeCloseTo(scene.centre.x + 10, 3);
    expect(st.position.z).toBeCloseTo(scene.centre.y, 3);
  });

  it('shares materials across a busy scene (logged)', () => {
    const g = sceneToObject(THREE, busy);
    let meshes = 0;
    const mats = new Set<THREE.Material>();
    g.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      meshes++;
      const m = (o as THREE.Mesh).material;
      for (const x of Array.isArray(m) ? m : [m]) mats.add(x);
    });
    // eslint-disable-next-line no-console
    console.log(`street3d busy scene: ${busy.buildings.length} buildings, ${meshes} meshes, ${mats.size} distinct materials`);
    expect(mats.size).toBeLessThan(meshes);
    expect(mats.size).toBeLessThan(meshes / 2);
  });
  it('disposeObject frees every geometry and material once, so stepping does not fill the GPU', () => {
    const g = sceneToObject(THREE, busy);
    const geos = new Set<THREE.BufferGeometry>(), mats = new Set<THREE.Material>();
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.geometry) geos.add(m.geometry);
      if (m.material) for (const mt of Array.isArray(m.material) ? m.material : [m.material]) mats.add(mt);
    });
    let gd = 0, md = 0;
    for (const x of geos) x.addEventListener('dispose', () => { gd++; });
    for (const x of mats) x.addEventListener('dispose', () => { md++; });
    disposeObject(g);
    expect(geos.size).toBeGreaterThan(10);
    expect(gd).toBe(geos.size);
    expect(md).toBe(mats.size);
  });

  it('a sign\'s text lives on the sign, not on the building', () => {
    const g = sceneToObject(THREE, busy);
    for (const b of buildingsOf(g)) expect(b.userData.text).toBeUndefined();
  });
  it('caps the roof rise at 4 m, so a big shed never gets a roof taller than its walls', () => {
    const c = busy.centre;
    const shed: SceneBuilding = { ...busy.buildings[0], plotId: 'shed', base: 0, plinth: 0, height: 7, roof: 'pitched', doors: [], sign: null,
      footprint: [{ x: c.x, y: c.y }, { x: c.x + 80, y: c.y }, { x: c.x + 80, y: c.y + 60 }, { x: c.x, y: c.y + 60 }] };
    const g = sceneToObject(THREE, { ...busy, buildings: [shed] });
    const top = box(buildingsOf(g)[0]).max.y;
    expect(top).toBeGreaterThan(7 + 0.5);
    expect(top).toBeLessThanOrEqual(7 + 4 + 1e-6);
  });
});
