import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import type { Water } from '../../src/gen/water';
import { RoadGraph } from '../../src/gen/roadgraph';
import { placeCentre, buildCentreGrid } from '../../src/gen/centre';
import { buildMainRoads } from '../../src/gen/mainroads';
import { dist, polylineLength, pointAtChainage, pointInPolygon } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { datan2 } from '../../src/core/dmath';
import type { GEdge, Terrain } from '../../src/model/types';

const SIZE = 15000;
const DEG = 180 / 3.141592653589793;

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}
const polyDist = (p: Vec2, poly: Vec2[]): number =>
  Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length])));
const boundaryDist = (p: Vec2, size: number): number => Math.min(p.x, p.y, size - p.x, size - p.y);

/** Points every `step` m along an edge, skipping `skip` m at each end. */
function samples(e: GEdge, step: number, skip: number): Vec2[] {
  const L = polylineLength(e.pts);
  const out: Vec2[] = [];
  for (let s = skip; s <= L - skip; s += step) out.push(pointAtChainage(e.pts, s).pt);
  return out;
}

interface Built {
  t: Terrain; w: Water; g: RoadGraph; centre: Vec2; gridAngle: number; gridPolygon: Vec2[];
  gridEdges: number; gridConnected: boolean; radials: number[][]; rings: number[][];
}

function build(seed: number, size: number): Built {
  const t = generateTerrain(seed, size);
  const w = generateWater(seed, t);
  const { centre, gridAngle, gridPolygon } = placeCentre(seed, t, w);
  const g = new RoadGraph(size);
  buildCentreGrid(seed, t, centre, gridAngle, g, w.isOpenWater);
  const gridEdges = g.edges.length;
  const gridConnected = gridEdges > 0 && g.componentOf(0).size === g.nodes.length;
  const { radials, rings } = buildMainRoads(seed, t, w, centre, g, gridPolygon);
  return { t, w, g, centre, gridAngle, gridPolygon, gridEdges, gridConnected, radials, rings };
}

function checkMainRoads(b: Built, size: number): void {
  const { g, w, centre, gridPolygon, radials, rings } = b;

  // radials: count, start near the grid, end at the city edge
  expect(radials.length).toBeGreaterThanOrEqual(8);
  expect(radials.length).toBeLessThanOrEqual(12);
  const bearings: number[] = [];
  for (const r of radials) {
    expect(r.length).toBeGreaterThan(0);
    const pts = r.flatMap((id) => g.edges[id].pts);
    r.forEach((id) => expect(g.edges[id].cls).toBe('main'));
    const near = pts.reduce((m, p) => (dist(p, centre) < dist(m, centre) ? p : m));
    const far = pts.reduce((m, p) => (dist(p, centre) > dist(m, centre) ? p : m));
    expect(polyDist(near, gridPolygon)).toBeLessThanOrEqual(100);
    expect(boundaryDist(far, size)).toBeLessThanOrEqual(50);
    bearings.push(datan2(far.y - centre.y, far.x - centre.x) * DEG);
  }
  for (let i = 0; i < bearings.length; i++) {
    for (let j = i + 1; j < bearings.length; j++) {
      let d = Math.abs(bearings[i] - bearings[j]) % 360;
      if (d > 180) d = 360 - d;
      expect(d).toBeGreaterThanOrEqual(18);
    }
  }

  // river crossings
  let crossing = 0;
  for (const r of radials) {
    const pts = r.flatMap((id) => g.edges[id].pts);
    const sides = new Set(pts.map((p) => w.side(p)));
    if (sides.has(1) && sides.has(-1)) crossing++;
  }
  expect(crossing).toBeGreaterThanOrEqual(2);
  for (const e of g.edges) {
    if (e.bridge) continue;
    for (const p of samples(e, 5, 12)) expect(w.isWater(p.x, p.y), `edge ${e.id} at ${p.x},${p.y}`).toBe(false);
  }
  expect(g.edges.some((e) => e.bridge && e.cls === 'main')).toBe(true);

  // rings
  expect(rings.length).toBeGreaterThanOrEqual(1);
  expect(rings.length).toBeLessThanOrEqual(2);
  for (const r of rings) {
    const angs = r.flatMap((id) => g.edges[id].pts).map((p) => datan2(p.y - centre.y, p.x - centre.x) * DEG)
      .sort((a, c) => a - c);
    let gap = 360 - (angs[angs.length - 1] - angs[0]);
    for (let i = 1; i < angs.length; i++) gap = Math.max(gap, angs[i] - angs[i - 1]);
    expect(360 - gap).toBeGreaterThanOrEqual(120);
  }

  // connectivity
  const c = g.nearestNode(centre, 200);
  expect(c).toBeGreaterThanOrEqual(0);
  const comp = g.componentOf(c);
  for (const e of g.edges) {
    if (e.cls !== 'main' && e.cls !== 'motorway') continue;
    expect(comp.has(e.a)).toBe(true);
    expect(comp.has(e.b)).toBe(true);
  }
}

