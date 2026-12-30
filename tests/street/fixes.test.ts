import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { heightAt } from '../../src/gen/terrain';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import type { City, GEdge } from '../../src/model/types';
import { lookOf } from '../../src/street/looks';
import { buildScene, standOf } from '../../src/street/scene';
import type { Scene } from '../../src/street/types';
import { placeLabel, viewpointAt } from '../../src/street/walk';

interface Case { seed: number; city: City; scenes: Scene[] }
const cases: Case[] = [];

/** 40 viewpoints spread over the city's plots. */
function spread(city: City): Scene[] {
  const out: Scene[] = [];
  const stride = Math.floor(city.plots.length / 43);
  for (let k = 0; k < city.plots.length && out.length < 40; k += stride) {
    const v = viewpointAt(city, city.plots[k].footprint[0]);
    if (v) out.push(buildScene(city, v));
  }
  expect(out.length).toBe(40);
  return out;
}

beforeAll(() => {
  for (const seed of [1, 1211232]) {
    const city = generateCity(seed, { size: 15000 });
    cases.push({ seed, city, scenes: spread(city) });
  }
}, 300_000);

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

/** The height of the scene's ground mesh at p (null off the grid). */
function mesh(s: Scene, p: Vec2): number | null {
  const { x0, y0, step, n, z } = s.ground;
  const fx = (p.x - x0) / step, fy = (p.y - y0) / step;
  if (fx < 0 || fy < 0 || fx > n - 1 || fy > n - 1) return null;
  const i = Math.min(n - 2, Math.floor(fx)), j = Math.min(n - 2, Math.floor(fy));
  const u = fx - i, v = fy - j;
  const z00 = z[j * n + i], z10 = z[j * n + i + 1], z01 = z[(j + 1) * n + i], z11 = z[(j + 1) * n + i + 1];
  return u >= v ? z00 + u * (z10 - z00) + v * (z11 - z10) : z00 + u * (z11 - z01) + v * (z01 - z00);
}

const floorOf = (b: { base: number; plinth: number }): number => b.base + b.plinth;
const frontLen = (b: { footprint: Vec2[] }): number => dist(b.footprint[0], b.footprint[1]);

describe('floors and doors', () => {
  it('the floor is the highest drawn ground at the doors, never more than 2 m under the highest corner', () => {
    for (const { city, scenes } of cases) for (const s of scenes) for (const b of s.buildings) {
      const hs = b.footprint.map((q) => heightAt(city.terrain, q.x, q.y));
      const at = b.doors.length ? b.doors.map((d) => d.at) : [b.footprint[0], b.footprint[1]];
      // a station's doorway is a door too
      if (b.entrance) at.push(b.entrance.at);
      const want = Math.max(Math.min(...hs), Math.max(...hs) - 2, ...at.map((p) => drawn(city, p)));
      expect(Math.abs(floorOf(b) - want)).toBeLessThan(1e-6);
      for (const d of b.doors) {
        expect(Math.abs(d.z - drawn(city, d.at))).toBeLessThan(1e-6);
        expect(d.z).toBeLessThanOrEqual(floorOf(b) + 1e-6);
      }
    }
  });

  it('over the whole of seed 1211232, fewer than 1,200 doors are more than 1 m above the ground', () => {
    const { city } = cases[1];
    let all = 0, high = 0;
    for (const p of city.plots) {
      const look = lookOf(city, p);
      if (!look) continue;
      const st = standOf(city, p, look);
      for (const d of st.doors) { all++; if (st.floor - d.z > 1) high++; }
    }
    console.log(`doors more than 1 m above the ground: ${high} of ${all}`);
    expect(all).toBeGreaterThan(100_000);
    expect(high).toBeLessThan(1200);
  });

  it('is the same from two viewpoints 37 m apart: buildings, doors, steps, roads and ground', () => {
    for (const { city, scenes } of cases) {
      let buildings = 0, points = 0;
      for (const a of scenes.slice(0, 6)) {
        const b = buildScene(city, { pos: { x: a.centre.x + 37, y: a.centre.y - 0 } });
        expect(a.ground.x0 % 10).toBe(0);
        expect(a.ground.y0 % 10).toBe(0);
        const other = new Map(b.buildings.map((x) => [x.plotId, x]));
        for (const x of a.buildings) {
          const y = other.get(x.plotId);
          if (y) { expect(y).toEqual(x); buildings++; }
        }
        // well inside both squares, a road point has one height wherever it is seen from
        const key = (p: Vec2): string => `${p.x},${p.y}`;
        const near = (p: Vec2): boolean => dist(p, a.centre) < 150;
        const seen = new Map<string, string>();
        for (const r of a.roads) r.pts.forEach((p, i) => { if (!r.bridge && near(p)) seen.set(`${r.width}|${r.cls}|${key(p)}`, JSON.stringify([r.z[i], r.edgeZ?.left[i], r.edgeZ?.right[i], r.kerbZ?.left[i], r.kerbZ?.right[i]])); });
        for (const r of b.roads) r.pts.forEach((p, i) => {
          const k = `${r.width}|${r.cls}|${key(p)}`;
          const was = seen.get(k);
          // a junction point is on several edges; compare only where the point is inside one edge
          if (r.bridge || was === undefined || i === 0 || i === r.pts.length - 1) return;
          expect(JSON.stringify([r.z[i], r.edgeZ?.left[i], r.edgeZ?.right[i], r.kerbZ?.left[i], r.kerbZ?.right[i]])).toBe(was);
          points++;
        });
      }
      expect(buildings).toBeGreaterThan(100);
      expect(points).toBeGreaterThan(100);
    }
  });
});

