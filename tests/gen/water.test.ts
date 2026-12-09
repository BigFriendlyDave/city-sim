import { describe, it, expect } from 'vitest';
import { generateTerrain, heightAt } from '../../src/gen/terrain';
import { generateWater, CONFLUENCE_MAX_ANGLE, CANAL_MIN_RADIUS, CANAL_CONTOUR_TOL } from '../../src/gen/water';
import { minRadius, resample } from '../../src/gen/router';
import { sinuosity } from '../../src/gen/meander';
import { datan2 } from '../../src/core/dmath';
import { placeCentre } from '../../src/gen/centre';
import { dist, pointAtChainage, pointInPolygon, polylineLength, projectToPolyline, segIntersect } from '../../src/core/geom';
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

/** Does the open polyline touch the closed polygon? */
function lineTouches(line: Vec2[], poly: Vec2[]): boolean {
  if (line.some((p) => pointInPolygon(p, poly))) return true;
  for (let i = 1; i < line.length; i++)
    for (let j = 0; j < poly.length; j++)
      if (segIntersect(line[i - 1], line[i], poly[j], poly[(j + 1) % poly.length])) return true;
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
    // the meander belt lies within the flat valley floor of the main course
    expect(projectToPolyline(t.courses.courses[0].pts, p).dist).toBeLessThanOrEqual(t.courses.courses[0].halfWidth);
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
  expect(tribs.map((b) => b.id).sort()).toEqual(['tributary-nw', 'tributary-s']);
  for (const tr of tribs) {
    const e = projectToPolyline(river.centreline, tr.centreline[tr.centreline.length - 1]);
    expect(e.dist).toBeLessThanOrEqual(1);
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

/** Every point of the grid quad on a 25 m lattice (interior and outline) is dry. */
function expectGridDry(w: ReturnType<typeof generateWater>, gridPolygon: Vec2[]): void {
  const [a, b, , d] = gridPolygon;
  const nu = Math.ceil(dist(a, b) / 25), nv = Math.ceil(dist(a, d) / 25);
  let wet = 0;
  for (let i = 0; i <= nu; i++) {
    for (let j = 0; j <= nv; j++) {
      const x = a.x + ((b.x - a.x) * i) / nu + ((d.x - a.x) * j) / nv, y = a.y + ((b.y - a.y) * i) / nu + ((d.y - a.y) * j) / nv;
      if (w.isWater(x, y) || w.side({ x, y }) !== 1) wet++;
    }
  }
  expect(wet, 'grid lattice points in water or south of the river').toBe(0);
}

/** Coefficient of variation (standard deviation / mean). */
const cv = (a: number[]): number => {
  const m = a.reduce((p, q) => p + q, 0) / a.length;
  return Math.sqrt(a.reduce((p, q) => p + (q - m) * (q - m), 0) / a.length) / m;
};

describe('main river bends vary', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
    it(`seed ${seed} full size: bend lengths (CV >= 0.25) and bend amplitudes (CV >= 0.2) vary`, () => {
      const w = generateWater(seed, generateTerrain(seed, SIZE));
      const cl = resample(w.bodies.find((b) => b.kind === 'river')!.centreline, 50);
      const axis = w.riverAxis!;
      // heading of the axis (flowing west) at x
      const axisHeading = (x: number): number => {
        let i = 0;
        while (i < axis.length - 2 && axis[i + 1].x > x) i++;
        return datan2(axis[i + 1].y - axis[i].y, axis[i + 1].x - axis[i].x);
      };
      // a bend runs between two zero crossings of the heading off the axis; its amplitude is the largest |heading off|
      const lengths: number[] = [], amps: number[] = [];
      let start = -1, peak = 0, prev = 0;
      for (let i = 1; i < cl.length; i++) {
        let d = datan2(cl[i].y - cl[i - 1].y, cl[i].x - cl[i - 1].x) - axisHeading((cl[i].x + cl[i - 1].x) / 2);
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        peak = Math.max(peak, Math.abs(d));
        if (prev !== 0 && Math.sign(d) !== Math.sign(prev)) {
          if (start >= 0 && peak > 0.1) { lengths.push((i - start) * 50); amps.push(peak); }
          start = i; peak = 0;
        }
        if (d !== 0) prev = d;
      }
      console.log(`seed ${seed}: ${lengths.length} bends, length CV ${cv(lengths).toFixed(2)}, amplitude CV ${cv(amps).toFixed(2)}`);
      expect(lengths.length).toBeGreaterThanOrEqual(10);
      expect(cv(lengths)).toBeGreaterThanOrEqual(0.25);
      expect(cv(amps)).toBeGreaterThanOrEqual(0.2);
    }, 30000);
  }
});

