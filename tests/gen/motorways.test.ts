import { describe, it, expect, beforeAll } from 'vitest';
import { buildToDistricts, buildToNames, checkMotorwayClearance, graphHash, improperCrossings } from './helpers';
import { buildPlots } from '../../src/gen/plots';
import { RoadGraph } from '../../src/gen/roadgraph';
import { buildMotorways, chooseInterchanges, CONN_FAR } from '../../src/gen/motorways';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { placeCentre, buildCentreGrid } from '../../src/gen/centre';
import { buildMainRoads } from '../../src/gen/mainroads';
import { minRadius } from '../../src/gen/router';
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

/** Bearing (degrees, -180..180, y south) from the grid centre to p. */
function bearingFrom(gridPolygon: Vec2[], p: Vec2): number {
  const c = { x: (gridPolygon[0].x + gridPolygon[2].x) / 2, y: (gridPolygon[0].y + gridPolygon[2].y) / 2 };
  return (Math.atan2(p.y - c.y, p.x - c.x) * 180) / Math.PI;
}
const angleGap = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

/** Pairs of non-adjacent segments of a polyline that intersect (a route crossing itself). */
function selfCrossings(pts: Vec2[]): string[] {
  const out: string[] = [];
  for (let i = 1; i < pts.length; i++) {
    for (let j = i + 2; j < pts.length; j++) {
      const r = segIntersect(pts[i - 1], pts[i], pts[j - 1], pts[j]);
      if (r && dist(r.pt, pts[i]) > 1e-6 && dist(r.pt, pts[j - 1]) > 1e-6) out.push(`${i}x${j} at ${r.pt.x.toFixed(0)},${r.pt.y.toFixed(0)}`);
    }
  }
  return out;
}

/** Spur far ends (the end not on the inner motorway), checking one end joins the inner. */
function spurEnds(b: B): Vec2[] {
  const { g, motorRoutes } = b;
  const [inner, ...spurs] = motorRoutes;
  const innerNodes = new Set(walk(g, inner).nodes.map((n) => n.id));
  return spurs.map((r) => {
    const wr = walk(g, r);
    const ends = [wr.nodes[0].id, wr.nodes[wr.nodes.length - 1].id];
    expect(ends.filter((n) => innerNodes.has(n)).length).toBe(1);
    return innerNodes.has(ends[0]) ? wr.pts[wr.pts.length - 1] : wr.pts[0];
  });
}

/** Every route: no self-crossing, both ends of the inner and the far end of each spur on the boundary, >= 1 spur. */
function checkRouteBasics(b: B): void {
  const { g, size, motorRoutes } = b;
  expect(motorRoutes.length).toBeGreaterThanOrEqual(2);
  motorRoutes.forEach((r, i) => expect(selfCrossings(walk(g, r).pts), `route ${i} crosses itself`).toEqual([]));
  const wi = walk(g, motorRoutes[0]);
  expect(boundaryDist(wi.pts[0], size)).toBeLessThanOrEqual(50);
  expect(boundaryDist(wi.pts[wi.pts.length - 1], size)).toBeLessThanOrEqual(50);
  for (const p of spurEnds(b)) expect(boundaryDist(p, size)).toBeLessThanOrEqual(50);
  // width and class; the routes cover every motorway edge
  const all = new Set(motorRoutes.flat());
  for (const id of all) { expect(g.edges[id].cls).toBe('motorway'); expect(g.edges[id].width).toBe(24); }
  for (const e of g.edges) if (e.cls === 'motorway') expect(all.has(e.id), `motorway edge ${e.id} in a route${g.isRemoved(e.id) ? ' (removed)' : ''}`).toBe(true);
}

/** Terrain to buildMotorways alone (no later stage), with the removed-edge count and edge count just before it. */
function motorStage(seed: number, size: number, hooks: { failSpurConnectors?: boolean } = {}) {
  const t = generateTerrain(seed, size), w = generateWater(seed, t);
  const pc = placeCentre(seed, t, w);
  const g = new RoadGraph(size);
  buildCentreGrid(seed, t, pc.centre, pc.gridAngle, g, w.isOpenWater);
  buildMainRoads(seed, t, w, pc.centre, g, pc.gridPolygon);
  const removed = (): number => g.edges.filter((e) => g.isRemoved(e.id)).length;
  const r0 = removed(), n0 = g.edges.length;
  const m = buildMotorways(seed, t, w, pc.gridPolygon, g, hooks);
  return { g, m, size, n0, newlyRemoved: removed() - r0 };
}

