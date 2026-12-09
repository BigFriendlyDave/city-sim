import { describe, it, expect, beforeAll } from 'vitest';
import { buildToDistricts, buildToNames, checkMotorwayClearance, graphHash, improperCrossings } from './helpers';
import { buildPlots } from '../../src/gen/plots';
import { RoadGraph } from '../../src/gen/roadgraph';
import { chooseInterchanges } from '../../src/gen/motorways';
import { runPipeline, type Pipeline } from '../../src/gen/city';
import { STREET_WORDS } from '../../src/gen/names';
import { dist, norm, polylineLength, pointAtChainage, segIntersect } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

type B = ReturnType<typeof buildToDistricts>;
const P = (x: number, y: number): Vec2 => ({ x, y });

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t });
}
const polyDist = (p: Vec2, poly: Vec2[]): number => Math.min(...poly.map((a, i) => segDist(p, a, poly[(i + 1) % poly.length])));
const boundaryDist = (p: Vec2, size: number): number => Math.min(p.x, p.y, size - p.x, size - p.y);

/** A route's edges walked end to end: points, and node ids with their chainage. */
function walk(g: RoadGraph, ids: number[]): { pts: Vec2[]; nodes: { id: number; s: number }[] } {
  const inRoute = new Set(ids);
  const deg = new Map<number, number>();
  for (const id of ids) for (const n of [g.edges[id].a, g.edges[id].b]) deg.set(n, (deg.get(n) ?? 0) + 1);
  const ends = [...deg].filter(([, d]) => d === 1).map(([n]) => n).sort((a, b) => a - b);
  expect(ends.length).toBe(2);
  let n = ends[0], s = 0;
  const pts: Vec2[] = [g.nodes[n]];
  const nodes = [{ id: n, s: 0 }];
  const used = new Set<number>();
  for (;;) {
    const eid = g.edgesAt(n).find((id) => inRoute.has(id) && !used.has(id));
    if (eid === undefined) break;
    used.add(eid);
    const e = g.edges[eid];
    const ep = e.a === n ? e.pts : e.pts.slice().reverse();
    pts.push(...ep.slice(1));
    s += polylineLength(ep);
    n = e.a === n ? e.b : e.a;
    nodes.push({ id: n, s });
  }
  expect(used.size).toBe(ids.length);
  return { pts, nodes };
}

/** Interchanges along a route (nodes of degree > 2), with chainage. */
/** Gap lists (km) per route, printed for the report. */
const gapLog: string[] = [];
const interchanges = (g: RoadGraph, w: ReturnType<typeof walk>) => w.nodes.filter((n) => g.degree(n.id) > 2);

function riverLine(b: B): Vec2[] {
  return b.w.bodies.find((x) => x.kind === 'river')!.centreline;
}