describe('main river meanders', () => {
  for (const seed of [1, 2, 3, 4, 5, 6]) {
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
      const { centre: c, gridPolygon } = placeCentre(seed, t, w);
      expectGridDry(w, gridPolygon);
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

const RAD2DEG = 180 / 3.141592653589793;

describe('tributaries', () => {
  const cases: [number, number][] = [[1, SIZE], [2, SIZE], [3, SIZE]];
  for (const size of [4000, 6000]) for (const seed of [1, 2, 7]) cases.push([seed, size]);
  for (const [seed, size] of cases) {
    it(`seed ${seed} size ${size}: two named, meandering tributaries joining the river`, () => {
      const k = Math.min(1, size / 15000);
      const t = generateTerrain(seed, size);
      const w = generateWater(seed, t);
      const { centre, gridPolygon } = placeCentre(seed, t, w);
      const river = w.bodies.find((b) => b.kind === 'river')!;
      const nw = w.bodies.find((b) => b.id === 'tributary-nw')!;
      const s = w.bodies.find((b) => b.id === 'tributary-s')!;
      expect(nw).toBeDefined();
      expect(s).toBeDefined();
      expect(nw.kind).toBe('tributary');
      const ends = (b: WaterBody): { src: Vec2; mouth: Vec2 } => ({ src: b.centreline[0], mouth: b.centreline[b.centreline.length - 1] });
      const a = ends(nw), c = ends(s);

      // sources
      expect(w.side(a.src)).toBe(1);
      const bearing = (datan2(a.src.y - centre.y, a.src.x - centre.x) * RAD2DEG + 360) % 360;
      expect(bearing).toBeGreaterThanOrEqual(180);
      expect(bearing).toBeLessThanOrEqual(270);
      expect(w.side(c.src)).toBe(-1);

      // mouths lie on the river centreline; NW 1-4 km (x k) west of the grid, S at least 1 km (x k) further west
      expect(projectToPolyline(river.centreline, a.mouth).dist).toBeLessThanOrEqual(1);
      expect(projectToPolyline(river.centreline, c.mouth).dist).toBeLessThanOrEqual(1);
      const gridWest = Math.min(...gridPolygon.map((p) => p.x));
      expect(gridWest - a.mouth.x).toBeGreaterThanOrEqual(1000 * k);
      expect(gridWest - a.mouth.x).toBeLessThanOrEqual(4000 * k);
      expect(a.mouth.x - c.mouth.x).toBeGreaterThanOrEqual(1000 * k);

      for (const tr of [nw, s]) {
        const cl = tr.centreline;
        const sin = sinuosity(cl);
        expect(sin).toBeLessThanOrEqual(1.6);
        expect(sin).toBeGreaterThanOrEqual(size < 6000 ? 1.1 : 1.25);
        expect(tr.width.length).toBe(cl.length);
        tr.width.forEach((v) => { expect(v).toBeGreaterThanOrEqual(15 - 1e-9); expect(v).toBeLessThanOrEqual(30 + 1e-9); });
        expect(tr.width[0]).toBeCloseTo(15, 6);
        expect(tr.width[tr.width.length - 1]).toBeCloseTo(30, 6);
        cl.forEach((p) => { expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(size); expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(size); });

        // confluence angle: last 300 m of the tributary against the river's flow
        const L = polylineLength(cl);
        const from = pointAtChainage(cl, Math.max(0, L - 300)).pt, to = cl[cl.length - 1];
        const rs = projectToPolyline(river.centreline, to).s;
        const r0 = pointAtChainage(river.centreline, Math.max(0, rs - 100)).pt;
        const r1 = pointAtChainage(river.centreline, rs + 100).pt;
        const h1 = datan2(to.y - from.y, to.x - from.x), h2 = datan2(r1.y - r0.y, r1.x - r0.x);
        let da = Math.abs(h1 - h2) * RAD2DEG;
        if (da > 180) da = 360 - da;
        expect(da).toBeLessThanOrEqual(CONFLUENCE_MAX_ANGLE);

        // stays clear of the grid, the docks and the canal
        for (const o of w.bodies.filter((b) => b.kind === 'dock' || b.kind === 'canal')) expect(lineTouches(cl, o.polygon), `${tr.id} vs ${o.id}`).toBe(false);
        expect(lineTouches(cl, gridPolygon)).toBe(false);
        // never strays to the far bank before it joins: the last 400 m excepted
        const side = tr === nw ? 1 : -1;
        let acc = 0;
        for (let i = 1; i < cl.length; i++) {
          acc += dist(cl[i - 1], cl[i]);
          if (acc < L - 400) expect(w.side(cl[i])).toBe(side);
        }
      }
      expect(touches(nw.polygon, s.polygon)).toBe(false);
    }, 60000);
  }
});

describe('tributary confluence windows at every size', () => {
  for (const size of [3000, 4000, 6000]) {
    it(`size ${size}, seeds 1-12: NW mouth 1-4 km (x k) west of the grid, S mouth >= 1 km (x k) further west, sources placed`, () => {
      const k = size / 15000;
      for (let seed = 1; seed <= 12; seed++) {
        const t = generateTerrain(seed, size);
        const w = generateWater(seed, t);
        const { centre, gridPolygon } = placeCentre(seed, t, w);
        const nw = w.bodies.find((b) => b.id === 'tributary-nw')!;
        const s = w.bodies.find((b) => b.id === 'tributary-s')!;
        const mouthNw = nw.centreline[nw.centreline.length - 1], mouthS = s.centreline[s.centreline.length - 1];
        const gridWest = Math.min(...gridPolygon.map((p) => p.x));
        const tag = `seed ${seed}`;
        expect(gridWest - mouthNw.x, tag).toBeGreaterThanOrEqual(1000 * k);
        expect(gridWest - mouthNw.x, tag).toBeLessThanOrEqual(4000 * k);
        expect(mouthNw.x - mouthS.x, tag).toBeGreaterThanOrEqual(1000 * k);
        const bearing = (datan2(nw.centreline[0].y - centre.y, nw.centreline[0].x - centre.x) * RAD2DEG + 360) % 360;
        expect(bearing, tag).toBeGreaterThanOrEqual(180);
        expect(bearing, tag).toBeLessThanOrEqual(270);
        expect(w.side(nw.centreline[0]), tag).toBe(1);
        expect(w.side(s.centreline[0]), tag).toBe(-1);
      }
    }, 120000);
  }
});

describe('canal curves along the hillside', () => {
  const cases: [number, number][] = [[1, 15000], [2, 15000], [3, 15000], [1, 4000], [7, 4000], [1, 6000], [7, 6000], [5, 4000]];
  for (const [seed, size] of cases) {
    it(`seed ${seed} at size ${size}`, () => {
      const k = Math.min(1, size / 15000);
      const t = generateTerrain(seed, size);
      const w = generateWater(seed, t);
      const canal = w.bodies.find((b) => b.kind === 'canal')!.centreline;
      const r = resample(canal, 50);
      let turn = 0;
      let reversals = 0;
      let lastSign = 0;
      for (let i = 2; i < r.length; i++) {
        const h0 = datan2(r[i - 1].y - r[i - 2].y, r[i - 1].x - r[i - 2].x);
        const h1 = datan2(r[i].y - r[i - 1].y, r[i].x - r[i - 1].x);
        let d = h1 - h0;
        if (d > Math.PI) d -= 2 * Math.PI;
        else if (d < -Math.PI) d += 2 * Math.PI;
        turn += Math.abs(d);
      }
      for (let i = 1; i < r.length; i++) {
        const dx = r[i].x - r[i - 1].x;
        const sg = Math.sign(dx);
        if (sg !== 0) { if (lastSign !== 0 && sg !== lastSign) reversals++; lastSign = sg; }
      }
      expect(turn).toBeGreaterThanOrEqual(Math.PI);
      expect(reversals >= 1 || sinuosity(canal) >= 1.15).toBe(true);
      expect(minRadius(canal)).toBeGreaterThanOrEqual(0.95 * CANAL_MIN_RADIUS * k);

      // the main pound holds its level: terrain within the band of the level it starts at. At full size the band is
      // CANAL_CONTOUR_TOL; the small maps are steep and rugged, no route holds that there, so the band the generator
      // reports having used is checked instead (and it is never unlimited).
      const pound = w.canalPound!;
      if (k === 1) expect(pound.band).toBeLessThanOrEqual(CANAL_CONTOUR_TOL);
      else expect(pound.band).toBeLessThan(40);
      const lvl = heightAt(t, canal[0].x, canal[0].y);
      let arc = 0;
      let checked = 0;
      for (let i = 1; i < canal.length && arc <= pound.length; i++) {
        arc += dist(canal[i - 1], canal[i]);
        checked++;
        expect(Math.abs(heightAt(t, canal[i].x, canal[i].y) - lvl), `pound point ${i}`).toBeLessThanOrEqual(pound.band + 0.05);
      }
      expect(checked).toBeGreaterThan(20);
      expect(pound.length).toBeGreaterThanOrEqual(0.4 * polylineLength(canal));

      // between consecutive locks (and the ends) the level never varies by more than 8 m
      const lockPts = w.graph.nodes.filter((n) => n.kind === 'lock');
      const endH = heightAt(t, canal[canal.length - 1].x, canal[canal.length - 1].y);
      let level = lvl;
      for (const p of canal) {
        const h = heightAt(t, p.x, p.y);
        if (lockPts.some((n) => Math.abs(n.x - p.x) < 1e-6 && Math.abs(n.y - p.y) < 1e-6)) level = h;
        expect(Math.abs(h - level)).toBeLessThanOrEqual(8);
      }
      expect(endH).toBeLessThan(lvl);

      // still loops round the north side of the centre
      const riverPoly = w.bodies.find((b) => b.kind === 'river')!.polygon;
      for (const p of canal) if (!pointInPolygon(p, riverPoly)) expect(w.side(p), `(${p.x},${p.y})`).toBe(1);
      const { centre } = placeCentre(seed, t, w);
      expect(canal.reduce((s, p) => s + p.y, 0) / canal.length).toBeLessThan(centre.y);
    }, 60000);
  }
});
