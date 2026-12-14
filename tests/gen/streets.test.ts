import { describe, it, expect, beforeAll } from 'vitest';
import { buildToStreets, checkConsistent, checkMotorwayClearance, checkPlanar, graphHash } from './helpers';
import { dist, polylineLength, pointAtChainage } from '../../src/core/geom';
import type { DistrictType, GEdge } from '../../src/model/types';
import type { Vec2 } from '../../src/core/geom';

type Built = ReturnType<typeof buildToStreets>;
const DEG = 180 / Math.PI;

const midDistrict = (b: Built, e: GEdge): number => {
  const p = pointAtChainage(e.pts, polylineLength(e.pts) / 2).pt;
  return b.districtAt(p.x, p.y);
};
const isStreet = (e: GEdge): boolean => e.cls === 'local' || e.cls === 'lane';
function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return dist(p, { x: a.x + dx * k, y: a.y + dy * k });
}

/**
 * Block sides: maximal chains of local edges through nodes with exactly two road (non-lane,
 * non-footpath) edges, ending at road junctions (>= 3 road edges) at both ends. Keyed by the
 * district of the chain's first edge midpoint.
 */
function blockSides(b: Built): Map<number, number[]> {
  const g = b.g;
  const roadDeg = (n: number): number => g.edgesAt(n).filter((id) => g.edges[id].cls !== 'lane' && g.edges[id].cls !== 'footpath').length;
  const seen = new Uint8Array(g.edges.length);
  const out = new Map<number, number[]>();
  for (const e0 of g.edges) {
    if (e0.cls !== 'local' || seen[e0.id]) continue;
    seen[e0.id] = 1;
    let len = polylineLength(e0.pts);
    let ok = true;
    for (const start of [e0.a, e0.b]) {
      let n = start, prev = e0.id;
      for (;;) {
        const d = roadDeg(n);
        if (d !== 2) { if (d < 3) ok = false; break; }
        const next = g.edgesAt(n).find((id) => id !== prev && g.edges[id].cls !== 'lane' && g.edges[id].cls !== 'footpath');
        if (next === undefined || g.edges[next].cls !== 'local' || seen[next]) { if (next === undefined) ok = false; break; }
        seen[next] = 1;
        len += polylineLength(g.edges[next].pts);
        const ne = g.edges[next];
        n = ne.a === n ? ne.b : ne.a;
        prev = next;
      }
    }
    if (!ok) continue;
    const d = midDistrict(b, e0);
    if (d < 0) continue;
    const l = out.get(d);
    if (l) l.push(len); else out.set(d, [len]);
  }
  return out;
}

function districtsOf(b: Built, types: DistrictType[]): number[] {
  return b.districts.filter((d) => types.includes(d.type)).map((d) => d.id);
}

function meanBlockSide(b: Built, types: DistrictType[]): { mean: number; n: number } {
  const sides = blockSides(b);
  let s = 0, n = 0;
  for (const id of districtsOf(b, types)) for (const l of sides.get(id) ?? []) { s += l; n++; }
  return { mean: n ? s / n : 0, n };
}

/** Share of local edges (chord bearings, folded mod 90) within 10 deg of the best 1-deg bin. */
function orthoShare(edges: GEdge[]): number {
  const fold = edges.map((e) => {
    const p = e.pts[0], q = e.pts[e.pts.length - 1];
    const a = Math.atan2(q.y - p.y, q.x - p.x) * DEG;
    return ((a % 90) + 90) % 90;
  });
  let best = 0;
  for (let c = 0; c < 90; c++) {
    const n = fold.filter((f) => { const d = Math.abs(f - c); return Math.min(d, 90 - d) <= 10; }).length;
    best = Math.max(best, n);
  }
  return best / edges.length;
}

function cyclomatic(b: Built, id: number): number {
  const es = b.g.edges.filter((e) => e.cls === 'local' && midDistrict(b, e) === id);
  const parent = new Map<number, number>();
  const find = (x: number): number => { while (parent.get(x)! !== x) x = parent.get(x)!; return x; };
  for (const e of es) for (const n of [e.a, e.b]) if (!parent.has(n)) parent.set(n, n);
  let comps = parent.size;
  for (const e of es) {
    const ra = find(e.a), rb = find(e.b);
    if (ra !== rb) { parent.set(ra, rb); comps--; }
  }
  return es.length - parent.size + comps;
}