describe('centre and main roads (seed 1, full size)', () => {
  const b = build(1, SIZE);

  it('places the centre on the city bank, 500-1000 m from the river, near the middle', () => {
    expect(b.w.side(b.centre)).toBe(1);
    const d = b.w.riverDist(b.centre);
    expect(d).toBeGreaterThanOrEqual(500);
    expect(d).toBeLessThanOrEqual(1000);
    // near the courses' anchor (the city site): within 1.2 km of river chainage of it, and a few hundred metres across
    expect(Math.hypot(b.centre.x - b.t.courses.anchor.x, b.centre.y - b.t.courses.anchor.y)).toBeLessThan(1700);
  });

  it('has a grid polygon about 1.5 km square', () => {
    expect(b.gridPolygon.length).toBe(4);
    for (let i = 0; i < 4; i++) {
      const s = dist(b.gridPolygon[i], b.gridPolygon[(i + 1) % 4]);
      expect(s).toBeGreaterThanOrEqual(1300);
      expect(s).toBeLessThanOrEqual(1700);
    }
  });

  it('lays grid edges, none in water', () => {
    expect(b.gridEdges).toBeGreaterThan(200);
    for (let i = 0; i < b.gridEdges; i++) {
      const e = b.g.edges[i];
      for (const p of samples(e, 5, 0)) expect(b.w.isWater(p.x, p.y)).toBe(false);
    }
  });

  it('drops steep grid sides (seed 1: 2-6% of 333), keeping the grid connected', () => {
    // Ruling: >12% always; top up to ~5% from sides >6%. Seed 1 has only 10 sides >6% (2 of
    // which would disconnect the grid), so it drops 8 = 2.4%; see task-5 report fix round 1.
    const dropped = (333 - b.gridEdges) / 333;
    expect(dropped).toBeGreaterThanOrEqual(0.02);
    expect(dropped).toBeLessThanOrEqual(0.06);
    expect(b.gridConnected).toBe(true);
  });

  it('builds radials, rings, bridges and a connected main network', () => {
    checkMainRoads(b, SIZE);
  });
});

describe('centre grid hill drops', () => {
  it('drops 3-6% of grid sides and stays connected where the grid has enough slopes over 6% (seed 4)', () => {
    const t = generateTerrain(4, SIZE);
    const w = generateWater(4, t);
    const { centre, gridAngle } = placeCentre(4, t, w);
    const g = new RoadGraph(SIZE);
    buildCentreGrid(4, t, centre, gridAngle, g, w.isOpenWater);
    const dropped = (333 - g.edges.length) / 333;
    expect(dropped).toBeGreaterThanOrEqual(0.03);
    expect(dropped).toBeLessThanOrEqual(0.06);
    expect(g.componentOf(0).size).toBe(g.nodes.length);
  }, 60_000); // builds a city: slow under a full parallel run
});

describe('main roads on other seeds', () => {
  for (const seed of [2, 3]) {
    it(`seed ${seed}`, () => { checkMainRoads(build(seed, SIZE), SIZE); }, 20000);
  }
});

describe('small cities', () => {
  for (const seed of [1, 2, 3]) {
    it(`size 4000 seed ${seed} builds without throwing`, () => {
      const b = build(seed, 4000);
      expect(b.radials.length).toBeGreaterThan(0);
      const c = b.g.nearestNode(b.centre, 400);
      const comp = b.g.componentOf(c);
      for (const e of b.g.edges) if (e.cls === 'main') expect(comp.has(e.a) && comp.has(e.b)).toBe(true);
    }, 60_000); // builds a city: slow under a full parallel run
  }
});

describe('tributary crossings', () => {
  it('roads crossing tributaries are bridged, even near confluences', () => {
    const b = build(1, SIZE);
    const tribs = b.w.bodies.filter((x) => x.kind === 'tributary');
    expect(tribs.length).toBe(2);
    const mouths = tribs.map((x) => x.centreline[x.centreline.length - 1]);
    const wetTrib = (p: Vec2): boolean => b.w.isWater(p.x, p.y) && tribs.some((x) => pointInPolygon(p, x.polygon));
    let crossings = 0, nearConfluence = 0;
    for (const e of b.g.edges) {
      const wet = samples(e, 5, 0).filter(wetTrib);
      if (!wet.length) continue;
      crossings++;
      expect(e.bridge, `edge ${e.id} over tributary water`).toBe(true);
      expect(b.w.isWater(e.pts[0].x, e.pts[0].y), `edge ${e.id} start in water`).toBe(false);
      const last = e.pts[e.pts.length - 1];
      expect(b.w.isWater(last.x, last.y), `edge ${e.id} end in water`).toBe(false);
      if (wet.some((p) => mouths.some((m) => dist(p, m) <= 300))) nearConfluence++;
    }
    console.log(`tributary crossings: ${crossings} bridged edges, ${nearConfluence} within 300 m of a confluence`);
    expect(crossings).toBeGreaterThan(0);
  }, 30000);
});
