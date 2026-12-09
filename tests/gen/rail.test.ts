import { describe, it, expect, beforeAll } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import type { Water } from '../../src/gen/water';
import { RoadGraph } from '../../src/gen/roadgraph';
import { placeCentre, buildCentreGrid } from '../../src/gen/centre';
import { buildMainRoads } from '../../src/gen/mainroads';
import { buildMotorways } from '../../src/gen/motorways';
import { buildRail } from '../../src/gen/rail';
import { dcos, dsin } from '../../src/core/dmath';
import { dist, polylineLength, pointAtChainage, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { RailEdge, RailNode } from '../../src/model/types';

interface Built {
  size: number; w: Water; g: RoadGraph; gridPolygon: Vec2[];
  rail: { nodes: RailNode[]; edges: RailEdge[]; corridor(x: number, y: number): boolean };
}

function build(seed: number, size: number): Built {
  const t = generateTerrain(seed, size);
  const w = generateWater(seed, t);
  const { centre, gridAngle, gridPolygon } = placeCentre(seed, t, w);
  const g = new RoadGraph(size);
  buildCentreGrid(seed, t, centre, gridAngle, g, w.isWater);
  buildMainRoads(seed, t, w, centre, g, gridPolygon);
  buildMotorways(seed, t, w, centre, gridPolygon, g);
  const rail = buildRail(seed, t, w, centre, gridPolygon, g);
  return { size, w, g, gridPolygon, rail };
}

/**
 * A road clipping the inside of a curved canal bend crosses water twice with a dry gap under 10 m between, and
 * the road builder bridges the gap too: a short piece (<= 25 m) with water within 4 m of both ends.
 */
function isDryGapBridge(pts: Vec2[], length: number, isWater: (x: number, y: number) => boolean): boolean {
  const nearWater = (q: Vec2): boolean => [0, 2, 4].some((d) => [0, 1, 2, 3, 4, 5, 6, 7].some((a) => isWater(q.x + d * dcos(a * 0.7853981633974483), q.y + d * dsin(a * 0.7853981633974483))));
  return length <= 25 && nearWater(pts[0]) && nearWater(pts[pts.length - 1]);
}

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}
const polyDist = (p: Vec2, poly: Vec2[]): number =>
  Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length])));

function adjacency(r: Built['rail']): Map<number, { to: number; e: RailEdge }[]> {
  const adj = new Map<number, { to: number; e: RailEdge }[]>();
  for (const n of r.nodes) adj.set(n.id, []);
  for (const e of r.edges) { adj.get(e.a)!.push({ to: e.b, e }); adj.get(e.b)!.push({ to: e.a, e }); }
  return adj;
}

/** Walk each simple chain between termini/boundary ends via stations: returns station-to-station gaps. */
function stationGaps(r: Built['rail']): number[] {
  const adj = adjacency(r);
  const isStn = (id: number): boolean => !!r.nodes[id].station;
  const gaps: number[] = [];
  for (const n of r.nodes) {
    if (!n.station) continue;
    for (const first of adj.get(n.id)!) {
      let len = 0, cur = first;
      for (;;) {
        len += polylineLength(cur.e.pts);
        if (isStn(cur.to)) break;
        const nxt = adj.get(cur.to)!.find((x) => x.e.id !== cur.e.id);
        if (!nxt) break;
        cur = nxt;
      }
      if (isStn(cur.to) && n.id < cur.to) gaps.push(len);
    }
  }
  return gaps;
}

