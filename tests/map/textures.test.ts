import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import { keptPixels, makeKit, makeSky, PLAIN_V, WINDOW } from '../../src/map/textures';
import { PAVEMENT_LIFT, ROAD_LIFT } from '../../src/street/scene';
import type { Scene, SceneBuilding, SceneRoad } from '../../src/street/types';

const scene = (over: Partial<Scene>): Scene => ({
  centre: { x: 0, y: 0 }, radius: 100, ground: { x0: -100, y0: -100, step: 100, n: 3, z: new Float32Array(9) },
  buildings: [], roads: [], lines: [], water: [], markers: [], trees: [], fences: [], lamps: [], cars: [], benches: [], bins: [], ...over,
});
const block = (over: Partial<SceneBuilding>): SceneBuilding => ({
  plotId: 'b', footprint: [{ x: 0, y: 0 }, { x: 12, y: 0 }, { x: 12, y: 10 }, { x: 0, y: 10 }], base: 0, plinth: 0, height: 6, storeys: 2,
  roof: 'pitched', wall: '#a35c45', roofColour: '#8a4b3a', surface: 'brick', roofSurface: 'tile', doorColour: '#6e2b2b',
  windows: { perStorey: 4, spacing: 3 }, doors: [{ at: { x: 4.5, y: 0 }, label: '', z: 0 }], loading: false, steps: [], sign: null, shop: null, centre: null, office: null, entrance: null, ...over,
});
const road = (pts: [number, number][], over: Partial<SceneRoad> = {}): SceneRoad => {
  const z = pts.map(() => 0);
  return { pts: pts.map(([x, y]) => ({ x, y })), z, width: 7, pavement: 2.5, cls: 'main', bridge: false, name: null, edgeZ: { left: z, right: z }, kerbZ: { left: z, right: z }, ...over };
};

const meshes = (g: THREE.Object3D): THREE.Mesh[] => { const out: THREE.Mesh[] = []; g.traverse((o) => { if ((o as THREE.Mesh).isMesh) out.push(o as THREE.Mesh); }); return out; };
const matsOf = (g: THREE.Object3D): Set<THREE.Material> => new Set(meshes(g).flatMap((m) => (Array.isArray(m.material) ? m.material : [m.material])));
const texturesOf = (g: THREE.Object3D): Set<THREE.Texture> => new Set([...matsOf(g)].flatMap((m) => { const t = (m as THREE.MeshLambertMaterial).map; return t ? [t] : []; }));
const part = (g: THREE.Object3D, name: string): THREE.Mesh | undefined => meshes(g).find((m) => m.userData.part === name);
/** Each quad of a mesh: its material and four corners with their uv. */
function quads(m: THREE.Mesh): { mat: THREE.MeshLambertMaterial; p: THREE.Vector3[]; uv: THREE.Vector2[] }[] {
  const pos = m.geometry.getAttribute('position'), uv = m.geometry.getAttribute('uv'), idx = m.geometry.getIndex()!;
  const groups = m.geometry.groups.length ? m.geometry.groups : [{ start: 0, count: idx.count, materialIndex: 0 }];
  const out = [];
  for (const g of groups) for (let q = g.start; q < g.start + g.count; q += 6) {
    const ids = [0, 1, 2, 5].map((k) => idx.getX(q + k));
    out.push({
      mat: (Array.isArray(m.material) ? m.material[g.materialIndex!] : m.material) as THREE.MeshLambertMaterial,
      p: ids.map((i) => new THREE.Vector3().fromBufferAttribute(pos, i)), uv: ids.map((i) => new THREE.Vector2(uv.getX(i), uv.getY(i))),
    });
  }
  return out;
}
const span = (xs: number[]): [number, number] => [Math.min(...xs), Math.max(...xs)];
const pixel = (t: THREE.Texture, u: number, v: number): number[] => {
  const { data, width, height } = t.image as unknown as { data: Uint8Array; width: number; height: number };
  const i = (Math.min(height - 1, Math.floor(v * height)) * width + Math.min(width - 1, Math.floor(u * width))) * 4;
  return [...data.slice(i, i + 4)];
};
const canvas = (): void => { vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ({ fillRect() {}, fillText() {} }) }) }); };
afterEach(() => { vi.unstubAllGlobals(); });