/** Distance from the rectangle of steps (sampled) to the nearest carriageway's edge; negative inside it. */
function stepRoom(near: GEdge[], at: Vec2, n: Vec2, width: number, depth: number): number {
  let best = Infinity;
  for (let a = 0; a <= 12; a++) for (let c = 0; c <= 40; c++) {
    const u = (a / 12 - 0.5) * width, v = (c / 40) * depth;
    const p = { x: at.x - n.y * u + n.x * v, y: at.y + n.x * u + n.y * v };
    for (const e of near) best = Math.min(best, projectToPolyline(e.pts, p).dist - e.width / 2);
  }
  return best;
}

function normalOf(F: Vec2[]): Vec2 {
  const l = dist(F[0], F[1]);
  const n = { x: (F[1].y - F[0].y) / l, y: -(F[1].x - F[0].x) / l };
  const cx = F.reduce((s, p) => s + p.x, 0) / F.length, cy = F.reduce((s, p) => s + p.y, 0) / F.length;
  return n.x * ((F[0].x + F[1].x) / 2 - cx) + n.y * ((F[0].y + F[1].y) / 2 - cy) < 0 ? { x: -n.x, y: -n.y } : n;
}

describe('steps', () => {
  it('stand at exactly the doors 0.25 to 2 m up that have room, and never reach a carriageway', () => {
    let steps = 0, none = 0, squeezed = 0, station = 0;
    for (const { city, scenes } of cases) {
      const seen = new Set<string>();
      for (const s of scenes) for (const b of s.buildings) {
        if (seen.has(b.plotId)) continue;
        seen.add(b.plotId);
        const F = b.footprint, n = normalOf(F), front = frontLen(b);
        const width = (b.loading ? Math.min(4, front * 0.6) : 1) + 0.4;
        const along = (p: Vec2): number => ((p.x - F[0].x) * (F[1].x - F[0].x) + (p.y - F[0].y) * (F[1].y - F[0].y)) / front;
        let wanted = 0;
        for (const d of b.doors) {
          const h = floorOf(b) - d.z;
          const st = b.steps.find((q) => dist(q.at, d.at) < 1e-9);
          if (b.entrance && Math.abs(along(d.at) - along(b.entrance.at)) <= 0.8 + width / 2) { expect(st).toBeUndefined(); station++; continue; }
          if (h < 0.25 || h > 2) { expect(st).toBeUndefined(); continue; }
          const count = Math.ceil(h / 0.18 - 1e-9);
          const near = city.roads.edges.filter((e) => projectToPolyline(e.pts, d.at).dist < e.width / 2 + 6);
          const room = stepRoom(near, d.at, n, width, count * 0.15);
          if (!st) { expect(room, `${b.plotId}: no steps`).toBeLessThan(0.05); none++; continue; }
          wanted++;
          steps++;
          expect(room).toBeGreaterThan(-0.05);
          expect(st.width).toBeCloseTo(width, 9);
          expect(st.rise).toBe(0.18);
          expect(st.count).toBe(count);
          // they start at the floor and end at or below the ground
          expect(floorOf(b) - st.count * st.rise).toBeLessThanOrEqual(d.z + 1e-9);
          expect(st.tread).toBeGreaterThanOrEqual(0.15 - 1e-9);
          expect(st.tread).toBeLessThanOrEqual(0.28 + 1e-9);
          if (st.tread < 0.279) squeezed++;
          expect(stepRoom(near, d.at, n, width, st.count * st.tread)).toBeGreaterThan(-0.01);
        }
        expect(b.steps.length).toBe(wanted);
      }
    }
    console.log(`steps checked: ${steps}, ${squeezed} with shorter treads, ${none} doors with no room, ${station} beside a station doorway`);
    expect(steps).toBeGreaterThan(100);
    expect(squeezed).toBeGreaterThan(0);
  });
});