/**
 * After buildMotorways: no edge it added or split is left removed (nothing was added then taken away), unless
 * `allowRemoved`; the routes cover every live motorway edge; each connector is live, at most CONN_FAR long, and
 * no main edge the stage made ends in a stub (a degree-1 node off the map edge: a connector left by a dropped spur).
 */
function checkMotorStage(r: ReturnType<typeof motorStage>, allowRemoved = false): void {
  const { g, m, size, n0 } = r;
  if (!allowRemoved) expect(r.newlyRemoved, `removed edges after buildMotorways (${m.dropped.join('; ')})`).toBe(0);
  const inRoutes = new Set(m.routes.flat());
  for (const e of g.edges) if (e.cls === 'motorway' && !g.isRemoved(e.id)) expect(inRoutes.has(e.id), `motorway edge ${e.id} in a route`).toBe(true);
  for (const ids of m.connectors) {
    expect(ids.length).toBeGreaterThan(0);
    for (const id of ids) { expect(g.isRemoved(id)).toBe(false); expect(g.edges[id].cls).toBe('main'); }
    expect(ids.reduce((n, id) => n + polylineLength(g.edges[id].pts), 0)).toBeLessThanOrEqual(CONN_FAR + 1);
  }
  const stubs: string[] = [];
  for (let id = n0; id < g.edges.length; id++) {
    const e = g.edges[id];
    if (e.cls !== 'main' || g.isRemoved(id)) continue;
    for (const n of [e.a, e.b]) if (g.degree(n) === 1 && boundaryDist(g.nodes[n], size) > 1) stubs.push(`edge ${id} node ${n}`);
  }
  expect(stubs, 'main stubs left by the motorway stage').toEqual([]);
}

/** Grid sides (0 north, 1 east, 2 south, 3 west) the inner motorway runs beside, 300-1000 m off the grid. */
function innerSides(b: B): number[] {
  const { g, gridPolygon, motorRoutes } = b;
  const wi = walk(g, motorRoutes[0]);
  const [p0, p1, , p3] = gridPolygon;
  const u = norm({ x: p1.x - p0.x, y: p1.y - p0.y }), v = norm({ x: p3.x - p0.x, y: p3.y - p0.y });
  const hu = dist(p0, p1) / 2, hv = dist(p0, p3) / 2;
  const c = { x: (p0.x + gridPolygon[2].x) / 2, y: (p0.y + gridPolygon[2].y) / 2 };
  const frame = (p: Vec2) => ({ a: (p.x - c.x) * u.x + (p.y - c.y) * u.y, b: (p.x - c.x) * v.x + (p.y - c.y) * v.y });
  const L = polylineLength(wi.pts);
  const bySide: Vec2[][] = [[], [], [], []];
  for (let s = 0; s <= L; s += 25) {
    const p = pointAtChainage(wi.pts, s).pt, f = frame(p);
    if (f.b < -hv && Math.abs(f.a) < hu * 0.5) bySide[0].push(p);
    if (f.a > hu && Math.abs(f.b) < hv * 0.5) bySide[1].push(p);
    if (f.b > hv && Math.abs(f.a) < hu * 0.5) bySide[2].push(p);
    if (f.a < -hu && Math.abs(f.b) < hv * 0.5) bySide[3].push(p);
  }
  const sides: number[] = [];
  bySide.forEach((ps, i) => {
    if (ps.length <= 5) return;
    sides.push(i);
    for (const p of ps) {
      expect(polyDist(p, gridPolygon), `seed ${b.seed} side ${i}`).toBeGreaterThanOrEqual(300);
      expect(polyDist(p, gridPolygon), `seed ${b.seed} side ${i}`).toBeLessThanOrEqual(1000);
    }
  });
  return sides;
}

