import { describe, it, expect } from 'vitest';
import { generateTerrain, heightAt } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { sinuosity } from '../../src/gen/meander';
import { datan2 } from '../../src/core/dmath';
import { placeCentre } from '../../src/gen/centre';
import { dist, pointInPolygon, polylineLength, projectToPolyline, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { Terrain, WaterBody } from '../../src/model/types';

const SIZE = 15000;

function touches(a: Vec2[], b: Vec2[]): boolean {
  if (a.some((p) => pointInPolygon(p, b)) || b.some((p) => pointInPolygon(p, a))) return true;
  for (let i = 0; i < a.length; i++)
    for (let j = 0; j < b.length; j++)
      if (segIntersect(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  return false;
}

function check(seed: number, t: Terrain, size: number): void {
  const w = generateWater(seed, t);
  const of = (k: string): WaterBody[] => w.bodies.filter((b) => b.kind === k);

  const rivers = of('river');
  expect(rivers.length).toBe(1);
  const river = rivers[0];
  const xs = river.centreline.map((p) => p.x);
  expect(Math.min(...xs)).toBe(0);
  expect(Math.max(...xs)).toBe(size);
  expect(river.width.length).toBe(river.centreline.length);
  river.centreline.forEach((p) => {
    // the meander belt lies within the flat valley floor
    expect(Math.abs(p.y - t.riverLineY[Math.min(t.w - 1, Math.round(p.x / t.cell))])).toBeLessThanOrEqual(950);
  });
  river.centreline.forEach((p, i) => {
    if (p.x >= size / 3 && p.x <= (2 * size) / 3) {
      expect(river.width[i]).toBeGreaterThanOrEqual(100);
      expect(river.width[i]).toBeLessThanOrEqual(160);
    }
    if (p.x <= size / 4) {
      expect(river.width[i]).toBeGreaterThanOrEqual(180);
      expect(river.width[i]).toBeLessThanOrEqual(260);
    }
  });

  const tribs = of('tributary');
  expect(tribs.length).toBeGreaterThanOrEqual(1);
  expect(tribs.length).toBeLessThanOrEqual(2);
  for (const tr of tribs) {
    const first = tr.centreline[0], last = tr.centreline[tr.centreline.length - 1];
    expect(projectToPolyline(river.centreline, first).dist).toBeGreaterThanOrEqual(2000);
    const e = projectToPolyline(river.centreline, last);
    expect(e.dist).toBeLessThanOrEqual(Math.max(...river.width));
  }

  const docks = of('dock');
  expect(docks.length).toBeGreaterThanOrEqual(2);
  expect(docks.length).toBeLessThanOrEqual(4);
  for (const d of docks) {
    for (const p of d.polygon) {
      expect(p.x).toBeLessThan(0.35 * size);
      // basin lies on the north bank (the polygon corners at the mouth may sit in the river itself)
      if (!w.isWater(p.x, p.y)) expect(w.side(p)).toBe(1);
    }
    expect(touches(d.polygon, river.polygon)).toBe(true);
  }

  const canals = of('canal');
  expect(canals.length).toBe(1);
  const canal = canals[0];
  canal.width.forEach((v) => { expect(v).toBeGreaterThanOrEqual(15); expect(v).toBeLessThanOrEqual(20); });
  const meanY = canal.centreline.reduce((s, p) => s + p.y, 0) / canal.centreline.length;
  expect(meanY).toBeLessThan(0.35 * size);
  expect(polylineLength(canal.centreline)).toBeGreaterThanOrEqual(8000);
  const ends = [canal.centreline[0], canal.centreline[canal.centreline.length - 1]];
  expect(Math.min(...ends.map((p) => projectToPolyline(river.centreline, p).dist))).toBeLessThanOrEqual(50);

  // graph
  const { nodes, edges } = w.graph;
  nodes.forEach((n, i) => expect(n.id).toBe(i));
  const adj = nodes.map(() => [] as number[]);
  for (const e of edges) { adj[e.a].push(e.b); adj[e.b].push(e.a); }
  const seen = new Set<number>([0]);
  const q = [0];
  while (q.length) for (const n of adj[q.pop()!]) if (!seen.has(n)) { seen.add(n); q.push(n); }
  expect(seen.size).toBe(nodes.length);

  // canal locks: height change >= 4 m from previous lock / end
  const canalEdges = edges.filter((e) => e.kind === 'canal');
  const riverEdges = edges.filter((e) => e.kind === 'river');
  expect(canalEdges.length).toBeGreaterThan(0);
  // walk canal from its east end (node touching a canal edge whose degree among canal edges is 1 and not on the river)
  const cadj = new Map<number, { to: number; len: number }[]>();
  for (const e of canalEdges) {
    const l = polylineLength(e.pts);
    (cadj.get(e.a) ?? cadj.set(e.a, []).get(e.a)!).push({ to: e.b, len: l });
    (cadj.get(e.b) ?? cadj.set(e.b, []).get(e.b)!).push({ to: e.a, len: l });
  }
  const riverNodeIds = new Set<number>();
  for (const e of riverEdges) { riverNodeIds.add(e.a); riverNodeIds.add(e.b); }
  const start = [...cadj.keys()].find((k) => cadj.get(k)!.length === 1 && !riverNodeIds.has(k))!;
  expect(start).toBeDefined();
  const order: number[] = [start];
  const gaps: number[] = [];
  let prev = -1, cur = start;
  for (;;) {
    const nx = cadj.get(cur)!.find((x) => x.to !== prev);
    if (!nx) break;
    gaps.push(nx.len);
    prev = cur; cur = nx.to; order.push(cur);
    if (riverNodeIds.has(cur)) break;
  }
  const h = (id: number): number => heightAt(t, nodes[id].x, nodes[id].y);
  let lastH = h(order[0]);
  const locks = order.filter((id) => nodes[id].kind === 'lock');
  expect(locks.length).toBeGreaterThan(0);
  for (const id of locks) {
    expect(Math.abs(h(id) - lastH)).toBeGreaterThanOrEqual(4);
    lastH = h(id);
  }
  expect(Math.abs(h(order[order.length - 1]) - lastH)).toBeGreaterThanOrEqual(4);
  expect(Math.max(...gaps)).toBeLessThanOrEqual(1200);
  // landing-to-landing along the canal
  let acc = 0, lastLanding = 0, maxLand = 0;
  order.forEach((id, i) => {
    if (i > 0) acc += gaps[i - 1];
    if (nodes[id].kind === 'landing' || i === 0 || i === order.length - 1) { maxLand = Math.max(maxLand, acc - lastLanding); lastLanding = acc; }
  });
  expect(maxLand).toBeLessThanOrEqual(1200);

  // river landings
  const rl = nodes.filter((n) => n.kind === 'landing' && riverNodeIds.has(n.id));
  expect(rl.length).toBeGreaterThan(5);
  const rpts = river.centreline;
  const sOf = (p: Vec2): number => projectToPolyline(rpts, p).s;
  const rs = [0, ...rl.map((n) => sOf(n)), polylineLength(rpts)].sort((a, b) => a - b);
  for (let i = 1; i < rs.length; i++) expect(rs[i] - rs[i - 1]).toBeLessThanOrEqual(1500);

  // mask
  const mid = river.centreline[Math.floor(river.centreline.length / 2)];
  expect(w.isWater(mid.x, mid.y)).toBe(true);
  expect(w.isWater(-5, 10)).toBe(false);
  const inNamed = (x: number, y: number): boolean =>
    w.bodies.some((b) => b.kind !== 'river' && pointInPolygon({ x, y }, b.polygon));
  const midX = river.centreline[Math.floor(river.centreline.length / 2)];
  expect(w.isWater(midX.x, midX.y - 1000)).toBe(false);
  for (let f = 0.45; f <= 0.951; f += 0.05) {
    const x = f * size;
    const rc = river.centreline.reduce((b, p) => (Math.abs(p.x - x) < Math.abs(b.x - x) ? p : b));
    expect(w.isWater(rc.x, rc.y)).toBe(true);
    if (w.isWater(rc.x, rc.y - 1000)) expect(inNamed(rc.x, rc.y - 1000)).toBe(true);
  }
  // canal stays within h +- 8 m of its level between locks
  {
    const lockSet = new Set(locks);
    const cl = canal.centreline;
    let lvl = heightAt(t, cl[0].x, cl[0].y);
    const nodeAt = (p: Vec2): number => nodes.findIndex((nd) => lockSet.has(nd.id) && Math.abs(nd.x - p.x) < 1e-6 && Math.abs(nd.y - p.y) < 1e-6);
    for (const p of cl) {
      const li = nodeAt(p);
      const hh = heightAt(t, p.x, p.y);
      if (li >= 0) lvl = hh;
      expect(Math.abs(hh - lvl)).toBeLessThanOrEqual(8);
    }
  }
  expect(canal.centreline.slice(1, -1).every((p) => w.isWater(p.x, p.y))).toBe(true);
  for (const d of docks) {
    const c = d.centreline;
    expect(w.isWater((c[0].x + c[1].x) / 2, (c[0].y + c[1].y) / 2)).toBe(true);
  }
  expect(dist(canal.centreline[0], canal.centreline[1])).toBeGreaterThan(0);
}

describe('water at small sizes', () => {
  for (const size of [3000, 4000]) {
    it(`gives 2-4 valid docks at size ${size} for seeds 1-8`, () => {
      for (let seed = 1; seed <= 8; seed++) {
        const w = generateWater(seed, generateTerrain(seed, size));
        const river = w.bodies.find((b) => b.kind === 'river')!;
        const docks = w.bodies.filter((b) => b.kind === 'dock');
        expect(docks.length).toBeGreaterThanOrEqual(2);
        expect(docks.length).toBeLessThanOrEqual(4);
        for (const d of docks) {
          expect(d.polygon.every((p) => p.x < 0.35 * size)).toBe(true);
          expect(touches(d.polygon, river.polygon)).toBe(true);
        }
      }
    }, 30000);
  }
});

describe('water', () => {
  const t = generateTerrain(1, SIZE);
  it('seed 1 full size satisfies the spec', () => { check(1, t, SIZE); }, 30000);
  it('is deterministic', () => {
    const a = generateWater(1, t), b = generateWater(1, t);
    expect(JSON.stringify(a.bodies)).toBe(JSON.stringify(b.bodies));
    expect(JSON.stringify(a.graph)).toBe(JSON.stringify(b.graph));
  }, 30000);
  it('generates in well under 1.5 s', () => {
    const t0 = performance.now();
    generateWater(1, t);
    expect(performance.now() - t0).toBeLessThan(1500);
  }, 30000);
  for (const seed of [2, 3]) {
    it(`seed ${seed} full size satisfies the spec`, () => { check(seed, generateTerrain(seed, SIZE), SIZE); }, 60000);
  }
});

describe('main river meanders', () => {
  for (const seed of [1, 2, 3]) {
    it(`seed ${seed} at full size meanders, keeps the grid dry and the docks on the river`, () => {
      const t = generateTerrain(seed, SIZE);
      const w = generateWater(seed, t);
      const river = w.bodies.find((b) => b.kind === 'river')!;
      const cl = river.centreline;
      const sin = sinuosity(cl);
      expect(sin).toBeGreaterThanOrEqual(1.3);
      expect(sin).toBeLessThanOrEqual(1.6);
      let steep = 0;
      for (let i = 1; i < cl.length; i++) {
        // heading of the flow (towards the west) against due west
        const h = datan2(cl[i].y - cl[i - 1].y, cl[i].x - cl[i - 1].x);
        if (Math.PI - Math.abs(h) > Math.PI / 3) steep++;
      }
      expect(steep).toBeGreaterThanOrEqual(2);
      // valley floor: the river never runs more than 8 m above the flat valley bed
      for (const p of cl) expect(heightAt(t, p.x, p.y)).toBeLessThan(20 + 8);
      // width still grows downstream (westwards)
      for (let i = 1; i < cl.length; i++) if (cl[i].x < cl[i - 1].x - 200) expect(river.width[i]).toBeGreaterThanOrEqual(river.width[i - 1] - 1e-6);
      for (const d of w.bodies.filter((b) => b.kind === 'dock')) {
        expect(d.polygon.every((p) => p.x < 0.35 * SIZE)).toBe(true);
        expect(touches(d.polygon, river.polygon)).toBe(true);
      }
      const { gridPolygon } = placeCentre(seed, t, w);
      for (let i = 0; i < 4; i++) {
        const a = gridPolygon[i], b = gridPolygon[(i + 1) % 4];
        const n = Math.ceil(dist(a, b) / 25);
        for (let k = 0; k <= n; k++) expect(w.isWater(a.x + ((b.x - a.x) * k) / n, a.y + ((b.y - a.y) * k) / n)).toBe(false);
      }
      const c = placeCentre(seed, t, w).centre;
      expect(w.side(c)).toBe(1);
    }, 60000);
  }
  for (const size of [3000, 4000]) {
    it(`meanders without throwing at size ${size} for seeds 1-8`, () => {
      for (let seed = 1; seed <= 8; seed++) {
        const w = generateWater(seed, generateTerrain(seed, size));
        const river = w.bodies.find((b) => b.kind === 'river')!;
        expect(sinuosity(river.centreline)).toBeGreaterThanOrEqual(1.15);
      }
    }, 60000);
  }
});