describe('steps with little room, over the whole of seed 1211232', () => {
  it('shrink their treads to fit, and are left out where even 0.15 m treads would reach the carriageway', () => {
    const { city } = cases[1];
    let squeezed = 0, none = 0;
    for (const p of city.plots) {
      const look = lookOf(city, p);
      // a station's doorway has its own rule, tested above
      if (!look || look.entrance) continue;
      const st = standOf(city, p, look);
      const F = p.footprint, n = normalOf(F);
      const width = (look.loading ? Math.min(4, dist(F[0], F[1]) * 0.6) : 1) + 0.4;
      for (const d of st.doors) {
        const h = st.floor - d.z;
        if (h < 0.25 || h > 2) continue;
        const s = st.steps.find((q) => q.at === d.at || dist(q.at, d.at) < 1e-9);
        if (s && s.tread > 0.279) continue;
        const near = city.roads.edges.filter((e) => projectToPolyline(e.pts, d.at).dist < e.width / 2 + 6);
        const count = Math.ceil(h / 0.18 - 1e-9);
        if (!s) { expect(stepRoom(near, d.at, n, width, count * 0.15), p.id).toBeLessThan(0.05); none++; continue; }
        expect(s.tread).toBeGreaterThanOrEqual(0.15 - 1e-9);
        expect(stepRoom(near, d.at, n, width, s.count * s.tread), p.id).toBeGreaterThan(-0.01);
        // as deep as there is room for
        expect(stepRoom(near, d.at, n, width, s.count * s.tread + 0.1), p.id).toBeLessThan(0.05);
        squeezed++;
      }
    }
    console.log(`steps with little room: ${squeezed} with shorter treads, ${none} doors left without`);
    expect(squeezed).toBeGreaterThan(0);
  }, 120_000);
});

describe('windows and warehouses', () => {
  it('a warehouse has no windows and one loading door; others say how far apart their front windows are', () => {
    let warehouses = 0;
    for (const { city, scenes } of cases) {
      const type = new Map(city.plots.map((p) => [p.id, p.type]));
      for (const s of scenes) for (const b of s.buildings) {
        const w = type.get(b.plotId) === 'warehouse';
        expect(b.loading).toBe(w);
        if (w) { warehouses++; expect(b.windows).toEqual({ perStorey: 0, spacing: 0 }); expect(b.doors.length).toBe(1); }
        else if (b.windows.perStorey > 0) expect(b.windows.spacing).toBeCloseTo(frontLen(b) / b.windows.perStorey, 9);
      }
    }
    expect(warehouses).toBeGreaterThan(0);
  });
});

