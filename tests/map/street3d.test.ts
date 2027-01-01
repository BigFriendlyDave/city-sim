import * as THREE from 'three';
import { islandOf } from '../../src/street/islands';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { relay } from '../../src/street/termini';
import { sunkBy } from '../../src/street/cuttings';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { City } from '../../src/model/types';
import { footbridgeOf } from '../../src/street/footbridges';
import { buildScene, worldOf } from '../../src/street/scene';
import type { Scene, SceneBuilding } from '../../src/street/types';
import { viewpointAt } from '../../src/street/walk';

let scene: Scene;
let busy: Scene;
let city: City;

const box = (o: THREE.Object3D): THREE.Box3 => new THREE.Box3().setFromObject(o);
const buildingsOf = (g: THREE.Group): THREE.Mesh[] => g.children.filter((c) => c.userData.kind === 'building') as THREE.Mesh[];

beforeAll(() => {
  city = generateCity(1, { size: 15000 });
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

/** A plain shop front across a building's front wall. */
function front(bd: SceneBuilding): NonNullable<SceneBuilding['shop']> {
  const [a, b] = bd.footprint, len = Math.hypot(b.x - a.x, b.y - a.y);
  return { trade: 'baker', paint: '#234a38', ink: '#f5ecd2', serif: false, from: 0.08, to: len - 0.08, door: len / 2, flat: null, turn: 0, awning: null, hangs: null };
}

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
      expect(bb.min.y).toBeCloseTo(bd.base - 0.5, 2);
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
    const mk = (dx: number, dy: number): SceneBuilding => ({ ...scene.buildings[0], plotId: 'x', base: 0, plinth: 0, roof: 'flat', doors: [], steps: [], loading: false, sign: null, shop: null, centre: null, office: null, footprint: [{ x: c.x + dx, y: c.y + dy }, { x: c.x + dx + 5, y: c.y + dy }, { x: c.x + dx + 5, y: c.y + dy + 5 }, { x: c.x + dx, y: c.y + dy + 5 }] });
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

  it('draws the ground facing up and whole, finer cells and the rest together', () => {
    // five cells each way on a tilt, with a bump in some that are finer
    const n = 6, step = 10, N = 9, z = new Float32Array(n * n), at = (x: number, y: number): number => x * 0.1 + y * 0.05;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) z[j * n + i] = at(i * step, j * step);
    const fine = [[2, 2], [3, 2], [2, 3], [0, 4]].map(([i, j]) => ({ i, j, z: Float32Array.from({ length: N * N }, (_, k) => {
      const u = k % N, v = Math.floor(k / N);
      return at((i + u / 8) * step, (j + v / 8) * step) + (u > 0 && u < 8 && v > 0 && v < 8 ? 0.5 : 0);
    }) }));
    const g = sceneToObject(THREE, { ...busy, ground: { x0: 0, y0: 0, step, n, z, fine } }).children.find((c) => c.userData.kind === 'ground') as THREE.Mesh;
    const ix = g.geometry.index!.array, pos = g.geometry.getAttribute('position'), edges = new Map<string, number>();
    let area = 0;
    for (let t = 0; t < ix.length; t += 3) {
      const [a, b, c] = [ix[t], ix[t + 1], ix[t + 2]], up = (pos.getZ(b) - pos.getZ(a)) * (pos.getX(c) - pos.getX(a)) - (pos.getX(b) - pos.getX(a)) * (pos.getZ(c) - pos.getZ(a));
      expect(up).toBeGreaterThan(0);
      area += up / 2;
      for (const [p, q] of [[a, b], [b, c], [c, a]]) edges.set(`${Math.min(p, q)}|${Math.max(p, q)}`, (edges.get(`${Math.min(p, q)}|${Math.max(p, q)}`) ?? 0) + 1);
    }
    expect(area).toBeCloseTo(2500, 2);
    // every edge that belongs to one triangle alone is on the outside
    for (const [k, count] of edges) if (count !== 2) {
      const [p, q] = k.split('|').map(Number), on = (f: (i: number) => number, v: number): boolean => f(p) === v && f(q) === v;
      expect(count).toBe(1);
      expect([(i: number): number => pos.getX(i), (i: number): number => pos.getZ(i)].some((f) => on(f, 0) || on(f, 50))).toBe(true);
    }
  });

  it('keeps marker text and building sign text in userData', () => {
    const sc: Scene = {
      ...scene,
      markers: [
        { kind: 'station', at: { x: scene.centre.x + 10, y: scene.centre.y }, z: 5, text: 'Test Cross' },
        { kind: 'bus_stop', at: { x: scene.centre.x, y: scene.centre.y + 10 }, z: 6, text: 'Mill Road' },
      ],
      buildings: [{ ...scene.buildings[0], sign: 'Corner Bakery', shop: front(scene.buildings[0]) }],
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
    const shed: SceneBuilding = { ...busy.buildings[0], plotId: 'shed', base: 0, plinth: 0, height: 7, roof: 'pitched', doors: [], steps: [], loading: false, sign: null, shop: null, centre: null, office: null,
      footprint: [{ x: c.x, y: c.y }, { x: c.x + 80, y: c.y }, { x: c.x + 80, y: c.y + 60 }, { x: c.x, y: c.y + 60 }] };
    const g = sceneToObject(THREE, { ...busy, buildings: [shed] });
    const top = box(buildingsOf(g)[0]).max.y;
    expect(top).toBeGreaterThan(7 + 0.5);
    expect(top).toBeLessThanOrEqual(7 + 4 + 1e-6);
  });

  it('draws the fronts of all the shops in one mesh of paint and one for each kind of glass, on their walls and above the ground', () => {
    const F = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: -10 }, { x: 0, y: -10 }];
    const base: SceneBuilding = { ...busy.buildings[0], plotId: 's0', footprint: F, base: 4, plinth: 0.6, height: 10.2, storeys: 3, roof: 'flat', steps: [], loading: false, entrance: null,
      doors: [{ at: { x: 4, y: 0 }, label: '7', z: 4.6 }], sign: 'The Old Bakers', windows: { perStorey: 2, spacing: 4 }, shop: null };
    const shop = { ...front(base), to: 6.5, flat: { at: { x: 7.2, y: 0 }, z: 4.2 } };
    const shift = (dx: number): SceneBuilding => ({ ...base, plotId: `s${dx}`, footprint: F.map((p) => ({ x: p.x + dx, y: p.y })), shop: { ...shop, flat: { at: { x: 7.2 + dx, y: 0 }, z: 4.2 } } });
    const g = sceneToObject(THREE, { ...busy, buildings: [shift(0), shift(20)] });
    const fronts = g.children.filter((o) => o.userData.kind === 'shopfront') as THREE.Mesh[];
    expect(fronts.map((m) => m.userData.part).sort()).toEqual(['glass', 'glass', 'paint']);
    for (const m of fronts) {
      expect(m.castShadow).toBe(false);
      const b = box(m);
      expect(b.min.x).toBeGreaterThanOrEqual(0);
      expect(b.max.x).toBeLessThan(26.6);
      // on the outside of the wall, and shallow; from the ground to under the next floor's windows
      expect(b.min.z).toBeGreaterThanOrEqual(-1e-6);
      expect(b.max.z).toBeLessThan(0.3);
      expect(b.min.y).toBeGreaterThanOrEqual(4 - 1e-6);
      expect(b.max.y).toBeLessThan(4.6 + 3.4 * 1.31 - 0.1);
    }
    // the name is on the board, over the glass, and as wide as the front allows
    const name = box(g.children.find((o) => o.userData.text === 'The Old Bakers')!), glass = box(fronts.find((m) => m.userData.display === 'bread')!);
    expect(name.min.y).toBeGreaterThan(glass.max.y);
    expect(name.min.x).toBeGreaterThan(shop.from);
    expect(name.max.x).toBeLessThan(shop.to);
    // no more to draw for a second shop than its building and its name
    const one = sceneToObject(THREE, { ...busy, buildings: [shift(0)] });
    expect(g.children.length - one.children.length).toBe(2);
    disposeObject(g);
    disposeObject(one);
  });

  it('adds one mesh for all the awnings, which cast shadows, and one of glass for each sort of display', () => {
    const F = [{ x: 0, y: 0 }, { x: 8, y: 0 }, { x: 8, y: -10 }, { x: 0, y: -10 }];
    const shopAt = (dx: number, more: Partial<NonNullable<SceneBuilding['shop']>>): SceneBuilding => {
      const bd: SceneBuilding = { ...busy.buildings[0], plotId: `s${dx}`, footprint: F.map((p) => ({ x: p.x + dx, y: p.y })), base: 0, plinth: 0.1, height: 3.9, storeys: 1, roof: 'flat', steps: [], loading: false,
        entrance: null, doors: [{ at: { x: 4 + dx, y: 0 }, label: '7', z: 0.1 }], sign: 'A Shop', windows: { perStorey: 2, spacing: 4 }, shop: null };
      return { ...bd, shop: { ...front(bd), ...more } };
    };
    const g = sceneToObject(THREE, { ...busy, buildings: [shopAt(0, { awning: '#efe9da' }), shopAt(10, { trade: 'greengrocer', awning: '#efe9da', turn: 2 }), shopAt(20, { trade: 'chemist', hangs: 'cross' }), shopAt(30, { trade: 'hairdresser', hangs: 'pole' })] });
    const parts = (part: string): THREE.Mesh[] => g.children.filter((o) => o.userData.kind === 'shopfront' && o.userData.part === part) as THREE.Mesh[];
    expect(parts('glass').map((m) => m.userData.display as string).sort()).toEqual(['bread', 'chemist', 'fruit', 'plain', 'salon']);
    expect(parts('awning').length).toBe(1);
    const awning = parts('awning')[0], b = box(awning);
    expect(awning.castShadow).toBe(true);
    // out over the pavement no further than a metre, and above people's heads
    expect(b.max.z).toBeLessThan(1);
    expect(b.max.z).toBeGreaterThan(0.8);
    expect(b.min.y).toBeGreaterThan(0.1 + 1.95);
    // the cross reaches out to be seen along the street, the pole stays by the wall
    expect(parts('paint').length).toBe(1);
    const reach = (x0: number, x1: number): number => { const p = parts('paint')[0].geometry.getAttribute('position'); let r = 0; for (let i = 0; i < p.count; i++) if (p.getX(i) >= x0 && p.getX(i) <= x1) r = Math.max(r, p.getZ(i)); return r; };
    expect(reach(20, 28)).toBeCloseTo(0.92, 6);
    expect(reach(30, 38)).toBeLessThan(0.35);
    // each picture is used within its edges
    for (const m of parts('glass')) { const uv = m.geometry.getAttribute('uv'); for (let i = 0; i < uv.count; i++) for (const v of [uv.getX(i), uv.getY(i)]) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1); } }
    disposeObject(g);
  });

  it('shop signs read left to right from outside, whichever way the front edge runs round the footprint (seed 4 at 4000)', () => {
    const city = generateCity(4, { size: 4000 });
    const shops = city.plots.filter((p) => p.type === 'shop' || p.type === 'shop_with_flats');
    let ccw = 0, cw = 0, signs = 0;
    for (let k = 0; k < shops.length && signs < 60; k += Math.max(1, Math.floor(shops.length / 120))) {
      const vp = viewpointAt(city, shops[k].footprint[0]);
      if (!vp) continue;
      const sc = buildScene(city, vp);
      const g = sceneToObject(THREE, sc);
      for (const bd of sc.buildings) {
        if (!bd.sign) continue;
        const sign = g.children.find((o) => o.userData.kind === 'marker' && o.userData.plotId === bd.plotId) as THREE.Mesh | undefined;
        expect(sign).toBeDefined();
        const pos = sign!.geometry.getAttribute('position'), uv = sign!.geometry.getAttribute('uv');
        let p0: THREE.Vector3 | null = null, p1: THREE.Vector3 | null = null;
        for (let i = 0; i < uv.count; i++) {
          const v = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i));
          if (uv.getX(i) === 0 && uv.getY(i) === 0) p0 = v;
          if (uv.getX(i) === 1 && uv.getY(i) === 0) p1 = v;
        }
        const alongU = p1!.clone().sub(p0!);
        // the outside of the front wall, from the footprint: perpendicular to edge 0-1, away from the centroid
        const F = bd.footprint;
        const cx = F.reduce((a, q) => a + q.x, 0) / F.length, cy = F.reduce((a, q) => a + q.y, 0) / F.length;
        const ex = F[1].x - F[0].x, ey = F[1].y - F[0].y;
        let nx = ey, ny = -ex;
        if (nx * ((F[0].x + F[1].x) / 2 - cx) + ny * ((F[0].y + F[1].y) / 2 - cy) < 0) { nx = -nx; ny = -ny; }
        if (ex * (cy - F[0].y) - ey * (cx - F[0].x) > 0) ccw++; else cw++;
        const outward = new THREE.Vector3(nx, 0, ny).normalize();
        // a viewer outside, facing the wall, has this on the right
        const right = outward.clone().negate().cross(new THREE.Vector3(0, 1, 0));
        expect(alongU.normalize().dot(right)).toBeGreaterThan(0.9);
        // and the sign stands on the outside of the wall
        const centre = p0!.clone().add(p1!).multiplyScalar(0.5);
        const wallMid = new THREE.Vector3((F[0].x + F[1].x) / 2, centre.y, (F[0].y + F[1].y) / 2);
        expect(centre.sub(wallMid).dot(outward)).toBeGreaterThan(0);
        signs++;
      }
      disposeObject(g);
    }
    console.log(`signs checked: ${signs} (front edge runs ccw ${ccw}, cw ${cw})`);
    expect(signs).toBeGreaterThanOrEqual(10);
    expect(ccw).toBeGreaterThan(0);
    expect(cw).toBeGreaterThan(0);
  }, 120_000);
});