function checkRoutes(b: B): void {
  const { g, gridPolygon, size, motorRoutes } = b;
  const [inner, ...radials] = motorRoutes;
  const wi = walk(g, inner);

  // inner: within 300-1000 m of the grid on its west and north sides
  const [p0, p1, , p3] = gridPolygon;
  const u = norm({ x: p1.x - p0.x, y: p1.y - p0.y }), v = norm({ x: p3.x - p0.x, y: p3.y - p0.y });
  const hu = dist(p0, p1) / 2, hv = dist(p0, p3) / 2;
  const c = { x: (p0.x + p1.x + p3.x + gridPolygon[2].x) / 4, y: (p0.y + p1.y + p3.y + gridPolygon[2].y) / 4 };
  const frame = (p: Vec2) => ({ a: (p.x - c.x) * u.x + (p.y - c.y) * u.y, b: (p.x - c.x) * v.x + (p.y - c.y) * v.y });
  const L = polylineLength(wi.pts);
  const samples: Vec2[] = [];
  for (let s = 0; s <= L; s += 25) samples.push(pointAtChainage(wi.pts, s).pt);
  const westPts = samples.filter((p) => { const f = frame(p); return f.a < -hu && Math.abs(f.b) < hv * 0.5; });
  const northPts = samples.filter((p) => { const f = frame(p); return f.b < -hv && Math.abs(f.a) < hu * 0.5; });
  expect(westPts.length).toBeGreaterThan(5);
  expect(northPts.length).toBeGreaterThan(5);
  for (const p of [...westPts, ...northPts]) {
    expect(polyDist(p, gridPolygon)).toBeGreaterThanOrEqual(300);
    expect(polyDist(p, gridPolygon)).toBeLessThanOrEqual(1000);
  }

  // crosses the river once, on a bridge
  const river = riverLine(b);
  let rc = 0;
  for (const id of inner) {
    const e = g.edges[id];
    for (let i = 1; i < e.pts.length; i++) {
      for (let j = 1; j < river.length; j++) {
        if (segIntersect(e.pts[i - 1], e.pts[i], river[j - 1], river[j])) { rc++; expect(e.bridge).toBe(true); }
      }
    }
  }
  expect(rc).toBe(1);
  // every motorway edge in water is a bridge
  for (const e of g.edges) {
    if (e.cls !== 'motorway' || e.bridge) continue;
    const l = polylineLength(e.pts);
    for (let s = 12; s <= l - 12; s += 5) { const p = pointAtChainage(e.pts, s).pt; expect(b.w.isWater(p.x, p.y)).toBe(false); }
  }

  // ends at the boundary
  expect(boundaryDist(wi.pts[0], size)).toBeLessThanOrEqual(50);
  expect(boundaryDist(wi.pts[wi.pts.length - 1], size)).toBeLessThanOrEqual(50);
  expect(radials.length).toBeGreaterThanOrEqual(1);
  expect(radials.length).toBeLessThanOrEqual(2);
  const innerNodes = new Set(wi.nodes.map((n) => n.id));
  for (const r of radials) {
    const wr = walk(g, r);
    const ends = [wr.nodes[0].id, wr.nodes[wr.nodes.length - 1].id];
    // one end on the inner motorway, the other on the boundary
    expect(ends.filter((n) => innerNodes.has(n)).length).toBe(1);
    const far = innerNodes.has(ends[0]) ? wr.pts[wr.pts.length - 1] : wr.pts[0];
    expect(boundaryDist(far, size)).toBeLessThanOrEqual(50);
    expect(polylineLength(wr.pts)).toBeGreaterThan(1000);
  }

  // width and class; the routes cover every motorway edge
  const all = new Set(motorRoutes.flat());
  for (const id of all) { expect(g.edges[id].cls).toBe('motorway'); expect(g.edges[id].width).toBe(24); }
  for (const e of g.edges) if (e.cls === 'motorway') expect(all.has(e.id)).toBe(true);
}

function checkAccess(b: B): void {
  const { g, motorRoutes } = b;
  const mNodes = new Set<number>();
  for (const e of g.edges) if (e.cls === 'motorway') { mNodes.add(e.a); mNodes.add(e.b); }
  // interchanges join only motorway and main edges; every motorway node of degree > 2 is one
  for (const n of mNodes) {
    for (const eid of g.edgesAt(n)) expect(['motorway', 'main']).toContain(g.edges[eid].cls);
  }
  for (const r of motorRoutes) {
    const w = walk(g, r);
    const ics = interchanges(g, w);
    expect(ics.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < ics.length; i++) expect(ics[i].s - ics[i - 1].s).toBeGreaterThanOrEqual(1200);
    // no stretch over 3.5 km without an interchange, boundary ends included
    const first = w.nodes[0], last = w.nodes[w.nodes.length - 1];
    const marks = [...(g.degree(first.id) > 2 ? [] : [first]), ...ics, ...(g.degree(last.id) > 2 ? [] : [last])];
    for (let i = 1; i < marks.length; i++) expect(marks[i].s - marks[i - 1].s, `route gap ${i}`).toBeLessThanOrEqual(3500);
    gapLog.push(marks.slice(1).map((m, i) => ((m.s - marks[i].s) / 1000).toFixed(2)).join(' '));
  }
  // a road that crosses a motorway away from an interchange: motorway bridge, no shared node
  let sep = 0;
  for (const A of g.edges) {
    if (A.cls !== 'motorway') continue;
    for (const B of g.edges) {
      if (B.cls === 'motorway') continue;
      for (let i = 1; i < A.pts.length; i++) {
        for (let j = 1; j < B.pts.length; j++) {
          const r = segIntersect(A.pts[i - 1], A.pts[i], B.pts[j - 1], B.pts[j]);
          if (!r) continue;
          const shared = [A.a, A.b].filter((n) => n === B.a || n === B.b).some((n) => dist(g.nodes[n], r.pt) < 2);
          if (shared) continue;
          sep++;
          expect(A.bridge, `motorway ${A.id} x ${B.cls} ${B.id}`).toBe(true);
        }
      }
    }
  }
  expect(sep).toBeGreaterThan(0);
  expect(improperCrossings(g)).toEqual([]);
  // railways cross motorways on a motorway bridge (a motorway over a tunnel needs none)
  for (const e of g.edges) {
    if (e.cls !== 'motorway') continue;
    for (const re of b.rail.edges) {
      if (re.tunnel) continue;
      for (let i = 1; i < e.pts.length; i++) {
        for (let j = 1; j < re.pts.length; j++) if (segIntersect(e.pts[i - 1], e.pts[i], re.pts[j - 1], re.pts[j])) expect(e.bridge).toBe(true);
      }
    }
  }
  // the main network stays connected, motorways reachable from the centre node
  const comp = g.componentOf(g.nearestNode(b.centre, 300));
  for (const e of g.edges) if (e.cls === 'main' || e.cls === 'motorway') expect(comp.has(e.a) && comp.has(e.b)).toBe(true);
}