function check(b: Built, full: boolean): void {
  const { rail, w, g, gridPolygon } = b;
  const termini = rail.nodes.filter((n) => n.station?.terminus);
  expect(termini.length).toBeGreaterThanOrEqual(2);
  expect(termini.length).toBeLessThanOrEqual(3);
  for (const n of termini) expect(polyDist(n, gridPolygon)).toBeLessThanOrEqual(150);

  // connected
  const adj = adjacency(rail);
  const seen = new Set<number>([0]);
  const stack = [0];
  while (stack.length) for (const x of adj.get(stack.pop()!)!) if (!seen.has(x.to)) { seen.add(x.to); stack.push(x.to); }
  expect(seen.size).toBe(rail.nodes.length);

  // every rail edge over water is a bridge; bridges are over water
  for (const e of rail.edges) {
    const L = polylineLength(e.pts);
    let wet = false;
    for (let s = 0; s <= L; s += 3) { const p = pointAtChainage(e.pts, s).pt; if (w.isWater(p.x, p.y)) wet = true; }
    if (wet) expect(e.bridge).toBe(true);
  }
  expect(rail.edges.some((e) => e.bridge)).toBe(true);

  // corridor covers the centreline and 11 m either side
  for (const e of rail.edges.slice(0, 40)) {
    const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2);
    expect(rail.corridor(m.pt.x, m.pt.y)).toBe(true);
    expect(rail.corridor(m.pt.x - m.dir.y * 11, m.pt.y + m.dir.x * 11)).toBe(true);
  }

  // stations 1.0-2.2 km apart along lines
  const gaps = stationGaps(rail);
  expect(gaps.length).toBeGreaterThan(5);
  if (full) for (const gp of gaps) { expect(gp).toBeGreaterThanOrEqual(1000); expect(gp).toBeLessThanOrEqual(2200); }

  // rail edges only meet at shared nodes
  for (let i = 0; i < rail.edges.length; i++) {
    for (let j = i + 1; j < rail.edges.length; j++) {
      const A = rail.edges[i], B = rail.edges[j];
      const shared = [A.a, A.b].filter((n) => n === B.a || n === B.b);
      for (let p = 1; p < A.pts.length; p++) for (let q = 1; q < B.pts.length; q++) {
        const r = segIntersect(A.pts[p - 1], A.pts[p], B.pts[q - 1], B.pts[q]);
        // consecutive edges of one dead-straight line are collinear: segIntersect then returns rounding noise
        const da = { x: A.pts[p].x - A.pts[p - 1].x, y: A.pts[p].y - A.pts[p - 1].y };
        const db = { x: B.pts[q].x - B.pts[q - 1].x, y: B.pts[q].y - B.pts[q - 1].y };
        const cr = da.x * db.y - da.y * db.x;
        if (cr * cr < 1e-12 * (da.x * da.x + da.y * da.y) * (db.x * db.x + db.y * db.y)) continue;
        if (r && !shared.some((n) => dist(r.pt, rail.nodes[n]) < 1)) throw new Error(`rail edges ${A.id} and ${B.id} cross`);
      }
    }
  }

  // road edges crossing rail have a bridge piece at the crossing
  let crossings = 0;
  for (const re of g.edges) {
    for (let i = 1; i < re.pts.length; i++) {
      for (const ra of rail.edges) {
        for (let j = 1; j < ra.pts.length; j++) {
          const r = segIntersect(re.pts[i - 1], re.pts[i], ra.pts[j - 1], ra.pts[j]);
          if (!r) continue;
          crossings++;
          expect(re.bridge).toBe(true);
        }
      }
    }
  }
  if (full) expect(crossings).toBeGreaterThan(0);

  // converse: a road bridge not over water exists only where it meets a rail edge, and is short
  // (motorways also bridge roads; their grade separation is checked in motorways.test.ts)
  let railBridges = 0;
  for (const re of g.edges) {
    if (!re.bridge || re.cls === 'motorway') continue;
    const L = polylineLength(re.pts);
    let wet = false;
    for (let s = 0; s <= L; s += 2) { const p = pointAtChainage(re.pts, s).pt; if (w.isWater(p.x, p.y)) wet = true; }
    if (wet) continue;
    if (isDryGapBridge(re.pts, L, w.isWater)) continue;
    railBridges++;
    expect(L).toBeLessThanOrEqual(80.5);
    let hit = false;
    for (let i = 1; i < re.pts.length && !hit; i++) {
      for (const ra of rail.edges) {
        for (let j = 1; j < ra.pts.length && !hit; j++) hit = !!segIntersect(re.pts[i - 1], re.pts[i], ra.pts[j - 1], ra.pts[j]);
      }
    }
    expect(hit).toBe(true);
  }
  if (full) expect(railBridges).toBeGreaterThan(0);

  // corridor is false well clear of the track
  for (const e of rail.edges.slice(0, 40)) {
    const m = pointAtChainage(e.pts, polylineLength(e.pts) / 2);
    const q = { x: m.pt.x - m.dir.y * 20, y: m.pt.y + m.dir.x * 20 };
    const near = rail.edges.some((o) => o.pts.some((p, i) => i > 0 && segDist(q, o.pts[i - 1], p) < 19));
    const byStation = rail.nodes.some((n) => n.station && dist(n, q) < 45);
    if (!near && !byStation) expect(rail.corridor(q.x, q.y)).toBe(false);
  }
}