describe('station entrances', () => {
  const host = (over: Partial<SceneBuilding>): SceneBuilding => ({
    plotId: 'h', footprint: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 10 }, { x: 0, y: 10 }], base: 0, plinth: 0, height: 4, storeys: 1,
    roof: 'flat', wall: '#8b4b3a', roofColour: '#6b6e72', surface: 'render', roofSurface: 'flat', doorColour: '#2f4a6d', windows: { perStorey: 3, spacing: 4 }, doors: [{ at: { x: 6, y: 0 }, label: '', z: 0 }], loading: false, steps: [],
    sign: 'Finfield subway station', shop: null, centre: null, office: null, entrance: { at: { x: 6, y: 0 }, label: 'SUBWAY' }, ...over,
  });
  const built = (bd: SceneBuilding) => sceneToObject(THREE, { ...scene, centre: { x: 0, y: 0 }, buildings: [bd], markers: [], roads: [], lines: [], water: [] });
  const signOf = (g: THREE.Group) => g.children.find((o) => o.userData.kind === 'marker' && o.userData.plotId === 'h') as THREE.Mesh;

  it('draws the sign over the door bay, above the door, on the outside of the wall and within the front', () => {
    for (const [at, doors, height] of [
      [{ x: 6, y: 0 }, [{ at: { x: 6, y: 0 }, label: '', z: 0 }], 4],
      [{ x: 2, y: 0 }, [{ at: { x: 6, y: 0 }, label: '12', z: 0 }], 9.6],
    ] as const) {
      const g = built(host({ height, doors: [...doors], entrance: { at, label: 'SUBWAY' } }));
      const sign = signOf(g);
      expect(sign.userData).toMatchObject({ text: 'Finfield subway station', label: 'SUBWAY' });
      const b = box(sign);
      expect((b.min.x + b.max.x) / 2).toBeCloseTo(at.x, 3);
      expect(b.min.x).toBeGreaterThanOrEqual(0);
      expect(b.max.x).toBeLessThanOrEqual(12);
      expect(b.min.y).toBeGreaterThanOrEqual(2.1);
      expect(b.max.y).toBeLessThanOrEqual(4);
      expect(b.max.z).toBeLessThan(0); // the front faces -z
    }
  });

  it('on a slope the doorway reaches the ground at the door, and the sign sits over it', () => {
    // the walls stand on a 2.4 m plinth; the ground at the door is 0.4 m up it
    const g = built(host({ base: 0, plinth: 2.4, height: 9.6, entrance: { at: { x: 6, y: 0 }, label: 'SUBWAY', z: 0.4 } }));
    const b = box(signOf(g));
    expect(b.min.y).toBeCloseTo(0.4 + 2.3, 3);
    const mesh = buildingsOf(g)[0];
    const pos = mesh.geometry.getAttribute('position'), idx = mesh.geometry.getIndex()!;
    for (const group of mesh.geometry.groups.filter((x) => x.materialIndex === 2 || x.materialIndex === 3)) {
      const ys = [...Array(group.count).keys()].map((i) => pos.getY(idx.getX(group.start + i)));
      expect(Math.min(...ys)).toBeCloseTo(0, 3); // never floating
      expect(Math.max(...ys)).toBeLessThanOrEqual(0.4 + 2.3 + 1e-6);
    }
  });

  it('keeps the sign clear of a neighbouring close door', () => {
    const g = built(host({ height: 9.6, doors: [{ at: { x: 4.6, y: 0 }, label: '12', z: 0 }], entrance: { at: { x: 2, y: 0 }, label: 'SUBWAY' } }));
    expect(box(signOf(g)).max.x).toBeLessThanOrEqual(4.6 - 0.5);
  });

  it('text reads left to right from outside', () => {
    const sign = signOf(built(host({})));
    const pos = sign.geometry.getAttribute('position'), uv = sign.geometry.getAttribute('uv');
    const xs = [0, 1].map((u) => [...Array(uv.count).keys()].filter((i) => uv.getX(i) === u).map((i) => pos.getX(i))[0]);
    // seen from -z looking +z, +x is on the viewer's left
    expect(xs[0]).toBeGreaterThan(xs[1]);
  });

  it('draws a surface station marker overhead, leaving the ground at its node open', () => {
    // the node is on the track, and the way through a station to its far side passes over it
    const at = { x: scene.centre.x, y: scene.centre.y }, ground = 5;
    const g = sceneToObject(THREE, { ...scene, buildings: [], roads: [], lines: [], water: [], markers: [{ kind: 'station', at, z: ground, text: 'Finfield Station' }] });
    g.updateMatrixWorld(true);
    const parts: THREE.Box3[] = [];
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.userData.kind !== 'ground') parts.push(new THREE.Box3().setFromBufferAttribute(m.geometry.getAttribute('position') as THREE.BufferAttribute).applyMatrix4(m.matrixWorld));
    });
    const fromNode = (b: THREE.Box3): number => Math.hypot(Math.max(b.min.x - at.x, 0, at.x - b.max.x), Math.max(b.min.z - at.y, 0, at.y - b.max.z));
    // well above the eye (1.7 m) wherever it is within 3 m of the node
    for (const b of parts) expect(b.min.y >= ground + 2.8 || fromNode(b) > 3, JSON.stringify(b)).toBe(true);
    // still there to be seen: a roof over the node, held up from the ground
    expect(parts.some((b) => fromNode(b) === 0 && b.max.y - b.min.y < 1 && b.max.x - b.min.x >= 6)).toBe(true);
    expect(parts.some((b) => Math.abs(b.min.y - ground) < 0.01)).toBe(true);
  });

  it('draws a footbridge with its roof, glass, floors and steps, under its roof from end to end', () => {
    const w = worldOf(city), node = city.rail.nodes.find((n) => footbridgeOf(w, n))!, b = footbridgeOf(w, node)!, s = buildScene(city, { pos: b.at }, 60);
    expect(s.footbridges).toEqual([b]);
    const parts = sceneToObject(THREE, { ...s, buildings: [], water: [] }).children.filter((o) => o.userData.kind === 'footbridge') as THREE.Mesh[];
    expect(parts.map((o) => o.userData.part).sort()).toEqual(['floor', 'glass', 'iron', 'roof', 'stone']);
    const low = Math.min(...b.flights.map((t) => t.low)), far = b.half + Math.max(...b.flights.map((t) => t.till)) + 8.8;
    for (const o of parts) {
      const at = o.geometry.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        expect(dist({ x: at.getX(i), y: at.getZ(i) }, b.at)).toBeLessThan(far);
        expect(at.getY(i)).toBeGreaterThan(low - 0.01); expect(at.getY(i)).toBeLessThan(b.deck + 2.8);
      }
    }
  });

  it('draws a station below the street with walls, railings, stairs and roofs, and its name at the top of the stairs', () => {
    const laid = relay(city), on: City = { ...city, rail: laid.rail, roads: laid.roads, generated: { edges: city.rail.edges } };
    const node = on.rail.nodes.find((n) => n.station?.name === 'South Daldale Station')!, s = buildScene(on, { pos: { x: node.x, y: node.y } });
    expect(s.pits).toHaveLength(1);
    const g = sceneToObject(THREE, { ...s, buildings: [], water: [] }), parts = g.children.filter((o) => o.userData.kind === 'pit');
    expect(parts.map((o) => o.userData.part).sort()).toEqual(['coping', 'railing', 'roof', 'steps', 'verge', 'wall']);
    for (const o of parts) for (const v of (o as THREE.Mesh).geometry.getAttribute('position').array) expect(Number.isFinite(v)).toBe(true);
    const sign = s.markers.find((m) => m.kind === 'station' && m.text === node.station!.name)!, t = node.down!.stairs[0];
    expect(sign.below).toBe(true);
    expect(dist(sign.at, t.at)).toBeLessThan(12);
  });

  it('takes the railing and the coping round the corner where two walls of a cutting meet', () => {
    const node = city.rail.nodes.find((n) => n.station)!, s = buildScene(city, { pos: { x: node.x, y: node.y } }, 60), { x, y } = node, verge = [{ wide: 1, z: 6 }, { wide: 1, z: 6 }];
    const wall = (a: Vec2, b: Vec2, out: Vec2) => ({ pts: [a, b], out: [out, out], foot: [0, 0], top: [6, 6], under: false, verge });
    const walls = [wall({ x: x - 5, y }, { x, y }, { x: 0, y: -1 }), wall({ x, y }, { x, y: y + 5 }, { x: 1, y: 0 })];
    const draw = (list: typeof walls): THREE.Mesh => sceneToObject(THREE, { ...s, buildings: [], water: [], pits: [{ walls: list, stairs: [], awnings: [] }] }).children.find((o) => o.userData.part === 'railing') as THREE.Mesh;
    const count = (m: THREE.Mesh): number => m.geometry.getAttribute('position').count;
    const both = draw(walls), apart = draw([walls[0]]), other = draw([walls[1]]);
    expect(count(both)).toBeGreaterThan(count(apart) + count(other));
  });

  it('turns the canopy along the track and stands its posts clear of rails, streets and paths, at every station', () => {
    let stations = 0, central = 0;
    for (const node of city.rail.nodes) {
      // one below the street has roofs over its platforms instead
      if (!node.station || node.station.underground || sunkBy(city, node.id) > 0) continue;
      // nor has one with an island platform, whose roof is on that (tests/street/islands.test.ts)
      if (islandOf(worldOf(city), node)) continue;
      stations++;
      const nd = { ...node, station: node.station };
      const s = buildScene(city, { pos: { x: nd.x, y: nd.y } }, 60);
      const g = sceneToObject(THREE, { ...s, buildings: [], water: [] });
      g.updateMatrixWorld(true);
      const m = g.children.find((o) => o.userData.marker === 'station' && dist({ x: o.position.x, y: o.position.z }, nd) < 0.01)!;
      const posts = m.children.filter((o) => (o as THREE.Mesh).isMesh).map((o) => o.getWorldPosition(new THREE.Vector3()));
      // a central station can stand in the middle of a wide street, where there is no room for them
      const inStreet = s.roads.some((e) => e.pavement > 0 && projectToPolyline(e.pts, nd).dist < e.width / 2 + e.pavement);
      if (!inStreet) expect(posts.length, nd.station.name).toBeGreaterThanOrEqual(3);
      else central++;
      for (const p of posts) {
        const q = { x: p.x, y: p.z };
        expect(dist(q, nd), nd.station.name).toBeLessThan(6.2);
        for (const l of s.lines) expect(projectToPolyline(l.pts, q).dist, `${nd.station.name}: ${l.kind}`).toBeGreaterThan(l.kind === 'rail' ? 3 : 0.8);
        for (const e of s.roads) expect(projectToPolyline(e.pts, q).dist, `${nd.station.name}: road`).toBeGreaterThan(e.width / 2 + e.pavement + 0.1);
      }
      // its long side lies along one of the lines through the node
      const along = new THREE.Vector3(1, 0, 0).transformDirection(m.matrixWorld);
      const ways = s.lines.filter((l) => l.kind === 'rail').flatMap((l) => l.pts.slice(1).map((b, i) => [l.pts[i], b]))
        .filter((l) => projectToPolyline(l, nd).dist < 0.5).map(([a, b]) => Math.abs(((b.x - a.x) * along.x + (b.y - a.y) * along.z) / dist(a, b)));
      expect(Math.max(...ways), nd.station.name).toBeGreaterThan(0.999);
    }
    expect(stations - central).toBeGreaterThan(30);
  }, 120_000);

  it('draws no box or post for an entrance marker, but keeps its name', () => {
    const g = sceneToObject(THREE, { ...scene, buildings: [], markers: [{ kind: 'station', at: { x: scene.centre.x, y: scene.centre.y }, z: 5, text: 'Finfield', entrance: true }] });
    const m = g.children.find((o) => o.userData.text === 'Finfield')!;
    expect(m).toBeTruthy();
    expect((m as THREE.Mesh).isMesh).toBeFalsy();
    expect(m.position.x).toBeCloseTo(scene.centre.x, 3);
  });
});