describe('chooseInterchanges', () => {
  it('keeps fixed points, spaces picks 1.2-3.5 km apart', () => {
    const c = [0, 500, 1300, 1400, 2900, 3000, 4200, 6000].map((s) => ({ s, fixed: s === 3000 }));
    const ch = chooseInterchanges(c).map((i) => c[i].s);
    expect(ch).toContain(3000);
    for (let i = 1; i < ch.length; i++) expect(ch[i] - ch[i - 1]).toBeGreaterThanOrEqual(1200);
    for (let i = 1; i < ch.length; i++) expect(ch[i] - ch[i - 1]).toBeLessThanOrEqual(3500);
    expect(ch.length).toBeGreaterThanOrEqual(4);
  });
});

describe('RoadGraph grade-separated add', () => {
  it('shares a node only at the chosen junction and bridges the other crossings', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(200, 100), P(200, 900)], 'main', 14);
    g.addPolyline([P(600, 100), P(600, 900)], 'local', 9);
    const ids = g.addPolyline([P(50, 500), P(950, 500)], 'motorway', 24, { snap: 1.2, gradeSeparated: { junctions: [P(200, 500)] } });
    const at200 = g.nearestNode(P(200, 500), 1);
    expect(at200).toBeGreaterThanOrEqual(0);
    expect(g.degree(at200)).toBe(4);
    expect(g.nearestNode(P(600, 500), 15)).toBe(-1);
    const br = ids.map((id) => g.edges[id]).filter((e) => e.bridge);
    expect(br.length).toBe(1);
    const L = polylineLength(br[0].pts);
    expect(L).toBeGreaterThanOrEqual(40 - 1e-6); // max(20, 9/1/2 + 10) each side
    expect(L).toBeLessThanOrEqual(80);
    expect(br[0].pts.every((p) => Math.abs(p.x - 600) <= 20 + 1e-6)).toBe(true);
    expect(improperCrossings(g)).toEqual([]);
  });
});

describe('RoadGraph passUnder add', () => {
  it('a line passing under a motorway gets no node there; the motorway gets a bridge piece', () => {
    const g = new RoadGraph(1000);
    g.addPolyline([P(50, 500), P(950, 500)], 'motorway', 24, { snap: 1.2, gradeSeparated: { junctions: [] } });
    const ids = g.addPolyline([P(400, 300), P(400, 700)], 'local', 9, { snap: 1.2, passUnder: (e) => e.cls === 'motorway' });
    expect(ids.length).toBe(1);
    expect(g.nearestNode(P(400, 500), 15)).toBe(-1);
    const br = g.edges.filter((e) => e.cls === 'motorway' && e.bridge);
    expect(br.length).toBe(1);
    expect(br[0].pts.every((p) => Math.abs(p.x - 400) <= 20 + 1e-6)).toBe(true);
    expect(improperCrossings(g)).toEqual([]);
  });
});

