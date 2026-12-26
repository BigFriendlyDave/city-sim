import { beforeAll, describe, expect, it } from 'vitest';
import { bbox, dist, pointAtChainage, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { SpatialGrid } from '../../src/core/spatial';
import { generateCity } from '../../src/gen/city';
import { heightAt } from '../../src/gen/terrain';
import type { City, OpenSpace, Plot } from '../../src/model/types';
import { offsetLine } from '../../src/street/offset';
import { lookOf } from '../../src/street/looks';
import { buildScene, standOf } from '../../src/street/scene';
import type { Scene, SceneFence, SceneTree } from '../../src/street/types';
import { viewpointAt } from '../../src/street/walk';

const PAVEMENT = { motorway: 0, main: 2.5, local: 2, lane: 1.2, footpath: 0 } as const;
const HOUSES = ['terrace', 'semi', 'detached', 'villa'];

interface Case { seed: number; city: City; scenes: Scene[] }
const cases: Case[] = [];

interface Index { plots: SpatialGrid<Plot>; roads: SpatialGrid<City['roads']['edges'][number]>; byId: Map<string, Plot> }
const indexes = new Map<City, Index>();
function indexOf(city: City): Index {
  let ix = indexes.get(city);
  if (ix) return ix;
  const plots = new SpatialGrid<Plot>(city.size, 100);
  const byId = new Map<string, Plot>();
  for (const p of city.plots) {
    byId.set(p.id, p);
    if (p.type !== 'gap_site' && p.type !== 'car_park') plots.insert(p, bbox(p.footprint));
  }
  const roads = new SpatialGrid<City['roads']['edges'][number]>(city.size, 100);
  for (const e of city.roads.edges) roads.insert(e, bbox(e.pts));
  ix = { plots, roads, byId };
  indexes.set(city, ix);
  return ix;
}
const around = (p: Vec2, r: number) => ({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r });
const nearPolygon = (p: Vec2, poly: Vec2[]): number => (pointInPolygon(p, poly) ? 0 : projectToPolyline([...poly, poly[0]], p).dist);
const edgeDist = (p: Vec2, poly: Vec2[]): number => projectToPolyline([...poly, poly[0]], p).dist;

/** How far p is from the nearest road or path with its pavement, track, and building (other than `not`). */
function clearances(city: City, p: Vec2): { road: number; track: number; building: number; water: number } {
  const ix = indexOf(city);
  let road = Infinity, track = Infinity, building = Infinity, water = Infinity;
  for (const e of ix.roads.query(around(p, 40))) road = Math.min(road, projectToPolyline(e.pts, p).dist - e.width / 2 - PAVEMENT[e.cls]);
  for (const e of city.rail.edges) if (!e.tunnel && nearBox(e.pts, p, 10)) track = Math.min(track, projectToPolyline(e.pts, p).dist - 1.2);
  for (const r of city.transit?.routes ?? []) if (r.mode === 'tram') track = Math.min(track, projectToPolyline(r.track, p).dist - 0.7);
  for (const pl of ix.plots.query(around(p, 10))) building = Math.min(building, nearPolygon(p, pl.footprint));
  for (const w of city.water) if (nearBox(w.polygon, p, 10)) water = Math.min(water, nearPolygon(p, w.polygon));
  return { road, track, building, water };
}
const boxes = new WeakMap<Vec2[], ReturnType<typeof bbox>>();
function nearBox(pts: Vec2[], p: Vec2, r: number): boolean {
  let b = boxes.get(pts);
  if (!b) { b = bbox(pts); boxes.set(pts, b); }
  return p.x >= b.minX - r && p.x <= b.maxX + r && p.y >= b.minY - r && p.y <= b.maxY + r;
}

/** The ground as drawn at p: the mesh of the 10 m world grid, and never under the true ground. */
function drawn(city: City, p: Vec2): number {
  const i = Math.floor(p.x / 10), j = Math.floor(p.y / 10);
  const h = (a: number, b: number): number => Math.fround(heightAt(city.terrain, a * 10, b * 10));
  const z00 = h(i, j), z10 = h(i + 1, j), z01 = h(i, j + 1), z11 = h(i + 1, j + 1);
  const u = p.x / 10 - i, v = p.y / 10 - j;
  const tri = u >= v ? z00 + u * (z10 - z00) + v * (z11 - z10) : z00 + u * (z11 - z01) + v * (z01 - z00);
  const bil = z00 + u * (z10 - z00) + v * (z01 - z00) + u * v * (z11 - z10 - z01 + z00);
  return Math.max(tri, bil, heightAt(city.terrain, p.x, p.y));
}

/** Points every `step` metres along a fence, its ends included. */
function along(pts: Vec2[], step = 0.1): Vec2[] {
  const out: Vec2[] = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let k = 1; k <= n; k++) out.push({ x: a.x + ((b.x - a.x) * k) / n, y: a.y + ((b.y - a.y) * k) / n });
  }
  return out;
}