describe('walls, loading doors, steps and footpaths', () => {
  const block = (over: Partial<SceneBuilding>): SceneBuilding => ({
    plotId: 'b', footprint: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 24 }, { x: 0, y: 24 }], base: 0, plinth: 0, height: 7, storeys: 1,
    roof: 'flat', wall: '#8f9a8f', roofColour: '#6b6e72', surface: 'metal', roofSurface: 'flat', doorColour: '#2f4a6d', windows: { perStorey: 4, spacing: 3 }, doors: [{ at: { x: 6, y: 0 }, label: '', z: 0 }],
    loading: false, steps: [], sign: null, shop: null, centre: null, office: null, entrance: null, ...over,
  });
  const built = (bd: SceneBuilding) => buildingsOf(sceneToObject(THREE, { ...scene, centre: { x: 0, y: 0 }, buildings: [bd], markers: [], roads: [], lines: [], water: [] }))[0];
  /** The wall quads: the group drawn with each material index, as lists of corner points and u. */
  const quads = (m: THREE.Mesh) => {
    const pos = m.geometry.getAttribute('position'), uv = m.geometry.getAttribute('uv'), idx = m.geometry.getIndex()!;
    const out: { mat: THREE.MeshLambertMaterial; pts: THREE.Vector3[]; u: number[] }[] = [];
    for (const g of m.geometry.groups) {
      for (let q = g.start; q < g.start + g.count; q += 6) {
        const ids = [0, 1, 2, 5].map((k) => idx.getX(q + k));
        out.push({ mat: (m.material as THREE.MeshLambertMaterial[])[g.materialIndex!], pts: ids.map((i) => new THREE.Vector3().fromBufferAttribute(pos, i)), u: ids.map((i) => uv.getX(i)) });
      }
    }
    return out;
  };
  /** Wall quads on the side x = const or z = const, full height. */
  const wall = (m: THREE.Mesh, axis: 'x' | 'z', at: number) => quads(m).filter((q) => q.pts.every((p) => Math.abs(p[axis] - at) < 1e-3) && Math.max(...q.pts.map((p) => p.y)) > 6.9);
  // a canvas that draws nothing, so that textures are made in Node
  const withCanvas = (): void => { vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, fillText() {} }) }) }); };
  afterEach(() => { vi.unstubAllGlobals(); });

  it('gives each wall its own count of windows from its length, at the front\'s spacing', () => {
    withCanvas();
    const m = built(block({}));
    for (const [axis, at, n] of [['z', 0, 4], ['x', 12, 8], ['x', 0, 8]] as const) {
      const [w] = wall(m, axis, at);
      expect(Math.max(...w.u)).toBe(n);
      expect(w.mat.map).toBeTruthy();
    }
  });

  it('leaves a wall under 2 m plain', () => {
    withCanvas();
    const m = built(block({ footprint: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 1.5 }, { x: 0, y: 1.5 }] }));
    // every wall has its surface; only some have windows drawn in it
    expect(wall(m, 'x', 12)[0].mat.map!.userData.windows).toBeFalsy();
    expect(wall(m, 'z', 0)[0].mat.map!.userData.windows).toBe(true);
  });

  it('draws a warehouse with plain walls and one loading door, 4 m wide or 60% of a narrow front', () => {
    withCanvas();
    for (const [front, wide] of [[12, 4], [5, 3]]) {
      const m = built(block({ loading: true, windows: { perStorey: 0, spacing: 0 }, footprint: [{ x: 0, y: 0 }, { x: front, y: 0 }, { x: front, y: 24 }, { x: 0, y: 24 }], doors: [{ at: { x: front / 2, y: 0 }, label: '', z: 0 }] }));
      for (const q of quads(m)) expect(q.mat.map?.userData.windows).toBeFalsy();
      const doors = quads(m).filter((q) => q.pts.every((p) => p.z < -0.01));
      expect(doors.length).toBe(1);
      const xs = doors[0].pts.map((p) => p.x);
      expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(wide, 3);
      expect((Math.max(...xs) + Math.min(...xs)) / 2).toBeCloseTo(front / 2, 3);
    }
  });

  it('draws steps out from the door, from the floor down into the ground', () => {
    const bd = block({ plinth: 1, height: 6, doors: [{ at: { x: 6, y: 0 }, label: '', z: 0.1 }], steps: [{ at: { x: 6, y: 0 }, z: 0.1, width: 1.4, count: 5, rise: 0.18, tread: 0.28 }] });
    const steps = quads(built(bd)).filter((q) => q.pts.some((p) => p.z < -0.1));
    const pts = steps.flatMap((q) => q.pts);
    expect(Math.min(...pts.map((p) => p.z))).toBeCloseTo(-5 * 0.28, 3);
    expect(Math.max(...pts.map((p) => p.y))).toBeCloseTo(1, 3);
    expect(Math.min(...pts.map((p) => p.y))).toBeLessThanOrEqual(0);
    expect(Math.min(...pts.map((p) => p.x))).toBeCloseTo(5.3, 3);
    expect(Math.max(...pts.map((p) => p.x))).toBeCloseTo(6.7, 3);
    // the treads step down by 0.18 m
    const tops = steps.filter((q) => q.pts.every((p) => Math.abs(p.y - q.pts[0].y) < 1e-4)).map((q) => q.pts[0].y).sort((a, b) => b - a);
    expect(tops.length).toBe(5);
    tops.forEach((y, k) => expect(y).toBeCloseTo(1 - k * 0.18, 3));
  });

  it('draws a footpath as pale gravel, apart from the tarmac', () => {
    const road = (cls: 'local' | 'footpath', y: number): Scene['roads'][number] => ({ pts: [{ x: -10, y }, { x: 10, y }], z: [0, 0], width: 4, pavement: 0, cls, bridge: false, name: null, edgeZ: { left: [0, 0], right: [0, 0] }, kerbZ: null });
    const g = sceneToObject(THREE, { ...scene, centre: { x: 0, y: 0 }, buildings: [], markers: [], lines: [], water: [], roads: [road('local', 0), road('footpath', 20)] });
    const colour = (part: string): string => `#${((g.children.find((o) => o.userData.part === part) as THREE.Mesh).material as THREE.MeshLambertMaterial).color.getHexString()}`;
    expect(colour('footpath')).toBe('#b9ad94');
    expect(colour('carriageway')).toBe('#4b4d52');
  });
});