describe('motorways, seed 1 full size', () => {
  let b: B;
  let ms = 0;
  beforeAll(() => {
    b = buildToDistricts(1, 15000);
  }, 60000);
  it('routes: inner skirts the grid west and north, one river bridge, ends at the boundary; 1-2 radials', () => checkRoutes(b));
  it('limited access, grade separation, connectivity', () => { checkAccess(b); console.log(`GAPS seed 1: ${gapLog.splice(0).join(' | ')}`); }, 30000);
  it('adds under 0.5 s', async () => {
    const { buildMotorways } = await import('../../src/gen/motorways');
    const { generateTerrain } = await import('../../src/gen/terrain');
    const { generateWater } = await import('../../src/gen/water');
    const { placeCentre, buildCentreGrid } = await import('../../src/gen/centre');
    const { buildMainRoads } = await import('../../src/gen/mainroads');
    const t = generateTerrain(1, 15000), w = generateWater(1, t);
    const pc = placeCentre(1, t, w);
    const g = new RoadGraph(15000);
    buildCentreGrid(1, t, pc.centre, pc.gridAngle, g, w.isWater);
    buildMainRoads(1, t, w, pc.centre, g, pc.gridPolygon);
    const t0 = performance.now();
    buildMotorways(1, t, w, pc.centre, pc.gridPolygon, g);
    ms = performance.now() - t0;
    console.log(`buildMotorways ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(500);
  }, 60000);
});

describe('motorways determinism', () => {
  it('two runs give the same graph (size 6000 and full size)', () => {
    for (const size of [6000, 15000]) expect(graphHash(buildToDistricts(1, size).g)).toBe(graphHash(buildToDistricts(1, size).g));
  }, 60000);
});

describe('motorways in small cities', () => {
  for (const size of [3000, 4000]) {
    for (const seed of [1, 2, 5, 7]) {
      it(`have an interchange and are reachable from the centre (seed ${seed}, size ${size})`, () => {
        const b = buildToDistricts(seed, size);
        const { g } = b;
        const motor = g.edges.filter((e) => e.cls === 'motorway' && !g.isRemoved(e.id));
        expect(motor.length).toBeGreaterThan(0);
        const comp = g.componentOf(g.nearestNode(b.centre, 300));
        expect(motor.filter((e) => !(comp.has(e.a) && comp.has(e.b))).length).toBe(0);
        // interchanges join only motorway and main edges
        for (const e of motor) for (const n of [e.a, e.b]) for (const id of g.edgesAt(n)) expect(['motorway', 'main']).toContain(g.edges[id].cls);
      });
    }
  }
  it('stays reachable in the finished city (seed 7, size 4000)', () => {
    const c = runPipeline(7, { size: 4000 }) as Required<Pipeline>;
    const g = c.g;
    const comp = g.componentOf(g.nearestNode(c.centre, 300));
    expect(g.edges.filter((e) => e.cls === 'motorway' && !g.isRemoved(e.id) && !(comp.has(e.a) && comp.has(e.b))).length).toBe(0);
  });
});

describe('motorways, seeds 2-3 full size', () => {
  for (const seed of [2, 3]) {
    it(`seed ${seed}`, () => {
      const b = buildToDistricts(seed, 15000);
      checkRoutes(b);
      checkAccess(b);
      console.log(`GAPS seed ${seed}: ${gapLog.splice(0).join(' | ')}`);
    }, 60000);
  }
});

function downstream(seed: number, size: number) {
  const b = buildToNames(seed, size);
  const res = buildPlots(seed, {
    size, terrain: b.t, roads: b.g, streets: b.streets, districts: b.districts, districtAt: b.districtAt,
    isWater: b.w.isWater, corridor: b.rail.corridor, rail: b.rail, centre: b.centre, gridAngle: b.gridAngle,
  });
  return { ...b, ...res };
}

function checkDownstream(D: ReturnType<typeof downstream>): void {
  const { g, streets, plots } = D;
  // local streets never join motorway nodes
  for (const e of g.edges) {
    if (e.cls !== 'motorway') continue;
    for (const n of [e.a, e.b]) for (const id of g.edgesAt(n)) expect(['motorway', 'main']).toContain(g.edges[id].cls);
  }
  expect(improperCrossings(g)).toEqual([]);
  checkMotorwayClearance(g, D.underpasses);
  console.log(`underpasses: ${D.underpasses.length}`);
  // no plot fronts a motorway
  const byId = new Map(streets.map((s) => [s.id, s]));
  for (const p of plots) expect(byId.get(p.streetId)!.cls).not.toBe('motorway');
  // motorway streets are M<number>, unique, outside the word list
  const ms = streets.filter((s) => s.cls === 'motorway');
  expect(ms.length).toBeGreaterThan(0);
  const names = new Set<string>();
  for (const s of ms) {
    expect(s.name).toMatch(/^M\d+$/);
    expect((STREET_WORDS as readonly string[]).includes(s.word)).toBe(false);
    expect(names.has(s.name)).toBe(false);
    names.add(s.name);
  }
  for (const s of streets) if (s.cls !== 'motorway') expect(s.name).not.toMatch(/^M\d+$/);
}

describe('motorways downstream', () => {
  it('size 6000 seed 1: streets avoid motorway nodes, no frontage, M names', () => {
    const D = downstream(1, 6000);
    checkDownstream(D);
  }, 60000);
  it('full size seed 1: streets avoid motorway nodes, no frontage, M names', () => {
    const D = downstream(1, 15000);
    checkDownstream(D);
  }, 120000);
});