function checkGeneral(b: Built): void {
  const g = b.g;
  checkConsistent(g);
  checkPlanar(g);
  checkMotorwayClearance(g, b.underpasses);
  // connectivity: every node in the centre node's component
  const c = g.nearestNode(b.centre, b.size);
  expect(g.componentOf(c).size).toBe(g.nodes.length);
  // no street edge shorter than 15 m
  expect(g.edges.filter((e) => isStreet(e) && polylineLength(e.pts) < 15).map((e) => e.id)).toEqual([]);
  // No street edge in water or the rail corridor unless it is a bridge. Points on (or within 2 m,
  // the junction-clustering and despike tolerance, of) street edges that predate this stage are
  // exempt: the centre grid already reaches into terminus/station throats.
  const pre: Vec2[][] = b.preEdges.filter((e) => (e.cls === 'local' || e.cls === 'lane') && !e.bridge).map((e) => e.pts);
  const onPre = (p: Vec2): boolean => pre.some((pts) => pts.some((q, i) => i > 0 && segDist(p, pts[i - 1], q) < 2));
  const bad: number[] = [];
  for (const e of g.edges) {
    if (!isStreet(e) || e.bridge) continue;
    const L = polylineLength(e.pts);
    const n = Math.max(1, Math.ceil(L / 2));
    for (let i = 0; i <= n; i++) {
      const p = pointAtChainage(e.pts, (L * i) / n).pt;
      if ((b.w.isWater(p.x, p.y) || b.rail.corridor(p.x, p.y)) && !onPre(p)) { bad.push(e.id); break; }
    }
  }
  expect(bad).toEqual([]);
  // every non-centre land district of at least 1 km2 gets local streets
  const count = new Map<number, number>();
  for (const e of g.edges) if (e.cls === 'local') { const d = midDistrict(b, e); count.set(d, (count.get(d) ?? 0) + 1); }
  for (const d of b.districts) if (d.area >= 1e6) expect(count.get(d.id) ?? 0, `district ${d.id} ${d.type}`).toBeGreaterThan(5);
}

function checkCharacter(b: Built): void {
  const g = b.g;
  // tenement: orthogonal bearings per district, mean block side 80-160 m
  for (const id of districtsOf(b, ['tenement'])) {
    const es = g.edges.filter((e) => e.cls === 'local' && midDistrict(b, e) === id);
    if (es.length < 10) continue;
    expect(orthoShare(es), `tenement district ${id}`).toBeGreaterThanOrEqual(0.7);
  }
  const ten = meanBlockSide(b, ['tenement']);
  if (ten.n) {
    expect(ten.mean).toBeGreaterThanOrEqual(80);
    expect(ten.mean).toBeLessThanOrEqual(160);
  }
  // villa: curving streets
  const villa = g.edges.filter((e) => e.cls === 'local' && districtsOf(b, ['villa']).includes(midDistrict(b, e)));
  if (villa.length) {
    const curv = villa.reduce((s, e) => s + dist(e.pts[0], e.pts[e.pts.length - 1]) / polylineLength(e.pts), 0) / villa.length;
    expect(curv).toBeLessThan(0.97);
  }
  // estate: >= 25% dead ends among nodes in each estate district
  for (const id of districtsOf(b, ['estate'])) {
    const ns = g.nodes.filter((n) => b.districtAt(n.x, n.y) === id && g.degree(n.id) > 0);
    expect(ns.filter((n) => g.degree(n.id) === 1).length / ns.length, `estate district ${id}`).toBeGreaterThanOrEqual(0.25);
  }
  // scheme: at least one loop per district
  for (const id of districtsOf(b, ['scheme'])) expect(cyclomatic(b, id), `scheme district ${id}`).toBeGreaterThanOrEqual(1);
  // industrial/docks: coarse grid
  const ind = meanBlockSide(b, ['industrial', 'docks']);
  if (ind.n) expect(ind.mean).toBeGreaterThanOrEqual(180);
  // lanes exist behind tenement/terrace rows only
  const lanes = g.edges.filter((e) => e.cls === 'lane');
  expect(lanes.length).toBeGreaterThan(0);
  for (const e of lanes) expect(['tenement', 'terrace']).toContain(b.districts[midDistrict(b, e)]?.type);
}

describe('local streets (size 6000)', () => {
  for (const seed of [1, 2]) {
    describe(`seed ${seed}`, () => {
      let b: Built;
      beforeAll(() => { b = buildToStreets(seed, 6000); }, 20000);
      it('is planar, connected, clear of barriers, no short streets', () => checkGeneral(b));
      it('has per-type character', () => {
        const types = new Set(b.districts.map((d) => d.type));
        for (const t of ['tenement', 'villa', 'industrial', 'docks'] as const) expect(types.has(t)).toBe(true);
        checkCharacter(b);
      });
    });
  }
  it('is deterministic', () => {
    expect(graphHash(buildToStreets(1, 6000).g)).toBe(graphHash(buildToStreets(1, 6000).g));
  }, 20000);
});

// Pittsburgh-like: the link canal cuts the wedge, so the streets beyond it must bridge it
describe('local streets (full size, seed 8, Pittsburgh-like)', () => {
  let b: Built;
  beforeAll(() => { b = buildToStreets(8, 15000); }, 60000);
  it('is planar, connected, clear of barriers, no short streets', () => checkGeneral(b), 30000);
});

describe('local streets (full size, seed 1)', () => {
  let b: Built;
  beforeAll(() => { b = buildToStreets(1, 15000); }, 30000);
  it('is planar, connected, clear of barriers, no short streets', () => checkGeneral(b), 30000);
  it('has per-type character including schemes and estates', () => {
    const types = new Set(b.districts.map((d) => d.type));
    for (const t of ['tenement', 'terrace', 'villa', 'scheme', 'estate', 'industrial', 'docks'] as const) expect(types.has(t)).toBe(true);
    checkCharacter(b);
  }, 30000);
});