describe('trees and fences', () => {
  // (every name at a junction used to be drawn in one spot, one over the other)
  it('names at a junction the streets you would come to, one plate over another, never the one you are on', () => {
    const at = { x: 3, y: 4 }, sign = (text: string, p = at) => ({ kind: 'street_sign' as const, at: p, z: 5, text });
    const s: Scene = { ...scene, buildings: [], roads: [], lines: [], water: [], trees: [], fences: [], lamps: [], cars: [], benches: [], bins: [], markers: [sign('Ash Road'), sign('Birch Lane'), sign('Cedar Way'), sign('Birch Lane', { x: 30, y: 4 })] };
    const plates = (on: string | null): { x: number; y: number; text: string }[] => {
      const out: { x: number; y: number; text: string }[] = [];
      const g = sceneToObject(THREE, s, undefined, on);
      g.updateMatrixWorld(true);
      for (const post of g.children.filter((o) => o.userData.marker === 'street_sign')) {
        for (const [k, text] of (post.userData.names as string[]).entries()) out.push({ x: post.position.x, y: k, text });
      }
      return out;
    };
    const names = (on: string | null, x: number): string[] => plates(on).filter((p) => p.x === x).map((p) => p.text);
    expect(names('Birch Lane', 3)).toEqual(['Ash Road', 'Cedar Way']);
    expect(names('Ash Road', 3)).toEqual(['Birch Lane', 'Cedar Way']);
    expect(names(null, 3)).toEqual(['Ash Road', 'Birch Lane', 'Cedar Way']);
    // only its own name there is to show: a dead end, or a bend
    expect(names('Birch Lane', 30)).toEqual(['Birch Lane']);
    // one post to a junction
    expect(sceneToObject(THREE, s, undefined, null).children.filter((o) => o.userData.marker === 'street_sign')).toHaveLength(2);
  });

  it('has everything that stands cast a shadow, and everything the sun lights take one', () => {
    const g = sceneToObject(THREE, scene);
    const seen = new Map<string, Set<boolean>>();
    g.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      // signs are lit from inside
      const lit = [m.material].flat()[0].type !== 'MeshBasicMaterial';
      expect(m.receiveShadow).toBe(lit);
      if (!lit) { expect(m.castShadow).toBe(false); return; }
      const kind = m.userData.kind as string;
      seen.set(kind, (seen.get(kind) ?? new Set()).add(m.castShadow));
    });
    for (const k of ['ground', 'road']) expect([...seen.get(k)!], k).toEqual([false]);
    for (const k of ['building', 'marker']) expect([...seen.get(k)!], k).toEqual([true]);
  });

  const bare = (): Scene => ({ ...scene, centre: { x: 0, y: 0 }, buildings: [], markers: [], roads: [], lines: [], water: [], trees: [], fences: [], lamps: [], cars: [], benches: [], bins: [] });
  const trees: Scene['trees'] = [
    { at: { x: 0, y: 0 }, z: 2, height: 5, tone: 0 }, { at: { x: 10, y: 0 }, z: 3, height: 11, tone: 1 },
    { at: { x: 20, y: 5 }, z: 0, height: 8, tone: 2 }, { at: { x: 30, y: 5 }, z: 1, height: 7, tone: 2 },
  ];
  const fences: Scene['fences'] = [
    { plotId: 'a', kind: 'hedge', pts: [{ x: 0, y: 20 }, { x: 4, y: 20 }], z: [1, 1.5] },
    { plotId: 'a', kind: 'hedge', pts: [{ x: 6, y: 20 }, { x: 10, y: 20 }], z: [1.8, 2] },
    { plotId: 'b', kind: 'wall', pts: [{ x: 0, y: 30 }, { x: 5, y: 30 }, { x: 10, y: 32 }], z: [3, 3, 3] },
    { plotId: 'c', kind: 'wall', pts: [{ x: 20, y: 30 }, { x: 24, y: 30 }], z: [0, 0] },
  ];
  const instanced = (g: THREE.Group): THREE.InstancedMesh[] => g.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
  /** Each instance's vertices in the world. */
  const placed = (m: THREE.InstancedMesh): THREE.Vector3[][] => Array.from({ length: m.count }, (_, i) => {
    const mat = new THREE.Matrix4();
    m.getMatrixAt(i, mat);
    const pos = m.geometry.getAttribute('position');
    return Array.from({ length: pos.count }, (_, k) => new THREE.Vector3().fromBufferAttribute(pos, k).applyMatrix4(mat));
  });

  it('draws each lamp and car where it stands: cars facing along, wheels on the road, in their own colour', () => {
    const car = (over: Partial<Scene['cars'][number]>): Scene['cars'][number] => ({ id: 'e:1:0', at: { x: 0, y: 0 }, z: 5, along: { x: 1, y: 0 }, rise: 0, lean: 0, shape: 'hatch', colour: '#6d2a2a', ...over });
    const cars = [car({}), car({ id: 'e:1:1', at: { x: 20, y: 0 }, along: { x: 0, y: 1 }, rise: 0.1 }), car({ id: 'e:1:2', at: { x: 40, y: 0 }, lean: 0.1, colour: '#2f4a6b' })];
    const g = sceneToObject(THREE, { ...bare(), cars, lamps: [{ at: { x: 60, y: 0 }, z: 5, toRoad: { x: 0, y: 1 }, tall: false }] });
    g.updateMatrixWorld(true);
    const meshes: THREE.InstancedMesh[] = [];
    g.traverse((o) => { if (['car', 'lamp'].includes(o.userData.kind as string)) meshes.push(o as THREE.InstancedMesh); });
    const of = (kind: string, part?: string) => meshes.find((m) => m.userData.kind === kind && m.userData.part === part)!;
    const put = (m: THREE.InstancedMesh, i: number, p: THREE.Vector3): THREE.Vector3 => { const at = new THREE.Matrix4(); m.getMatrixAt(i, at); return p.applyMatrix4(at); };
    expect(meshes.length).toBe(3);
    // a click on an instance tells which car it is
    for (const part of ['paint', 'trim']) expect(of('car', part).userData.ids).toEqual(cars.map((c) => c.id));
    const paint = of('car', 'paint'), trim = of('car', 'trim');
    expect([paint.count, trim.count]).toEqual([3, 3]);
    expect([paint.castShadow, trim.castShadow, of('lamp').castShadow]).toEqual([true, false, true]);
    trim.geometry.computeBoundingBox();
    expect(trim.geometry.boundingBox!.min.y).toBeCloseTo(0, 2);
    // the second faces south and uphill, the third leans: higher on its right, which is south of a car facing east
    const nose = put(paint, 1, new THREE.Vector3(1, 0, 0));
    expect([nose.x, nose.z]).toEqual([expect.closeTo(20, 5), expect.closeTo(0.995, 2)]);
    expect(nose.y).toBeCloseTo(5.0995, 2);
    const right = put(paint, 2, new THREE.Vector3(0, 0, 1));
    expect(right.z).toBeGreaterThan(0.9);
    expect(right.y).toBeCloseTo(5.0995, 2);
    const c = new THREE.Color();
    paint.getColorAt(2, c);
    expect(c.getHexString()).toBe('2f4a6b');
    // the lamp's arm reaches over the road
    const arm = put(of('lamp'), 0, new THREE.Vector3(1, 5, 0));
    expect([arm.x, arm.z]).toEqual([expect.closeTo(60, 5), expect.closeTo(1, 5)]);
  });

  it('draws benches and bins on the ground, facing the way they should', () => {
    const g = sceneToObject(THREE, { ...bare(), benches: [{ at: { x: 3, y: 4 }, z: 5, facing: { x: 0, y: 1 } }], bins: [{ at: { x: 9, y: 4 }, z: 6, facing: { x: -1, y: 0 } }] });
    const box = (kind: string): THREE.Box3 => { let b = new THREE.Box3(); g.traverse((o) => { if (o.userData.kind === kind) b = new THREE.Box3().setFromObject(o); }); return b; };
    const bench = box('bench'), bin = box('bin');
    // the bench lies across the way it faces, its back behind it
    expect(bench.max.x - bench.min.x).toBeCloseTo(1.7, 2);
    expect(bench.max.z - bench.min.z).toBeLessThan(0.61);
    expect(bench.max.y).toBeCloseTo(5.86, 1);
    expect(bench.min.y).toBeLessThan(5);
    expect(bin.max.y).toBeCloseTo(7.1, 2);
    expect(bin.getCenter(new THREE.Vector3()).x).toBeCloseTo(9, 5);
  });

  it('draws trees as at most two instanced meshes a tone, a trunk and a crown of the tree\'s height', () => {
    const g = sceneToObject(THREE, { ...bare(), trees });
    const meshes = instanced(g);
    expect(meshes.length).toBeGreaterThan(0);
    expect(meshes.length).toBeLessThanOrEqual(6);
    const crowns = meshes.filter((m) => m.userData.part === 'crown'), trunks = meshes.filter((m) => m.userData.part === 'trunk');
    expect(new Set(crowns.map((m) => (m.material as THREE.MeshLambertMaterial).color.getHexString())).size).toBe(3);
    expect(crowns.reduce((n, m) => n + m.count, 0)).toBe(trees.length);
    expect(trunks.reduce((n, m) => n + m.count, 0)).toBe(trees.length);
    const near = (vs: THREE.Vector3[][], t: Scene['trees'][number]): THREE.Vector3[] => vs.find((v) => Math.hypot(v[0].x - t.at.x, v[0].z - t.at.y) < 3)!;
    for (const t of trees) {
      const crown = near(crowns.flatMap(placed), t), trunk = near(trunks.flatMap(placed), t);
      const low = Math.min(...crown.map((v) => v.y)), high = Math.max(...crown.map((v) => v.y));
      expect(low).toBeGreaterThanOrEqual(t.z + 2.2 - 1e-6);
      expect(high).toBeCloseTo(t.z + t.height, 1);
      for (const v of crown) expect(Math.hypot(v.x - t.at.x, v.z - t.at.y)).toBeLessThanOrEqual(2 + 1e-6);
      // the trunk goes into the ground, and up into the crown
      expect(Math.min(...trunk.map((v) => v.y))).toBeLessThan(t.z - 0.5);
      expect(Math.max(...trunk.map((v) => v.y))).toBeGreaterThan(low + 0.3);
    }
  });

  it('draws the hedges as one mesh and the walls as another, at their sizes, their feet in the ground', () => {
    const g = sceneToObject(THREE, { ...bare(), fences });
    for (const [kind, high, thick] of [['hedge', 1.1, 0.5], ['wall', 0.7, 0.25]] as const) {
      const meshes = g.children.filter((o) => o.userData.kind === kind) as THREE.Mesh[];
      expect(meshes.length).toBe(1);
      const pos = meshes[0].geometry.getAttribute('position');
      const vs = Array.from({ length: pos.count }, (_, k) => new THREE.Vector3().fromBufferAttribute(pos, k));
      for (const f of fences.filter((x) => x.kind === kind)) {
        for (const [i, p] of f.pts.entries()) {
          const at = vs.filter((v) => Math.hypot(v.x - p.x, v.z - p.y) < thick);
          expect(Math.max(...at.map((v) => v.y))).toBeCloseTo(f.z[i] + high, 4);
          expect(Math.min(...at.map((v) => v.y))).toBeLessThanOrEqual(f.z[i] - 0.5);
          expect(Math.max(...at.map((v) => Math.hypot(v.x - p.x, v.z - p.y)))).toBeGreaterThanOrEqual(thick / 2 - 1e-4);
        }
      }
      // as thick as said, on a straight run
      const run = vs.filter((v) => v.z > (kind === 'hedge' ? 19 : 29) && v.z < (kind === 'hedge' ? 21 : 30.5) && v.x <= 0.5);
      const across = run.map((v) => v.z);
      expect(Math.max(...across) - Math.min(...across)).toBeCloseTo(thick, 3);
    }
  });

  it('draws nothing for a scene without them, and frees the instances with the rest', () => {
    const none = sceneToObject(THREE, bare());
    expect(instanced(none).length).toBe(0);
    expect(none.children.filter((o) => o.userData.kind === 'hedge' || o.userData.kind === 'wall').length).toBe(0);
    const g = sceneToObject(THREE, { ...bare(), trees, fences });
    let freed = 0;
    for (const m of instanced(g)) m.addEventListener('dispose', () => { freed++; });
    const n = instanced(g).length;
    expect(n).toBeGreaterThan(0);
    disposeObject(g);
    expect(freed).toBe(n);
  });
});
