import { describe, it, expect } from 'vitest';
import { GRID_DU, gridDims, layoutCourses } from '../../src/gen/courses';
import type { Course, Courses, Edge } from '../../src/gen/courses';
import { dist, pointAtChainage, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const RAD2DEG = 180 / Math.PI;
const SEEDS = Array.from({ length: 48 }, (_, i) => i + 1);
const kOf = (size: number): number => Math.min(1, size / 15000);

/** Angle (degrees, [0, 180]) between two points as seen from the map middle. */
function gapAroundMiddle(a: Vec2, b: Vec2, size: number): number {
  const m = size / 2;
  const aa = Math.atan2(a.y - m, a.x - m), bb = Math.atan2(b.y - m, b.x - m);
  let d = Math.abs(aa - bb) % (2 * Math.PI);
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d * RAD2DEG;
}

function cornerDist(p: Vec2, size: number): number {
  return Math.min(dist(p, { x: 0, y: 0 }), dist(p, { x: size, y: 0 }), dist(p, { x: 0, y: size }), dist(p, { x: size, y: size }));
}

function onEdge(p: Vec2, e: Edge, size: number): boolean {
  const eps = 1e-6;
  if (e === 0) return Math.abs(p.y) < eps;
  if (e === 1) return Math.abs(p.x - size) < eps;
  if (e === 2) return Math.abs(p.y - size) < eps;
  return Math.abs(p.x) < eps;
}

const edgeDist = (p: Vec2, size: number): number => Math.min(p.x, p.y, size - p.x, size - p.y);
const course = (c: Courses, id: Course['id']): Course | undefined => c.courses.find((q) => q.id === id);
const river = (c: Courses): Course => c.courses[0];
const nearestCourse = (c: Courses, p: Vec2): number => Math.min(...c.courses.map((q) => projectToPolyline(q.pts, p).dist));

/** Every point beyond 1 km x k (chainage) of either end is >= 300 m x k off the map edges. */
function edgeViolations(pts: Vec2[], size: number): number {
  const k = kOf(size);
  let s = 0, bad = 0;
  const L = polylineLength(pts);
  for (let i = 0; i < pts.length; i++) {
    if (i > 0) s += dist(pts[i - 1], pts[i]);
    if (s < 1000 * k || s > L - 1000 * k) continue;
    if (edgeDist(pts[i], size) < 300 * k - 1e-6) bad++;
  }
  return bad;
}

describe('layoutCourses', () => {
  it('entry and exit on different edges, >=90 deg apart round the middle, >=15% size from corners', () => {
    for (const size of [15000, 6000, 4000]) {
      for (const seed of SEEDS) {
        const c = layoutCourses(seed, size);
        const tag = `seed ${seed} size ${size}`;
        const ends = [...c.entry, c.exit];
        expect(c.entry.length, tag).toBe(c.kind === 'pittsburgh' ? 2 : 1);
        for (const e of ends) {
          expect(onEdge(e.p, e.edge, size), tag).toBe(true);
          expect(cornerDist(e.p, size), tag).toBeGreaterThanOrEqual(0.15 * size);
        }
        for (let i = 0; i < ends.length; i++) {
          for (let j = i + 1; j < ends.length; j++) {
            expect(ends[i].edge, tag).not.toBe(ends[j].edge);
            expect(gapAroundMiddle(ends[i].p, ends[j].p, size), tag).toBeGreaterThanOrEqual(90);
          }
        }
        // the courses start and end where the entries and exit say
        expect(dist(river(c).pts[0], c.entry[0].p), tag).toBeLessThan(1e-6);
        expect(dist(river(c).pts[river(c).pts.length - 1], c.exit.p), tag).toBeLessThan(1e-6);
      }
    }
  });

  it('main course passes within 15% size of the middle; no point within 300 m x k of an edge beyond 1 km x k of its ends', () => {
    for (const size of [15000, 6000, 4000]) {
      const mid = { x: size / 2, y: size / 2 };
      for (const seed of SEEDS) {
        const c = layoutCourses(seed, size);
        const tag = `seed ${seed} size ${size}`;
        expect(projectToPolyline(river(c).pts, mid).dist, tag).toBeLessThanOrEqual(0.15 * size);
        for (const q of c.courses) {
          if (q.id === 'river' || q.id === 'river-b') expect(edgeViolations(q.pts, size), `${tag} ${q.id}`).toBe(0);
          else expect(Math.min(...q.pts.map((p) => edgeDist(p, size))), `${tag} ${q.id}`).toBeGreaterThanOrEqual(300 * kOf(size) - 1e-6);
          for (let i = 1; i < q.pts.length; i++) expect(dist(q.pts[i - 1], q.pts[i]), `${tag} ${q.id} spacing`).toBeLessThanOrEqual(55);
        }
        expect(c.fall, tag).toBeGreaterThanOrEqual(15);
        expect(c.fall, tag).toBeLessThanOrEqual(25);
      }
    }
  });

  it('coverage over seeds 1-48 at 15000', () => {
    const size = 15000;
    const entryEdges = new Set<Edge>(), exitEdges = new Set<Edge>(), signs = new Set<number>();
    let adjacent = 0, opposite = 0, pitt = 0;
    for (const seed of SEEDS) {
      const c = layoutCourses(seed, size);
      for (const e of c.entry) entryEdges.add(e.edge);
      exitEdges.add(c.exit.edge);
      signs.add(c.cityNormalSign);
      if (c.kind === 'pittsburgh') pitt++;
      else if ((c.entry[0].edge - c.exit.edge + 4) % 2 === 0) opposite++;
      else adjacent++;
    }
    expect([...entryEdges].sort()).toEqual([0, 1, 2, 3]);
    expect([...exitEdges].sort()).toEqual([0, 1, 2, 3]);
    expect(adjacent).toBeGreaterThan(0);
    expect(opposite).toBeGreaterThan(0);
    expect(pitt / SEEDS.length).toBeGreaterThanOrEqual(0.12);
    expect(pitt / SEEDS.length).toBeLessThanOrEqual(0.40);
    expect([...signs].sort()).toEqual([-1, 1]);
  });

  it('Pittsburgh-like: three reaches, confluence near the middle, anchor on the point between the upstream rivers', () => {
    let seen = 0;
    for (const size of [15000, 6000]) {
      const k = kOf(size);
      for (const seed of SEEDS) {
        const c = layoutCourses(seed, size);
        if (c.kind !== 'pittsburgh') continue;
        seen++;
        const tag = `seed ${seed} size ${size}`;
        const a = river(c), b = course(c, 'river-b')!;
        expect(b, tag).toBeDefined();
        expect(new Set([...c.entry.map((e) => e.edge), c.exit.edge]).size, tag).toBe(3);
        expect(dist(c.confluence!, { x: size / 2, y: size / 2 }), tag).toBeLessThanOrEqual(0.15 * size);
        // river-b ends at the confluence, which lies on 'river' at joinS
        expect(dist(b.pts[b.pts.length - 1], c.confluence!), tag).toBeLessThan(1e-6);
        expect(dist(pointAtChainage(a.pts, b.joinS!).pt, c.confluence!), tag).toBeLessThan(1);
        expect(b.widthScale, tag).toBeCloseTo(0.7, 5);
        // on the point: left of one upstream river and right of the other (looking downstream), upstream of the confluence
        const pa = projectToPolyline(a.pts, c.anchor), pb = projectToPolyline(b.pts, c.anchor);
        expect(pa.side, tag).toBe(c.cityNormalSign);
        expect(pb.side, tag).toBe(-c.cityNormalSign as 1 | -1);
        expect(pa.s, tag).toBeLessThan(b.joinS!);
        const d = nearestCourse(c, c.anchor);
        expect(d, tag).toBeGreaterThanOrEqual(780 * k);
        expect(d, tag).toBeLessThanOrEqual(980 * k);
        const tribs = c.courses.filter((q) => q.id.startsWith('tributary'));
        expect(tribs.length, tag).toBeLessThanOrEqual(1);
        // the small tributary is on the far bank (opposite the city), as its id says
        for (const tr of tribs) {
          expect(tr.id, tag).toBe('tributary-far');
          for (const p of tr.pts.slice(0, -1)) expect(projectToPolyline(a.pts, p).side, tag).toBe(-c.cityNormalSign as 1 | -1);
        }
      }
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('Glasgow-like: anchor 880 m x k off the river on the city bank; Kelvin-like and Cart-like tributaries', () => {
    for (const size of [15000, 6000, 4000, 3000]) {
      const k = kOf(size);
      for (const seed of SEEDS) {
        const c = layoutCourses(seed, size);
        if (c.kind !== 'glasgow') continue;
        const tag = `seed ${seed} size ${size}`;
        const r = river(c);
        const pa = projectToPolyline(r.pts, c.anchor);
        expect(pa.side, tag).toBe(c.cityNormalSign);
        expect(nearestCourse(c, c.anchor), tag).toBeGreaterThanOrEqual(780 * k);
        expect(nearestCourse(c, c.anchor), tag).toBeLessThanOrEqual(980 * k);
        const city = course(c, 'tributary-city')!, far = course(c, 'tributary-far')!;
        expect(city, tag).toBeDefined();
        expect(far, tag).toBeDefined();
        // stage-1 distances along chainage: city mouth 2-2.8 km x k below the grid's downstream edge, far mouth
        // >= 1 km x k further downstream
        const gridDown = pa.s + (gridDims(size).nu * GRID_DU) / 2;
        // (the anchor projects onto the polyline within a few metres of the chainage it was offset from)
        expect(city.joinS! - gridDown, tag).toBeGreaterThanOrEqual(2000 * k - 25);
        expect(city.joinS! - gridDown, tag).toBeLessThanOrEqual(2800 * k + 25);
        expect(far.joinS! - city.joinS!, tag).toBeGreaterThanOrEqual(1000 * k);
        for (const [t, bank] of [[city, c.cityNormalSign], [far, -c.cityNormalSign]] as const) {
          expect(t.halfWidth, tag).toBeGreaterThanOrEqual(250 * k);
          expect(t.halfWidth, tag).toBeLessThanOrEqual(400 * k);
          const mouth = t.pts[t.pts.length - 1];
          expect(dist(mouth, pointAtChainage(r.pts, t.joinS!).pt), tag).toBeLessThan(1e-6);
          // source on its bank, away from the river
          const src = projectToPolyline(r.pts, t.pts[0]);
          expect(src.side, `${tag} ${t.id}`).toBe(bank);
          expect(src.dist, `${tag} ${t.id}`).toBeGreaterThanOrEqual(2000 * k);
          // every point but the mouth on its bank
          for (const p of t.pts.slice(0, -1)) expect(projectToPolyline(r.pts, p).side, `${tag} ${t.id}`).toBe(bank);
          // joins at <= 70 deg to the flow
          const legFrom = pointAtChainage(t.pts, polylineLength(t.pts) - 300 * k).pt;
          const leg = { x: mouth.x - legFrom.x, y: mouth.y - legFrom.y };
          const flow = pointAtChainage(r.pts, t.joinS!).dir;
          const cos = (leg.x * flow.x + leg.y * flow.y) / Math.hypot(leg.x, leg.y);
          expect(Math.acos(Math.min(1, cos)) * RAD2DEG, `${tag} ${t.id}`).toBeLessThanOrEqual(70);
        }
      }
    }
  });

  it('fallback: a Pittsburgh-like draw whose point cannot hold the grid falls back to Glasgow-like', () => {
    let found: Courses | undefined;
    for (const size of [4000, 15000]) {
      for (let seed = 1; seed <= 200 && !found; seed++) {
        const c = layoutCourses(seed, size);
        if (c.kind === 'glasgow' && c.attempts > 1) found = c;
      }
    }
    if (!found) found = layoutCourses(1, 15000, { forcePittsburgh: true, wedgeMinDeg: 170 });
    expect(found.kind).toBe('glasgow');
    expect(found.attempts).toBeGreaterThan(1);
    // the forced-narrow hook always falls back, after the bounded tries
    const forced = layoutCourses(5, 4000, { forcePittsburgh: true, wedgeMinDeg: 170 });
    expect(forced.kind).toBe('glasgow');
    expect(forced.attempts).toBe(8);
    // and forcing without the narrow rule gives a Pittsburgh-like layout for some seed
    expect(SEEDS.some((s) => layoutCourses(s, 15000, { forcePittsburgh: true }).kind === 'pittsburgh')).toBe(true);
  });

  it('never throws at small sizes (3000, 4000, 6000; seeds 1-200)', () => {
    for (const size of [3000, 4000, 6000]) {
      for (let seed = 1; seed <= 200; seed++) {
        expect(() => layoutCourses(seed, size), `seed ${seed} size ${size}`).not.toThrow();
      }
    }
  });

  it('deterministic', () => {
    for (const [seed, size] of [[1, 15000], [7, 4000], [13, 6000]]) {
      expect(JSON.stringify(layoutCourses(seed, size))).toBe(JSON.stringify(layoutCourses(seed, size)));
    }
  });
});