/** The road of the plot's street beside it, the fence line's distance from the street line, and the front gap. */
function frontage(city: City, plot: Plot): { line: Vec2[]; reach: number; gap: number } {
  const st = city.streets.find((s) => s.id === plot.streetId)!;
  const mid = pointAtChainage(st.line, (plot.s0 + plot.s1) / 2).pt;
  const edges = st.edgeIds.map((id) => edgeById(city).get(id)!);
  const e = edges.reduce((a, b) => (projectToPolyline(b.pts, mid).dist < projectToPolyline(a.pts, mid).dist ? b : a));
  const reach = e.width / 2 + PAVEMENT[e.cls];
  const front = { x: (plot.footprint[0].x + plot.footprint[1].x) / 2, y: (plot.footprint[0].y + plot.footprint[1].y) / 2 };
  return { line: st.line, reach, gap: projectToPolyline(st.line, front).dist - reach };
}
const edgeMaps = new WeakMap<City, Map<number, City['roads']['edges'][number]>>();
function edgeById(city: City) {
  let m = edgeMaps.get(city);
  if (!m) { m = new Map(city.roads.edges.map((e) => [e.id, e])); edgeMaps.set(city, m); }
  return m;
}

const mean = (poly: Vec2[]): Vec2 => ({ x: poly.reduce((s, p) => s + p.x, 0) / poly.length, y: poly.reduce((s, p) => s + p.y, 0) / poly.length });

beforeAll(() => {
  for (const seed of [1, 1211232]) {
    const city = generateCity(seed, { size: 15000 });
    const at: Vec2[] = [];
    // streets all over the city, then parks and playing fields
    for (let k = 0; k < 14; k++) at.push(city.plots[Math.floor((city.plots.length * (k + 0.5)) / 14)].footprint[0]);
    for (const kind of ['park', 'playing_field'] as const) {
      const spaces = city.openSpaces.filter((o) => o.kind === kind);
      for (let k = 0; k < 8; k++) at.push(mean(spaces[Math.floor((spaces.length * (k + 0.5)) / 8)].polygon));
    }
    const scenes: Scene[] = [];
    for (const p of at) {
      const v = viewpointAt(city, p, 400);
      if (v) scenes.push(buildScene(city, v));
    }
    cases.push({ seed, city, scenes });
  }
}, 300_000);

const fencesOf = (s: Scene): Map<string, SceneFence[]> => {
  const m = new Map<string, SceneFence[]>();
  for (const f of s.fences) m.set(f.plotId, [...(m.get(f.plotId) ?? []), f]);
  return m;
};