/** Full-size inner motorway: on 1-2 adjacent grid sides, ends on the boundary, <= 1 square river bridge. */
function checkInner(b: B): void {
  const { g, motorRoutes } = b;
  checkRouteBasics(b);
  const [inner] = motorRoutes;

  const sides = innerSides(b);
  expect(sides.length).toBeGreaterThanOrEqual(1);
  expect(sides.length).toBeLessThanOrEqual(2);
  if (sides.length === 2) expect([1, 3]).toContain(sides[1] - sides[0]);

  // crosses the river at most once, on a bridge, square-on (within 30 deg of square)
  const river = riverLine(b);
  let rc = 0;
  for (const id of inner) {
    const e = g.edges[id];
    for (let i = 1; i < e.pts.length; i++) {
      for (let j = 1; j < river.length; j++) {
        if (!segIntersect(e.pts[i - 1], e.pts[i], river[j - 1], river[j])) continue;
        rc++;
        expect(e.bridge).toBe(true);
        const d1 = norm({ x: e.pts[i].x - e.pts[i - 1].x, y: e.pts[i].y - e.pts[i - 1].y });
        const d2 = norm({ x: river[j].x - river[j - 1].x, y: river[j].y - river[j - 1].y });
        expect(Math.abs(d1.x * d2.y - d1.y * d2.x), 'river crossing angle').toBeGreaterThanOrEqual(Math.sin(Math.PI / 3) - 1e-9);
      }
    }
  }
  expect(rc).toBeLessThanOrEqual(1);
  // every motorway edge in water is a bridge
  for (const e of g.edges) {
    if (e.cls !== 'motorway' || e.bridge) continue;
    const l = polylineLength(e.pts);
    for (let s = 12; s <= l - 12; s += 5) { const p = pointAtChainage(e.pts, s).pt; expect(b.w.isWater(p.x, p.y), `seed ${b.seed} motorway ${e.id} wet at ${p.x.toFixed(0)},${p.y.toFixed(0)}`).toBe(false); }
  }
}

/** Full-size spurs: 3-4, over 1 km, from the inner motorway to the boundary, pairwise >= 60 deg apart. */
function checkSpurs(b: B): void {
  const { g, gridPolygon, motorRoutes } = b;
  // 3-4 spurs, over 1 km long, pairwise >= 60 deg apart (bearing of the far end from the grid centre)
  const far = spurEnds(b);
  expect(far.length).toBeGreaterThanOrEqual(3);
  expect(far.length).toBeLessThanOrEqual(4);
  for (const r of motorRoutes.slice(1)) expect(polylineLength(walk(g, r).pts)).toBeGreaterThan(1000);
  const brg = far.map((p) => bearingFrom(gridPolygon, p));
  for (let i = 0; i < brg.length; i++) for (let j = i + 1; j < brg.length; j++) expect(angleGap(brg[i], brg[j]), `spurs ${i},${j}`).toBeGreaterThanOrEqual(60);
  // and >= 30 deg (INNER_END_SEP) from the bearings of the inner motorway's own ends
  const wi = walk(g, motorRoutes[0]);
  for (const end of [wi.pts[0], wi.pts[wi.pts.length - 1]]) {
    for (let i = 0; i < brg.length; i++) expect(angleGap(brg[i], bearingFrom(gridPolygon, end)), `spur ${i} vs inner end`).toBeGreaterThanOrEqual(30);
  }
  // spurs run fairly straight out: path length <= 1.35 x the chord from branch to boundary
  for (const r of motorRoutes.slice(1)) {
    const w = walk(g, r);
    expect(polylineLength(w.pts) / dist(w.pts[0], w.pts[w.pts.length - 1]), 'spur sinuosity').toBeLessThanOrEqual(1.35);
  }
}

function checkRadius(b: B): void {
  const { g, motorRoutes } = b;
  // curve radius on every route (300 m by construction; 285 allows for snapping and simplification)
  motorRoutes.forEach((r, i) => expect(minRadius(walk(g, r).pts), `route ${i} radius`).toBeGreaterThanOrEqual(285));
}