const builtFrom = scene({ buildings: [block({})], roads: [road([[-20, -10], [20, -10]]), road([[-20, 30], [20, 30]], { cls: 'footpath', pavement: 0, kerbZ: null })] });

describe('textures', () => {
  it('are small, mipmapped data textures with anisotropy 4, the same every time', () => {
    const a = sceneToObject(THREE, builtFrom), b = sceneToObject(THREE, builtFrom);
    const ts = [...texturesOf(a)];
    expect(ts.length).toBeGreaterThanOrEqual(7); // grass, tarmac, gravel, paving, wall, roof, door
    for (const t of ts) {
      const img = t.image as unknown as { data: Uint8Array; width: number; height: number };
      expect(img.width).toBeLessThanOrEqual(256);
      expect(img.height).toBeLessThanOrEqual(256);
      expect(img.data.length).toBe(img.width * img.height * 4);
      expect(t.generateMipmaps).toBe(true);
      expect(t.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(t.anisotropy).toBe(4);
      expect(t.colorSpace).toBe(THREE.SRGBColorSpace);
    }
    const data = (g: THREE.Object3D): string[] => [...texturesOf(g)].map((t) => String((t.image as unknown as { data: Uint8Array }).data));
    expect(data(a)).toEqual(data(b));
  });

  it('tint the wall but leave glass, frame and sill their own colours, and keep the wall its present brightness', () => {
    for (const surface of ['brick', 'stone', 'render', 'metal'] as const) {
      const g = sceneToObject(THREE, scene({ buildings: [block({ surface })] }));
      const wall = quads(meshes(g).find((m) => m.userData.kind === 'building')!).find((q) => q.p.every((p) => Math.abs(p.z) < 1e-3) && q.p.some((p) => p.y > 5))!;
      const t = wall.mat.map!;
      // glass: untinted, and lighter towards the top
      const low = pixel(t, 0.36, 0.36), high = pixel(t, 0.36, 0.72);
      expect(low[3]).toBe(0);
      expect(high[3]).toBe(0);
      expect(high[2]).toBeGreaterThan(low[2] + 30);
      // the frame at the window's edge and the sill under it are pale and untinted
      for (const [u, v] of [[0.255, 0.55], [0.5, 0.295]]) {
        const px = pixel(t, u, v);
        expect(px[3], `${surface} ${u},${v}`).toBe(0);
        expect(px[0]).toBeGreaterThan(150);
      }
      // the plain wall is nearly all tint
      let sum = 0, n = 0;
      for (let u = 0.02; u < 0.2; u += 0.01) for (let v = 0.02; v < 0.98; v += 0.01) { const px = pixel(t, u, v); sum += px[3] / 255; n++; }
      expect(sum / n).toBeGreaterThan(0.88);
      expect(sum / n).toBeLessThanOrEqual(1);
    }
  });

  it('shade what they are given: the wall material takes the colour and the shared tint patch', () => {
    const g = sceneToObject(THREE, scene({ buildings: [block({})] }));
    const m = meshes(g)[1].material as THREE.MeshLambertMaterial[];
    expect(`#${m[0].color.getHexString()}`).toBe('#a35c45');
    const shader = { fragmentShader: 'a\n#include <map_fragment>\nb', vertexShader: '', uniforms: {} };
    m[0].onBeforeCompile(shader as never, null as never);
    expect(shader.fragmentShader).not.toContain('#include <map_fragment>');
    expect(shader.fragmentShader).toContain('diffuseColor.rgb = t.rgb + t.a * diffuseColor.rgb');
  });

  it('are measured in metres on plain surfaces', () => {
    const g = sceneToObject(THREE, scene({ buildings: [block({ windows: { perStorey: 0, spacing: 0 }, roof: 'flat' })], roads: [road([[-20, -10], [20, -10]])] }));
    for (const q of quads(meshes(g).find((m) => m.userData.kind === 'building')!)) {
      if (!q.mat.map || q.p.some((p) => p.z < -0.01)) continue;
      // one unit of u or v is one metre, whatever the direction of the face
      for (const [i, j] of [[0, 1], [1, 2]]) expect(q.uv[i].distanceTo(q.uv[j])).toBeCloseTo(q.p[i].distanceTo(q.p[j]), 2);
      expect(q.mat.map.repeat.x).toBeLessThan(1);
    }
    const [q] = quads(part(g, 'pavement')!);
    for (const [i, j] of [[0, 1], [1, 2]]) expect(q.uv[i].distanceTo(q.uv[j])).toBeCloseTo(q.p[i].distanceTo(q.p[j]), 2);
  });
});

describe('the kit', () => {
  it('shares materials between scenes, survives a scene going, and frees every texture when it goes', () => {
    const kit = makeKit(THREE);
    const a = sceneToObject(THREE, builtFrom, kit), b = sceneToObject(THREE, builtFrom, kit);
    expect([...matsOf(b)].every((m) => matsOf(a).has(m))).toBe(true);
    const freed = new Set<object>();
    const texs = [...texturesOf(a)], mats = [...matsOf(a)];
    for (const x of [...texs, ...mats]) x.addEventListener('dispose' as never, () => freed.add(x));
    disposeObject(a);
    expect(freed.size).toBe(0);
    disposeObject(b);
    // what every view needs stays; a building's own colours have gone
    for (const t of texs) expect(freed.has(t)).toBe(false);
    expect(freed.size).toBeGreaterThan(0);
    const c = sceneToObject(THREE, builtFrom, kit);
    expect(texturesOf(c)).toEqual(new Set(texs));
    disposeObject(c);
    kit.dispose();
    for (const x of [...texs, ...mats]) expect(freed.has(x)).toBe(true);
  });

  it('keeps a sign while the scene in view has it, and frees it after', () => {
    canvas();
    const kit = makeKit(THREE);
    const signed = (sign: string): Scene => scene({ buildings: [block({ sign, shop: { trade: 'baker', paint: '#234a38', ink: '#f5ecd2', serif: false, from: 0.1, to: 8.9, door: 4.5, flat: null, turn: 0, awning: null, hangs: null } })], markers: [{ kind: 'bus_stop', at: { x: 5, y: -5 }, z: 0, text: sign }] });
    const signTex = (g: THREE.Object3D): THREE.Texture => (meshes(g).find((m) => m.userData.plotId === 'b' && m.userData.kind === 'marker')!.material as THREE.MeshBasicMaterial).map!;
    const a = sceneToObject(THREE, signed('Baker'), kit);
    const shared = kit.counts().shared;
    expect(kit.counts().held).toBe(2); // the shop front and the stop's name
    let gone = 0;
    signTex(a).addEventListener('dispose' as never, () => gone++);
    const same = sceneToObject(THREE, signed('Baker'), kit);
    disposeObject(a);
    expect(gone).toBe(0);
    expect(signTex(same)).toBe(signTex(a));
    for (let i = 0; i < 20; i++) {
      const next = sceneToObject(THREE, signed(`Shop ${i}`), kit);
      disposeObject(same);
      disposeObject(next);
      expect(kit.counts()).toEqual({ shared, held: 0 });
    }
    expect(gone).toBe(1);
    kit.dispose();
    expect(kit.counts()).toEqual({ shared: 0, held: 0 });
  });
});

describe('kerbs', () => {
  it('stand 0.12 m high along both edges of the carriageway, with a pale strip 0.15 m wide on top', () => {
    expect(PAVEMENT_LIFT - ROAD_LIFT).toBeCloseTo(0.12, 9);
    const g = sceneToObject(THREE, scene({ roads: [road([[-20, 0], [20, 0]])] }));
    const qs = quads(part(g, 'kerb')!);
    for (const side of [-1, 1]) {
      const mine = qs.filter((q) => q.p.every((p) => Math.sign(p.z) === side));
      const faces = mine.filter((q) => span(q.p.map((p) => p.z))[1] - span(q.p.map((p) => p.z))[0] < 1e-6);
      const tops = mine.filter((q) => !faces.includes(q));
      expect(faces.length).toBeGreaterThan(0);
      for (const f of faces) {
        expect(Math.abs(f.p[0].z)).toBeCloseTo(3.5, 5);
        expect(span(f.p.map((p) => p.y))[0]).toBeCloseTo(ROAD_LIFT, 5);
        expect(span(f.p.map((p) => p.y))[1]).toBeCloseTo(PAVEMENT_LIFT, 5);
      }
      for (const t of tops) {
        const [a, b] = span(t.p.map((p) => Math.abs(p.z)));
        expect(a).toBeCloseTo(3.5, 5);
        expect(b).toBeCloseTo(3.65, 5);
        for (const p of t.p) expect(p.y).toBeCloseTo(PAVEMENT_LIFT + 0.004, 5);
      }
      expect(tops.length).toBeGreaterThan(0);
    }
  });

  it('leave no grass at the corners of a junction, between carriageway and pavement', () => {
    // two streets crossing, in the 5 m segments a scene has
    const arm = (dx: number, dy: number): SceneRoad => road([0, 1, 2, 3, 4].map((k) => [dx * k * 5, dy * k * 5]), { width: 9, pavement: 2, cls: 'local' });
    const g = sceneToObject(THREE, scene({ roads: [arm(1, 0), arm(-1, 0), arm(0, 1), arm(0, -1)] }));
    g.updateMatrixWorld(true);
    const drawn = meshes(g).filter((m) => m.userData.kind === 'road');
    const ray = new THREE.Raycaster();
    let bare = 0, all = 0;
    for (let x = 4.6; x < 8; x += 0.1) for (let z = 4.6; z < 8; z += 0.1) {
      // the corner square and the pavements that meet in it
      if (Math.min(x, z) > 6.5) continue;
      ray.set(new THREE.Vector3(x, 5, z), new THREE.Vector3(0, -1, 0));
      all++;
      if (ray.intersectObjects(drawn).length === 0) bare++;
    }
    expect(all).toBeGreaterThan(500);
    expect(bare / all).toBeLessThan(0.01);
  });

  it('are cut away with their pavement where another street crosses', () => {
    const g = sceneToObject(THREE, scene({ roads: [road([[-20, 0], [0, 0]]), road([[0, 0], [20, 0]]), road([[0, -20], [0, 0]]), road([[0, 0], [0, 20]])] }));
    let n = 0;
    for (const q of quads(part(g, 'kerb')!)) {
      const x = q.p.reduce((s, p) => s + p.x, 0) / 4, z = q.p.reduce((s, p) => s + p.z, 0) / 4;
      // no kerb lies inside the other street's carriageway
      expect(Math.abs(x) < 3.3 && Math.abs(z) < 3.3, `${x},${z}`).toBe(false);
      n++;
    }
    expect(n).toBeGreaterThan(8);
  });
});

describe('centre lines', () => {
  /** The dashes drawn along z = const, as [from, to] in x. */
  const dashes = (g: THREE.Group, z = 0): [number, number][] => {
    const m = part(g, 'centreline');
    if (!m) return [];
    const runs: [number, number][] = [];
    for (const q of quads(m).filter((q) => q.p.every((p) => Math.abs(p.z - z) < 0.1)).map((q) => span(q.p.map((p) => p.x))).sort((a, b) => a[0] - b[0])) {
      const last = runs[runs.length - 1];
      if (last && q[0] <= last[1] + 1e-4) last[1] = Math.max(last[1], q[1]); else runs.push([q[0], q[1]]);
    }
    return runs;
  };
  const near = (got: [number, number][], want: [number, number][]): void => {
    expect(got.length, JSON.stringify(got)).toBe(want.length);
    want.forEach(([a, b], i) => { expect(got[i][0]).toBeCloseTo(a, 4); expect(got[i][1]).toBeCloseTo(b, 4); });
  };

  it('are 0.12 m wide, 3 m on and 3 m off from the start of a main road, and on no other class', () => {
    const g = sceneToObject(THREE, scene({ roads: [road([[-10, 0], [-6, 0], [11, 0]])] }));
    near(dashes(g), [[-10, -7], [-4, -1], [2, 5], [8, 11]]);
    for (const q of quads(part(g, 'centreline')!)) {
      const [a, b] = span(q.p.map((p) => p.z));
      expect(b - a).toBeCloseTo(0.12, 5);
      for (const p of q.p) { expect(p.y).toBeGreaterThan(ROAD_LIFT); expect(p.y).toBeLessThan(ROAD_LIFT + 0.03); }
    }
    for (const cls of ['local', 'lane', 'footpath', 'motorway'] as const) {
      expect(part(sceneToObject(THREE, scene({ roads: [road([[-10, 0], [11, 0]], { cls })] })), 'centreline')).toBeUndefined();
    }
  });

  it('lie the same from any viewpoint, follow bends, and run over a bridge', () => {
    const r = road([[-150, 0], [20, 0]]);
    const at = (x: number): [number, number][] => dashes(sceneToObject(THREE, scene({ centre: { x, y: 0 }, roads: [r] }))).filter(([a, b]) => a > -40 && b < 20);
    near(at(0), at(37));
    const bent = sceneToObject(THREE, scene({ roads: [road([[0, 0], [2, 0], [2, 20]])] }));
    // the first dash turns the corner after 2 m
    const pts = quads(part(bent, 'centreline')!).flatMap((q) => q.p);
    expect(pts.some((p) => Math.abs(p.x - 2) < 0.07 && Math.abs(p.z - 1) < 0.01)).toBe(true);
    const up = road([[-10, 0], [11, 0]], { bridge: true, z: [4, 4], edgeZ: null, kerbZ: null });
    const g = sceneToObject(THREE, scene({ roads: [up] }));
    near(dashes(g), [[-10, -7], [-4, -1], [2, 5], [8, 11]]);
    for (const q of quads(part(g, 'centreline')!)) for (const p of q.p) expect(p.y).toBeCloseTo(4 + ROAD_LIFT + 0.012, 4);
    expect(part(g, 'kerb')).toBeDefined();
  });

  it('give way to a tram track down the middle', () => {
    const tram = { kind: 'tram' as const, pts: [{ x: -2, y: 0 }, { x: 20, y: 0 }], z: [0, 0] };
    near(dashes(sceneToObject(THREE, scene({ roads: [road([[-12, 0], [12, 0]])], lines: [tram] }))), [[-12, -9], [-6, -3]]);
  });

  it('stop where another carriageway crosses, but run past a side road\'s mouth', () => {
    const west = road([[-12, 0], [0, 0]]), east = road([[0, 0], [12, 0]]);
    const north = road([[0, -20], [0, 0]], { cls: 'local', width: 6 }), south = road([[0, 0], [0, 20]], { cls: 'local', width: 6 });
    // a side road on one side only: the line carries on
    near(dashes(sceneToObject(THREE, scene({ roads: [west, east, south] }))), [[-12, -9], [-6, -3], [0, 3], [6, 9]]);
    // a crossroads: nothing within the crossing street's half width
    near(dashes(sceneToObject(THREE, scene({ roads: [west, east, north, south] }))), [[-12, -9], [-6, -3], [6, 9]]);
    // the stem of a T stops at the through road
    const stem = road([[-12, 0], [0, 0]]);
    near(dashes(sceneToObject(THREE, scene({ roads: [stem, north, south] }))), [[-12, -9], [-6, -3]]);
    // a crossing with no junction there
    const across = road([[3, -20], [3, 20]], { cls: 'local', width: 6 });
    near(dashes(sceneToObject(THREE, scene({ roads: [road([[-12, 0], [12, 0]]), across] }))), [[-12, -9], [-6, -3], [6, 9]]);
  });
});

describe('windows and doors', () => {
  /** The windows a building's front wall shows, as world rectangles [x0, x1, y0, y1]. */
  function shown(m: THREE.Mesh): number[][] {
    const out: number[][] = [];
    for (const q of quads(m)) {
      if (!q.mat.map || !q.p.every((p) => Math.abs(p.z) < 1e-3)) continue;
      const [u0, u1] = span(q.uv.map((v) => v.x)), [v0, v1] = span(q.uv.map((v) => v.y));
      const [y0, y1] = span(q.p.map((p) => p.y));
      const x = (u: number): number => q.p[0].x + ((q.p[1].x - q.p[0].x) * (u - q.uv[0].x)) / (q.uv[1].x - q.uv[0].x);
      for (let i = Math.floor(u0); i < u1; i++) for (let j = Math.floor(v0); j < v1; j++) {
        if (u0 > i + 0.25 || u1 < i + 0.75 || v0 > j + 0.31 || v1 < j + 0.77) continue;
        const h = (v: number): number => y0 + ((y1 - y0) * (v - v0)) / (v1 - v0);
        out.push([...span([x(i + 0.25), x(i + 0.75)]), h(j + 0.31), h(j + 0.77)]);
      }
    }
    return out;
  }
  const meets = (w: number[], x0: number, x1: number, y1: number): boolean => w[0] < x1 && w[1] > x0 && w[2] < y1;
  const mesh = (bd: SceneBuilding): THREE.Mesh => meshes(sceneToObject(THREE, scene({ buildings: [bd] }))).find((m) => m.userData.kind === 'building')!;

  it('leaves out a ground-floor window that a door or a station surround would hide', () => {
    expect(shown(mesh(block({ doors: [] }))).length).toBe(8);
    // a door in the middle of the second window's cell
    const one = shown(mesh(block({})));
    expect(one.length).toBe(7);
    for (const w of one) expect(meets(w, 4, 5, 2.1)).toBe(false);
    // a loading door hides two
    const loading = shown(mesh(block({ loading: true, doors: [{ at: { x: 6, y: 0 }, label: '', z: 0 }] })));
    expect(loading.length).toBe(6);
    for (const w of loading.filter((w) => w[2] < 3)) expect(meets(w, 4, 8, 4)).toBe(false);
    // a station's doorway, 3.2 m wide
    const way = shown(mesh(block({ doors: [], entrance: { at: { x: 6, y: 0 }, label: 'SUBWAY', z: 0 }, sign: 'X' })));
    for (const w of way) expect(meets(w, 4.4, 7.6, 2.3)).toBe(false);
    expect(way.length).toBe(6);
  });

  it('keeps the plinth plain, without stretching the wall', () => {
    const q = quads(mesh(block({ plinth: 3, doors: [] }))).filter((x) => x.p.every((p) => Math.abs(p.z) < 1e-3) && span(x.p.map((p) => p.y))[1] <= 3 + 1e-6);
    for (const x of q) {
      const [v0, v1] = span(x.uv.map((v) => v.y)), [y0, y1] = span(x.p.map((p) => p.y));
      expect(v1).toBeLessThanOrEqual(0.25 + 1e-6);
      // one storey is 3 m and one unit of v
      expect((y1 - y0) / (v1 - v0)).toBeLessThanOrEqual(3 + 1e-6);
    }
    expect(span(q.flatMap((x) => x.p.map((p) => p.y)))).toEqual([-0.5, 3]);
  });

  it('frames each door and paints its panel the door colour', () => {
    const doors = quads(mesh(block({}))).filter((q) => q.p.every((p) => p.z < -0.01));
    expect(doors.length).toBe(1);
    expect(`#${doors[0].mat.color.getHexString()}`).toBe('#6e2b2b');
    const t = doors[0].mat.map!;
    expect(pixel(t, 0.02, 0.5)[3]).toBe(0); // frame
    expect(pixel(t, 0.02, 0.5)[0]).toBeGreaterThan(150);
    expect(pixel(t, 0.5, 0.5)[3]).toBeGreaterThan(200); // panel
    const load = quads(mesh(block({ loading: true }))).filter((q) => q.p.every((p) => p.z < -0.01));
    expect(load.length).toBe(1);
    expect(`#${load[0].mat.color.getHexString()}`).toBe('#565a60');
  });
});

describe('shop signs', () => {
  it('sit on the board, over the door and glass and under the next sills or the eaves, keeping their shape', () => {
    canvas();
    const shop = { trade: 'baker', paint: '#234a38', ink: '#f5ecd2', serif: false, from: 0.1, to: 8.9, door: 4.5, flat: null, turn: 0, awning: null, hangs: null };
    // the storeys shops have, and a lower one
    for (const [storeys, sh] of [[1, 3], [1, 3.8], [2, 3.8], [3, 3.4], [4, 3.4]]) for (const to of [8.9, 6]) {
      const g = sceneToObject(THREE, scene({ buildings: [block({ storeys, height: storeys * sh, plinth: 0.5, sign: 'Baker', shop: { ...shop, to } })] }));
      const [q] = quads(meshes(g).find((m) => m.userData.kind === 'marker' && m.userData.plotId === 'b')!);
      const [lo, hi] = span(q.p.map((p) => p.y)), [x0, x1] = span(q.p.map((p) => p.x));
      const next = storeys > 1 ? 0.5 + (1 + WINDOW.v0) * sh - 0.1 : 0.5 + sh;
      expect(lo, `${storeys}×${sh}`).toBeGreaterThanOrEqual(0.5 + 2.1);
      expect(hi, `${storeys}×${sh}`).toBeLessThanOrEqual(next);
      expect(hi - lo).toBeGreaterThan(0.45);
      expect((x1 - x0) / (hi - lo)).toBeCloseTo(8, 3);
      // the wall behind has no windows of its own on the ground floor
      const wall = quads(meshes(g).find((m) => m.userData.kind === 'building')!).filter((x) => x.p.every((p) => Math.abs(p.z) < 1e-6 && p.y < 0.5 + sh + 1e-6));
      for (const x of wall) expect(span(x.uv.map((v) => v.y))[1]).toBeLessThanOrEqual(PLAIN_V + 1e-6);
    }
  });
});

describe('a narrow front', () => {
  it('leaves the side walls their windows', () => {
    const g = sceneToObject(THREE, scene({ buildings: [block({ footprint: [{ x: 0, y: 0 }, { x: 1.5, y: 0 }, { x: 1.5, y: 10 }, { x: 0, y: 10 }], doors: [] })] }));
    const side = quads(meshes(g).find((m) => m.userData.kind === 'building')!).filter((q) => q.p.every((p) => Math.abs(p.x - 1.5) < 1e-6));
    expect(side.some((q) => q.mat.map?.userData.windows)).toBe(true);
  });
});

describe('the pixels', () => {
  type Data = { data: Uint8Array };
  const bytesOf = (m: THREE.Material): Uint8Array => ((m as THREE.MeshLambertMaterial).map!.image as unknown as Data).data;

  it('are drawn once and kept for the page: a second opening redraws nothing, and the GPU textures still go', () => {
    const open = () => {
      const kit = makeKit(THREE);
      const g = sceneToObject(THREE, builtFrom, kit);
      const map = (part(g, 'carriageway')!.material as THREE.MeshLambertMaterial).map!;
      disposeObject(g);
      return { d: (map.image as unknown as Data).data, map, kit };
    };
    const a = open(), b = open();
    expect(b.d).toBe(a.d);
    let freed = 0;
    a.map.addEventListener('dispose', () => freed++);
    a.kit.dispose();
    b.kit.dispose();
    expect(freed).toBe(1);
    const c = open();
    expect(c.map).not.toBe(a.map);
    expect(c.d).toBe(a.d);
    c.kit.dispose();
  });

  it('are kept up to 10 MB, the ones used longest ago let go first', () => {
    const kit = makeKit(THREE), hold = kit.hold();
    // every window there is: three surfaces at six widths and five heights, a quarter of a megabyte each
    const all = (['brick', 'stone', 'render'] as const).flatMap((s) => [2, 2.5, 3, 3.75, 5, 6.5].flatMap((w) => [3, 3.5, 4.2, 5, 11].map((h) => [s, w, h] as const)));
    const first = all.map(([s, w, h]) => bytesOf(hold.windows(s, '#a35c45', w, h)));
    kit.dispose();
    expect(keptPixels()).toBeLessThanOrEqual(10 * 1024 * 1024);
    expect(keptPixels()).toBeGreaterThan(8 * 1024 * 1024);
    const again = makeKit(THREE), h2 = again.hold();
    const [ls, lw, lh] = all[all.length - 1], [fs, fw, fh] = all[0];
    expect(bytesOf(h2.windows(ls, '#a35c45', lw, lh))).toBe(first[all.length - 1]);
    const redrawn = bytesOf(h2.windows(fs, '#a35c45', fw, fh));
    expect(redrawn).not.toBe(first[0]);
    expect(redrawn).toEqual(first[0]);
    again.dispose();
  }, 60_000);
});

describe('sky', () => {
  it('goes from #5b92cb overhead to the fog colour at the horizon, unfogged', () => {
    const sky = makeSky(THREE, '#a9c4d8');
    const mat = sky.material as THREE.MeshBasicMaterial;
    expect(mat.fog).toBe(false);
    expect(mat.vertexColors).toBe(true);
    expect(mat.depthWrite).toBe(false);
    const pos = sky.geometry.getAttribute('position'), col = sky.geometry.getAttribute('color');
    const top = new THREE.Color('#5b92cb'), low = new THREE.Color('#a9c4d8');
    for (let i = 0; i < pos.count; i++) {
      const c = new THREE.Color(col.getX(i), col.getY(i), col.getZ(i));
      const r = Math.hypot(pos.getX(i), pos.getY(i), pos.getZ(i));
      expect(r).toBeGreaterThan(360); // beyond everything in the scene
      expect(r).toBeLessThan(420); // inside the camera's far plane
      const want = pos.getY(i) > r - 0.01 ? top : pos.getY(i) <= 0.01 ? low : null;
      if (want) for (const k of ['r', 'g', 'b'] as const) expect(c[k]).toBeCloseTo(want[k], 5);
    }
  });
});