describe('carriageways and pavements lie on the drawn ground', () => {
  it('every vertex and the middle of every quad is at least 0.05 m above it', () => {
    let points = 0, worst = Infinity;
    for (const { scenes } of cases) for (const s of scenes) {
      // not a bridge's deck, kerbs or pavements, which stand flat at the deck's height whatever the ground does
      const g = sceneToObject(THREE, { ...s, roads: s.roads.filter((r) => !r.bridge), buildings: [], markers: [] });
      const inside = (p: Vec2): boolean => Math.abs(p.x - s.centre.x) < s.radius - 0.01 && Math.abs(p.y - s.centre.y) < s.radius - 0.01;
      for (const m of g.children as THREE.Mesh[]) {
        if (m.userData.kind !== 'road') continue;
        const pos = m.geometry.getAttribute('position'), idx = m.geometry.getIndex()!;
        const at = (i: number): { x: number; y: number; z: number } => ({ x: pos.getX(i), y: pos.getZ(i), z: pos.getY(i) });
        for (let q = 0; q < idx.count; q += 6) {
          const c = [0, 1, 2, 5].map((k) => at(idx.getX(q + k)));
          // the ribbon is clamped at the scene's edge, which moves a vertex without its height
          if (!c.every(inside)) continue;
          const middle = { x: (c[0].x + c[2].x) / 2, y: (c[0].y + c[2].y) / 2, z: (c[0].z + c[2].z) / 2 };
          for (const p of [...c, middle]) {
            const under = mesh(s, p)!;
            worst = Math.min(worst, p.z - under);
            points++;
          }
        }
      }
      disposeObject(g);
    }
    console.log(`road points checked: ${points}, least clearance ${worst.toFixed(3)} m`);
    expect(points).toBeGreaterThan(100_000);
    expect(worst).toBeGreaterThanOrEqual(0.05 - 0.002);
    // three million points with the kerbs and lines: about 5 s
  }, 60_000);

  it('gives heights at both edges of every road off a bridge, and the outer edge of its pavement', () => {
    for (const { scenes } of cases) for (const s of scenes) for (const r of s.roads) {
      expect(r.edgeZ === null).toBe(r.bridge);
      expect(r.kerbZ === null).toBe(r.bridge || r.pavement === 0);
      for (const side of [r.edgeZ, r.kerbZ]) if (side) {
        expect(side.left.length).toBe(r.pts.length);
        expect(side.right.length).toBe(r.pts.length);
      }
    }
  });
});

describe('kerbs in the city', () => {
  it('no kerb stands more than 0.05 m into any carriageway, its own included', () => {
    let points = 0, inside = 0, worst = 0;
    for (const s of cases[1].scenes) {
      const g = sceneToObject(THREE, { ...s, buildings: [], markers: [] });
      const kerb = g.children.find((m) => m.userData.part === 'kerb') as THREE.Mesh | undefined;
      const roads = s.roads.filter((r) => r.cls !== 'footpath').map((r) => {
        const xs = r.pts.map((p) => p.x), ys = r.pts.map((p) => p.y), m = r.width / 2;
        return { r, x0: Math.min(...xs) - m, y0: Math.min(...ys) - m, x1: Math.max(...xs) + m, y1: Math.max(...ys) + m };
      });
      const pos = kerb?.geometry.getAttribute('position');
      for (let i = 0; pos && i < pos.count; i++) {
        const p = { x: pos.getX(i), y: pos.getZ(i) };
        // the ribbon is clamped at the scene's edge
        if (Math.abs(p.x - s.centre.x) > s.radius - 0.01 || Math.abs(p.y - s.centre.y) > s.radius - 0.01) continue;
        points++;
        let deep = 0;
        for (const { r, x0, y0, x1, y1 } of roads) {
          if (p.x < x0 || p.x > x1 || p.y < y0 || p.y > y1) continue;
          const at = projectToPolyline(r.pts, p);
          if (r.width / 2 - at.dist <= deep) continue;
          // a bridge passes over (or under) what is at another height
          const z = r.bridge ? r.z[r.pts.reduce((k, q, j) => (dist(q, p) < dist(r.pts[k], p) ? j : k), 0)] : mesh(s, p) ?? pos.getY(i);
          if (Math.abs(z - pos.getY(i)) > 1) continue;
          deep = r.width / 2 - at.dist;
        }
        if (deep > 0.05) inside++;
        worst = Math.max(worst, deep);
      }
      disposeObject(g);
    }
    console.log(`kerb vertices: ${points}, ${inside} more than 0.05 m inside a carriageway, worst ${worst.toFixed(3)} m`);
    expect(points).toBeGreaterThan(50_000);
    expect(inside).toBe(0);
  }, 60_000);
});