function checkAccess(b: B): void {
  const { g, motorRoutes } = b;
  const mNodes = new Set<number>();
  for (const e of g.edges) if (e.cls === 'motorway') { mNodes.add(e.a); mNodes.add(e.b); }
  // interchanges join only motorway and main edges; every motorway node of degree > 2 is one
  for (const n of mNodes) {
    for (const eid of g.edgesAt(n)) expect(['motorway', 'main']).toContain(g.edges[eid].cls);
  }
  motorRoutes.forEach((r, ri) => {
    const w = walk(g, r);
    const ics = interchanges(g, w);
    expect(ics.length).toBeGreaterThanOrEqual(1);
    for (let i = 1; i < ics.length; i++) {
      const at = g.nodes[ics[i].id];
      expect(ics[i].s - ics[i - 1].s, `route ${ri} interchanges ${i - 1},${i} near ${at.x.toFixed(0)},${at.y.toFixed(0)}`).toBeGreaterThanOrEqual(1200);
    }
    // no stretch over 3.5 km without an interchange, boundary ends included
    const first = w.nodes[0], last = w.nodes[w.nodes.length - 1];
    const marks = [...(g.degree(first.id) > 2 ? [] : [first]), ...ics, ...(g.degree(last.id) > 2 ? [] : [last])];
    for (let i = 1; i < marks.length; i++) expect(marks[i].s - marks[i - 1].s, `route gap ${i}`).toBeLessThanOrEqual(3500);
    gapLog.push(marks.slice(1).map((m, i) => ((m.s - marks[i].s) / 1000).toFixed(2)).join(' '));
  });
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

describe('selfCrossings (test helper)', () => {
  it('finds a loop and passes a bend', () => {
    expect(selfCrossings([P(0, 0), P(100, 0), P(100, 100), P(50, -50)]).length).toBe(1);
    expect(selfCrossings([P(0, 0), P(100, 0), P(100, 100), P(0, 100)])).toEqual([]);
  });
});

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

describe('motorways, full size seeds 1-6', () => {
  const FULL = [1, 2, 3, 4, 5, 6];
  const built = new Map<number, B>();
  beforeAll(() => {
    for (const seed of FULL) built.set(seed, buildToDistricts(seed, 15000));
  }, 240000);
  it('inner motorway on 1-2 adjacent grid sides; ends at the boundary; ≤1 river crossing', () => {
    for (const seed of FULL) {
      const b = built.get(seed)!;
      checkInner(b);
      console.log(`INNER seed ${seed}: sides ${innerSides(b).join(',')}`);
    }
  });
  it('3-4 spurs, pairwise ≥ 60° apart and ≥ 30° from the inner motorway\'s ends, reaching the boundary, sinuosity ≤ 1.35', () => { for (const seed of FULL) checkSpurs(built.get(seed)!); });
  it('directions vary across seeds', () => {
    const sectors = new Set<number>();
    for (const seed of FULL) {
      const b = built.get(seed)!;
      for (const p of spurEnds(b)) sectors.add(Math.floor((((bearingFrom(b.gridPolygon, p) + 360 + 22.5) % 360) / 45)) % 8);
    }
    console.log(`spur sectors: ${[...sectors].sort().join(',')}`);
    expect(sectors.size).toBeGreaterThanOrEqual(6);
  });
  it('minRadius ≥ 285 m on every motorway route', () => { for (const seed of FULL) checkRadius(built.get(seed)!); });
  it('limited access, grade separation, connectivity', () => {
    for (const seed of FULL) { checkAccess(built.get(seed)!); console.log(`GAPS seed ${seed}: ${gapLog.splice(0).join(' | ')}`); }
  }, 120000);
  it('no edge added then removed; connectors live and ≤ CONN_FAR; no inner interchange gap left open', () => {
    for (const seed of FULL) {
      const r = motorStage(seed, 15000);
      checkMotorStage(r);
      expect(r.m.dropped.filter((d) => d.startsWith('inner: interchange gap')), `seed ${seed}`).toEqual([]);
    }
  }, 120000);
  it('adds under 0.5 s', async () => {
    const { buildMotorways } = await import('../../src/gen/motorways');
    const { generateTerrain } = await import('../../src/gen/terrain');
    const { generateWater } = await import('../../src/gen/water');
    const { placeCentre, buildCentreGrid } = await import('../../src/gen/centre');
    const { buildMainRoads } = await import('../../src/gen/mainroads');
    const t = generateTerrain(1, 15000), w = generateWater(1, t);
    const pc = placeCentre(1, t, w);
    const g = new RoadGraph(15000);
    buildCentreGrid(1, t, pc.centre, pc.gridAngle, g, w.isOpenWater);
    buildMainRoads(1, t, w, pc.centre, g, pc.gridPolygon);
    const t0 = performance.now();
    buildMotorways(1, t, w, pc.gridPolygon, g);
    const ms = performance.now() - t0;
    console.log(`buildMotorways ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(500);
  }, 60000);
});

describe('motorways, size 6000 seeds 1-8', () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`seed ${seed}: routes reach the boundary without crossing themselves; access, grade separation (no unbridged crossing), connectivity`, () => {
      const b = buildToDistricts(seed, 6000);
      checkRouteBasics(b);
      checkAccess(b);
      gapLog.splice(0);
      checkMotorStage(motorStage(seed, 6000));
    }, 60000);
  }
});

describe('motorways: a spur dropped after it was added', () => {
  it('takes its connectors with it (forced: every spur\'s connectors fail)', () => {
    for (const [seed, size] of [[1, 6000], [2, 15000]]) {
      const r = motorStage(seed, size, { failSpurConnectors: true });
      expect(r.m.dropped.some((d) => /^spur .* interchange gap not closed$/.test(d)), r.m.dropped.join('; ')).toBe(true);
      expect(r.newlyRemoved).toBeGreaterThan(0);
      checkMotorStage(r, true);
      // every removed edge is a motorway or a main road the stage made (a connector)
      for (const e of r.g.edges) if (r.g.isRemoved(e.id)) expect(e.cls === 'motorway' || (e.cls === 'main' && e.id >= r.n0), `removed ${e.cls} ${e.id}`).toBe(true);
    }
  }, 120000);
});

describe('motorways determinism', () => {
  it('two runs give the same graph (size 6000 and full size)', () => {
    for (const size of [6000, 15000]) expect(graphHash(buildToDistricts(1, size).g)).toBe(graphHash(buildToDistricts(1, size).g));
  }, 60000);
});

describe('motorways in small cities', () => {
  for (const size of [3000, 4000]) {
    for (const seed of [1, 2, 5, 7]) {
      it(`have an interchange, at least 1 spur, no self-crossing and are reachable from the centre (seed ${seed}, size ${size})`, () => {
        const b = buildToDistricts(seed, size);
        const { g } = b;
        const motor = g.edges.filter((e) => e.cls === 'motorway' && !g.isRemoved(e.id));
        expect(motor.length).toBeGreaterThan(0);
        const comp = g.componentOf(g.nearestNode(b.centre, 300));
        expect(motor.filter((e) => !(comp.has(e.a) && comp.has(e.b))).length).toBe(0);
        // interchanges join only motorway and main edges
        for (const e of motor) for (const n of [e.a, e.b]) for (const id of g.edgesAt(n)) expect(['motorway', 'main']).toContain(g.edges[id].cls);
        // at least one spur; no route crosses itself; ends on the boundary
        checkRouteBasics(b);
      }, 60_000); // builds a city: slow under a full parallel run
    }
  }
  it('stays reachable in the finished city (seed 7, size 4000)', () => {
    const c = runPipeline(7, { size: 4000 }) as Required<Pipeline>;
    const g = c.g;
    const comp = g.componentOf(g.nearestNode(c.centre, 300));
    expect(g.edges.filter((e) => e.cls === 'motorway' && !g.isRemoved(e.id) && !(comp.has(e.a) && comp.has(e.b))).length).toBe(0);
  }, 60_000); // builds a city: slow under a full parallel run
});

function downstream(seed: number, size: number) {
  const b = buildToNames(seed, size);
  const res = buildPlots(seed, {
    size, terrain: b.t, roads: b.g, streets: b.streets, districts: b.districts, districtAt: b.districtAt,
    isWater: b.w.isWater, corridor: b.rail.corridor, rail: b.rail, centre: b.centre, gridAngle: b.gridAngle,
    universities: b.universities,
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