describe('trees', () => {
  it('stand only in parks, cemeteries and round the edges of playing fields', () => {
    let parks = 0, fields = 0;
    for (const { city, scenes } of cases) for (const s of scenes) for (const t of s.trees) {
      const park = city.openSpaces.some((o) => o.kind !== 'playing_field' && nearBox(o.polygon, t.at, 0) && pointInPolygon(t.at, o.polygon));
      const field = city.openSpaces.some((o) => o.kind === 'playing_field' && nearBox(o.polygon, t.at, 8) && edgeDist(t.at, o.polygon) <= 8);
      expect(park || field, `${t.at.x},${t.at.y}`).toBe(true);
      if (park) parks++; else fields++;
    }
    expect(parks).toBeGreaterThan(200);
    expect(fields).toBeGreaterThan(50);
  }, 60_000);

  it('are 6 m apart, 5 to 11 m tall, in three tones, on the drawn ground', () => {
    const tones = new Set<number>();
    for (const { city, scenes } of cases) for (const s of scenes) {
      for (const [i, t] of s.trees.entries()) {
        for (let j = 0; j < i; j++) expect(dist(t.at, s.trees[j].at)).toBeGreaterThanOrEqual(6);
        expect(t.height).toBeGreaterThanOrEqual(5);
        expect(t.height).toBeLessThanOrEqual(11);
        expect(Math.abs(t.z - drawn(city, t.at))).toBeLessThan(1e-6);
        tones.add(t.tone);
      }
    }
    expect([...tones].sort()).toEqual([0, 1, 2]);
  }, 60_000);

  it('keep 2 m clear of buildings, water, tracks, roads with their pavements and fences, and 3 m of station doorways', () => {
    const doorways = new Map<City, Vec2[]>();
    let n = 0;
    for (const { city, scenes } of cases) {
      let doors = doorways.get(city);
      if (!doors) { doors = city.plots.filter((p) => p.entrance).map((p) => p.entrance!.door); doorways.set(city, doors); }
      expect(doors.length).toBeGreaterThan(0);
      for (const s of scenes) {
        const fences = s.fences.flatMap((f) => along(f.pts, 0.25));
        for (const t of s.trees) {
          const c = clearances(city, t.at);
          expect(c.road).toBeGreaterThanOrEqual(2);
          expect(c.track).toBeGreaterThanOrEqual(2);
          expect(c.building).toBeGreaterThanOrEqual(2);
          expect(c.water).toBeGreaterThanOrEqual(2);
          for (const d of doors) expect(dist(d, t.at)).toBeGreaterThanOrEqual(3);
          for (const q of fences) if (Math.abs(q.x - t.at.x) < 2.5) expect(dist(q, t.at)).toBeGreaterThanOrEqual(2);
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(500);
  }, 120_000);

  it('grow on a cemetery, only near the edge of a playing field, and nowhere without open space', () => {
    const { city, scenes } = cases[0];
    // a park big enough to have trees in its middle, made something else (neither test city has a cemetery)
    const park = city.openSpaces.filter((o) => o.kind === 'park').find((o) => scenes.some((s) => s.trees.filter((t) => pointInPolygon(t.at, o.polygon) && edgeDist(t.at, o.polygon) > 10).length > 5))!;
    expect(park).toBeDefined();
    const at = { pos: mean(park.polygon) };
    const as = (openSpaces: OpenSpace[]): SceneTree[] => buildScene({ ...city, openSpaces }, at).trees;
    expect(as([])).toEqual([]);
    const cemetery = as([{ id: 'c', kind: 'cemetery', polygon: park.polygon }]);
    expect(cemetery.length).toBeGreaterThan(5);
    expect(cemetery.every((t) => pointInPolygon(t.at, park.polygon))).toBe(true);
    const field = as([{ id: 'f', kind: 'playing_field', polygon: park.polygon }]);
    expect(field.length).toBeGreaterThan(0);
    expect(field.length).toBeLessThan(cemetery.length);
    expect(field.every((t) => edgeDist(t.at, park.polygon) <= 8)).toBe(true);
  }, 120_000);

  it('number at most 250 in a scene, the nearest kept', () => {
    let full = 0;
    for (const { city, scenes } of cases) for (const s of scenes) {
      expect(s.trees.length).toBeLessThanOrEqual(250);
      if (s.trees.length < 250 || full >= 3) continue;
      full++;
      const far = Math.max(...s.trees.map((t) => dist(t.at, s.centre)));
      // a scene that reaches no further than the furthest tree kept holds exactly the same trees
      const small = buildScene(city, { pos: s.centre }, far);
      expect(small.trees).toEqual(s.trees);
    }
    expect(full).toBe(3);
  }, 60_000);
});

describe('fences', () => {
  it('stand in front of terraces, semis, detached houses and villas set back from the pavement, a wall only under 2.5 m', () => {
    const seen = new Set<string>();
    for (const { city, scenes } of cases) for (const s of scenes) for (const f of s.fences) {
      const plot = indexOf(city).byId.get(f.plotId)!;
      expect(HOUSES).toContain(plot.type);
      const { line, reach, gap } = frontage(city, plot);
      expect(gap).toBeGreaterThanOrEqual(1);
      if (gap < 2.5) expect(f.kind).toBe('wall');
      seen.add(f.kind);
      // 0.4 m behind the pavement, following the bends (further out only at the mitre of a bend)
      for (const q of along(f.pts, 0.5)) {
        const d = projectToPolyline(line, q).dist - reach;
        expect(d).toBeGreaterThanOrEqual(0.29);
        const atBend = line.slice(1, -1).some((v) => dist(v, q) < 2 * (reach + 0.4));
        expect(d).toBeLessThanOrEqual(atBend ? reach + 0.8 : 0.41);
      }
    }
    expect([...seen].sort()).toEqual(['hedge', 'wall']);
  }, 60_000);

  it('are there for most houses, mostly of one kind along a street', () => {
    const all: Record<string, number> = {}, fenced: Record<string, number> = {};
    let same = 0, kinds = 0;
    for (const { city, scenes } of cases) {
      const counted = new Set<string>();
      const streets = new Map<string, { hedge: number; wall: number }>();
      for (const s of scenes) {
        const has = fencesOf(s);
        for (const b of s.buildings) {
          const plot = indexOf(city).byId.get(b.plotId)!;
          if (!HOUSES.includes(plot.type) || counted.has(plot.id)) continue;
          counted.add(plot.id);
          all[plot.type] = (all[plot.type] ?? 0) + 1;
          const f = has.get(plot.id);
          if (!f) continue;
          fenced[plot.type] = (fenced[plot.type] ?? 0) + 1;
          if (frontage(city, plot).gap < 2.5) continue;
          const t = streets.get(plot.streetId) ?? { hedge: 0, wall: 0 };
          t[f[0].kind]++;
          streets.set(plot.streetId, t);
        }
      }
      for (const t of streets.values()) { same += Math.max(t.hedge, t.wall); kinds += t.hedge + t.wall; }
    }
    const share = Object.fromEntries(Object.keys(all).map((k) => [k, (fenced[k] ?? 0) / all[k]]));
    expect(share.terrace).toBeGreaterThanOrEqual(0.6);
    for (const k of ['semi', 'detached', 'villa']) expect(share[k], k).toBeGreaterThanOrEqual(0.9);
    expect(same / kinds).toBeGreaterThan(0.72);
    expect(same / kinds).toBeLessThan(0.93);
  }, 60_000);

  it('seldom leave a terrace with a fence between two that have none', () => {
    let fenced = 0, lone = 0;
    for (const { city, scenes } of cases) {
      // the terraces down each side of each street, in order
      const rows = new Map<string, Plot[]>();
      for (const p of city.plots) {
        const k = `${p.streetId}|${p.side}`;
        const l = rows.get(k);
        if (l) l.push(p); else rows.set(k, [p]);
      }
      for (const l of rows.values()) l.sort((a, b) => a.s0 - b.s0);
      const counted = new Set<string>();
      for (const s of scenes) {
        const has = fencesOf(s);
        const seen = new Set(s.buildings.map((b) => b.plotId));
        for (const b of s.buildings) {
          const plot = indexOf(city).byId.get(b.plotId)!;
          if (plot.type !== 'terrace' || !has.has(plot.id) || counted.has(plot.id)) continue;
          const row = rows.get(`${plot.streetId}|${plot.side}`)!, i = row.indexOf(plot);
          const beside = [row[i - 1], row[i + 1]];
          if (!beside.every((q) => q && seen.has(q.id))) continue;
          counted.add(plot.id);
          fenced++;
          if (beside.every((q) => !has.has(q.id))) lone++;
        }
      }
    }
    expect(fenced).toBeGreaterThan(300);
    expect(lone / fenced).toBeLessThan(0.05);
  }, 60_000);

  it('never block the doorway of a building that has no fence of its own', () => {
    let doors = 0, near = 0;
    for (const { city, scenes } of cases) for (const s of scenes) {
      const points = new SpatialGrid<Vec2>(city.size, 20);
      for (const f of s.fences) for (const q of along(f.pts, 0.1)) points.insert(q, { minX: q.x, minY: q.y, maxX: q.x, maxY: q.y });
      for (const b of s.buildings) {
        const type = indexOf(city).byId.get(b.plotId)!.type;
        if (HOUSES.includes(type)) continue;
        const F = b.footprint, l = dist(F[0], F[1]);
        let nx = (F[1].y - F[0].y) / l, ny = -(F[1].x - F[0].x) / l;
        const c = mean(F);
        if (nx * (F[0].x - c.x) + ny * (F[0].y - c.y) < 0) { nx = -nx; ny = -ny; }
        // every door, and a station's way in: 4 m out of it, 1.4 m wide
        for (const at of [...b.doors.map((d) => d.at), ...(b.entrance ? [b.entrance.at] : [])]) {
          const way = [at, { x: at.x + nx * 4, y: at.y + ny * 4 }];
          for (const q of points.query(around(at, 6))) {
            const d = projectToPolyline(way, q).dist;
            expect(d, `${type} ${b.plotId}`).toBeGreaterThanOrEqual(0.69);
            if (d < 6) near++;
          }
          doors++;
        }
      }
    }
    expect(doors).toBeGreaterThan(1000);
    expect(near).toBeGreaterThan(300);
  }, 120_000);

  it('keep 0.3 m clear of every road, track and building', () => {
    let n = 0;
    for (const { city, scenes } of cases) for (const s of scenes.slice(0, 16)) for (const f of s.fences) for (const q of along(f.pts, 0.25)) {
      const c = clearances(city, q);
      expect(c.road).toBeGreaterThanOrEqual(0.3);
      expect(c.track).toBeGreaterThanOrEqual(0.3);
      expect(c.building).toBeGreaterThanOrEqual(0.3);
      n++;
    }
    expect(n).toBeGreaterThan(5000);
  }, 120_000);

  it('leave a gap of 1.4 m or more at every door, centred on it, and never stand on steps', () => {
    let gates = 0, both = 0, centred = 0, stepped = 0;
    // steps are few on houses: add small scenes around houses that have them
    const stepScenes = cases.map(({ city }) => {
      const out: Scene[] = [];
      for (let k = 0; k < city.plots.length && out.length < 40; k += 37) {
        const p = city.plots[k];
        if (HOUSES.includes(p.type) && standOf(city, p, lookOf(city, p)!).steps.length) out.push(buildScene(city, { pos: p.footprint[0] }, 30));
      }
      return { city, scenes: out };
    });
    for (const { city, scenes } of [...cases, ...stepScenes]) for (const s of scenes) {
      const has = fencesOf(s);
      const points = new SpatialGrid<Vec2>(city.size, 20);
      for (const f of s.fences) for (const q of along(f.pts, 0.05)) points.insert(q, { minX: q.x, minY: q.y, maxX: q.x, maxY: q.y });
      for (const b of s.buildings) {
        const plot = indexOf(city).byId.get(b.plotId)!;
        const mine = has.get(b.plotId);
        for (const st of b.steps) {
          const F = b.footprint;
          const l = dist(F[0], F[1]), ux = (F[1].x - F[0].x) / l, uy = (F[1].y - F[0].y) / l;
          let nx = uy, ny = -ux;
          const c = mean(F);
          if (nx * (F[0].x - c.x) + ny * (F[0].y - c.y) < 0) { nx = -nx; ny = -ny; }
          for (const q of points.query(around(st.at, 6))) {
            const u = (q.x - st.at.x) * ux + (q.y - st.at.y) * uy, v = (q.x - st.at.x) * nx + (q.y - st.at.y) * ny;
            expect(Math.abs(u) <= st.width / 2 + 0.1 && v >= 0 && v <= st.count * st.tread + 0.1, `${b.plotId}`).toBe(false);
          }
          stepped++;
        }
        if (!mine) continue;
        const { line, reach } = frontage(city, plot);
        const { into, out } = offsetLine(line, -plot.side * (reach + 0.4));
        const beside = into.flatMap((p, i) => [p, out[i]]);
        for (const d of b.doors) {
          const g = pointAtChainage(beside, projectToPolyline(beside, d.at).s).pt;
          const near = points.query(around(g, 3)).map((q) => ({ d: dist(q, g), side: Math.sign((q.x - g.x) * (b.footprint[1].x - b.footprint[0].x) + (q.y - g.y) * (b.footprint[1].y - b.footprint[0].y)) }));
          for (const q of near) expect(q.d, `${b.plotId}`).toBeGreaterThanOrEqual(0.69);
          gates++;
          const end = (side: number): number => Math.min(Infinity, ...near.filter((q) => q.side === side).map((q) => q.d));
          const lo = end(-1), hi = end(1);
          if (lo < 1.2 && hi < 1.2) { both++; if (Math.abs(lo - hi) < 0.2) centred++; }
        }
      }
    }
    expect(gates).toBeGreaterThan(300);
    expect(stepped).toBeGreaterThan(100);
    expect(both).toBeGreaterThan(gates * 0.6);
    expect(centred).toBeGreaterThan(both * 0.95);
  }, 120_000);

  it('meet their neighbours without overlapping them, on the drawn ground', () => {
    let points = 0;
    for (const { city, scenes } of cases) for (const s of scenes.slice(0, 16)) {
      // cells as small as what is looked for, or each point is compared with thousands
      const grid = new Map<string, { q: Vec2; f: number; inner: boolean }[]>();
      const cell = (v: number): number => Math.floor(v / 0.2);
      const all: { q: Vec2; f: number; inner: boolean }[] = [];
      for (const [i, f] of s.fences.entries()) {
        expect(f.pts.length).toBeGreaterThanOrEqual(2);
        expect(f.z.length).toBe(f.pts.length);
        for (const [k, p] of f.pts.entries()) expect(Math.abs(f.z[k] - drawn(city, p))).toBeLessThan(1e-6);
        for (let k = 1; k < f.pts.length; k++) expect(dist(f.pts[k - 1], f.pts[k])).toBeLessThanOrEqual(2);
        for (const q of along(f.pts, 0.1)) {
          const e = { q, f: i, inner: dist(q, f.pts[0]) > 0.6 && dist(q, f.pts[f.pts.length - 1]) > 0.6 };
          all.push(e);
          const key = `${cell(q.x)},${cell(q.y)}`, l = grid.get(key);
          if (l) l.push(e); else grid.set(key, [e]);
        }
      }
      for (const a of all) {
        if (!a.inner) continue;
        points++;
        for (const i of [-1, 0, 1]) for (const j of [-1, 0, 1]) for (const b of grid.get(`${cell(a.q.x) + i},${cell(a.q.y) + j}`) ?? []) {
          if (b.f !== a.f) expect(dist(a.q, b.q), `${s.fences[a.f].plotId} / ${s.fences[b.f].plotId}`).toBeGreaterThan(0.2);
        }
      }
    }
    expect(points).toBeGreaterThan(5000);
  }, 120_000);
});

describe('from any viewpoint', () => {
  it('a tree or a fence is the same from 60 m away, and in a fresh city object', () => {
    let trees = 0, fences = 0;
    for (const { city, scenes } of cases) for (const s of scenes.slice(10, 22)) {
      const other = buildScene({ ...city }, { pos: { x: s.centre.x + 48, y: s.centre.y + 36 } });
      const key = (t: SceneTree): string => `${t.at.x}|${t.at.y}`;
      const by = new Map(other.trees.map((t) => [key(t), t]));
      for (const t of s.trees) {
        const u = by.get(key(t));
        // a tree may be beyond the other scene, or past its 250
        if (!u) continue;
        expect(u).toEqual(t);
        trees++;
      }
      const theirs = fencesOf(other);
      for (const [id, list] of fencesOf(s)) {
        const u = theirs.get(id);
        if (!u) continue;
        expect(u).toEqual(list);
        fences++;
      }
    }
    expect(trees).toBeGreaterThan(200);
    expect(fences).toBeGreaterThan(200);
  }, 120_000);
});