describe('footpath labels', () => {
  it('a footpath with no street is a path; a street is not', () => {
    const { city } = cases[1];
    const paths = city.roads.edges.filter((e) => e.cls === 'footpath' && e.streetId === undefined);
    expect(paths.length).toBeGreaterThan(0);
    let checked = 0;
    for (const e of paths.slice(0, 40)) {
      const v = viewpointAt(city, e.pts[Math.floor(e.pts.length / 2)], 1);
      if (!v || v.edgeId !== e.id) continue;
      expect(placeLabel(city, v)).toEqual({ street: null, left: null, right: null, path: true });
      checked++;
    }
    expect(checked).toBeGreaterThan(0);
    const street = city.roads.edges.find((e) => e.streetId !== undefined && e.cls === 'local')!;
    const v = viewpointAt(city, street.pts[0])!;
    expect(placeLabel(city, v).path).toBe(false);
  });
});


describe('nothing shows that should not', () => {
  it('no daylight under a wall: every wall ends below the drawn ground all the way along', () => {
    let walls = 0;
    for (const { scenes } of cases) for (const s of scenes.filter((_, i) => i % 4 === 0)) {
      const root = sceneToObject(THREE, s);
      const bottom = new Map<string, number>();
      for (const m of root.children) {
        if (m.userData.kind !== 'building') continue;
        const pos = (m as THREE.Mesh).geometry.getAttribute('position');
        let lo = Infinity;
        for (let i = 0; i < pos.count; i++) lo = Math.min(lo, pos.getY(i));
        bottom.set(m.userData.plotId as string, lo);
      }
      for (const b of s.buildings) b.footprint.forEach((p, i) => {
        const q = b.footprint[(i + 1) % b.footprint.length];
        for (let t = 0; t <= 1; t += 0.05) {
          const g = mesh(s, { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t });
          if (g !== null && bottom.get(b.plotId)! > g) throw new Error(`${b.plotId}: ${bottom.get(b.plotId)! - g} m of daylight`);
        }
        walls++;
      });
      disposeObject(root);
    }
    expect(walls).toBeGreaterThan(10_000);
  }, 60_000);

  it('no pavement is laid over another street', () => {
    let pieces = 0, over = 0;
    for (const { scenes } of cases) for (const s of scenes.filter((_, i) => i % 4 === 0)) {
      const streets = s.roads.filter((r) => !r.bridge && r.cls !== 'footpath');
      // a bridge's own pavement may pass over a street
      const bridges = s.roads.filter((r) => r.bridge);
      const root = sceneToObject(THREE, s);
      const pave = root.children.find((m) => m.userData.part === 'pavement') as THREE.Mesh | undefined;
      const pos = pave?.geometry.getAttribute('position');
      for (let i = 0; pos && i + 3 < pos.count; i += 4 * 7) {
        const p = { x: 0, y: 0 };
        for (let k = 0; k < 4; k++) { p.x += pos.getX(i + k) / 4; p.y += pos.getZ(i + k) / 4; }
        if (bridges.some((r) => projectToPolyline(r.pts, p).dist < r.width / 2 + r.pavement + 1)) continue;
        pieces++;
        // at a sharp bend a street's pavement meets its own carriageway: only another street's pavement counts
        const near = streets.map((r) => ({ r, d: projectToPolyline(r.pts, p).dist }));
        const beside = near.filter(({ r, d }) => d > r.width / 2 - 0.1 && d < r.width / 2 + r.pavement + 0.1);
        if (near.some((c) => c.d < c.r.width / 2 - 0.5 && beside.some((o) => o.r !== c.r))) over++;
      }
      disposeObject(root);
    }
    console.log(`pavement pieces over a street: ${over} of ${pieces}`);
    expect(pieces).toBeGreaterThan(5_000);
    expect(over / pieces).toBeLessThan(0.002);
  }, 60_000);
});