describe('rail (size 4000)', () => {
  it('builds without throwing and is consistent', () => {
    for (const seed of [1, 2]) {
      const b = build(seed, 4000);
      expect(b.rail.nodes.length).toBeGreaterThan(0);
      expect(b.rail.edges.every((e) => e.pts.length >= 2)).toBe(true);
    }
  });
});

describe('rail termini in small cities', () => {
  for (const size of [3000, 4000]) {
    for (const seed of [1, 2, 3, 5, 7, 8]) {
      it(`every terminus is on dry ground (seed ${seed}, size ${size})`, () => {
        const b = build(seed, size);
        const wet = b.rail.nodes.filter((n) => n.station?.terminus && b.w.isWater(n.x, n.y)).map((n) => `${n.id} ${n.x.toFixed(0)},${n.y.toFixed(0)}`);
        expect(wet).toEqual([]);
      });
    }
  }
});

describe('rail (full size)', () => {
  let b1: Built;
  beforeAll(() => { b1 = build(1, 15000); }, 120000);

  it('has 2-3 termini near the grid, connected graph, bridges, station spacing, road bridges', () => {
    check(b1, true);
  }, 120000);

  it('has 3-6 lines reaching the city boundary', () => {
    const { rail, size } = b1;
    const ends = rail.nodes.filter((n) => Math.min(n.x, n.y, size - n.x, size - n.y) <= 50);
    expect(ends.length).toBeGreaterThanOrEqual(3);
    expect(ends.length).toBeLessThanOrEqual(6);
  });

  it('a line hugs the river within 1.6 km for 4 km or more', () => {
    expect(riverRun(b1)).toBeGreaterThanOrEqual(4000);
  });

  it('river hugging holds for seeds 2 and 3', () => {
    for (const seed of [2, 3]) expect(riverRun(build(seed, 15000))).toBeGreaterThanOrEqual(4000);
  }, 120000);

  // 800 m beside the old straight river; the meander belt is about 800 m wide each way, so the band doubles
  const HUG_BAND = 1600;
  function riverRun({ rail, w }: Built): number {
    let best = 0;
    // chain edges that stay within the hug band of the river, in graph order
    let run = 0;
    for (const e of rail.edges) {
      const L = polylineLength(e.pts);
      let near = true;
      for (let s = 0; s <= L; s += 50) {
        const p = pointAtChainage(e.pts, s).pt;
        if (w.riverDist(p) > HUG_BAND) near = false;
      }
      run = near ? run + L : 0;
      best = Math.max(best, run);
    }
    return best;
  }

  it('crosses the river on a bridge', () => {
    const { rail, w } = b1;
    const crossing = rail.edges.filter((e) => {
      const a = e.pts[0], z = e.pts[e.pts.length - 1];
      return e.bridge && w.side(a) !== w.side(z);
    });
    expect(crossing.length).toBeGreaterThanOrEqual(1);
  });

  it('lines do not run inside the river', () => {
    const { rail } = b1;
    let wet = 0, total = 0;
    for (const e of rail.edges) {
      const L = polylineLength(e.pts);
      total += L;
      if (e.bridge) wet += L;
    }
    expect(wet / total).toBeLessThan(0.05);
  });

  it('is deterministic', () => {
    const a = build(1, 4000), c = build(1, 4000);
    expect(JSON.stringify(a.rail.edges)).toBe(JSON.stringify(c.rail.edges));
    expect(JSON.stringify(a.rail.nodes)).toBe(JSON.stringify(c.rail.nodes));
  });

  it('holds for seeds 2 to 5', () => {
    for (const seed of [2, 3, 4, 5]) check(build(seed, 15000), true);
  }, 480000);
});
