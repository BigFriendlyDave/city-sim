import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointAtChainage, polylineLength } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { heightAt } from '../../src/gen/terrain';
import type { City, GEdge } from '../../src/model/types';
import { placeLabel, stepsFrom, viewpointAt, viewpointFacing } from '../../src/street/walk';
import type { Viewpoint } from '../../src/street/types';

const cities: City[] = [];
beforeAll(() => {
  cities.push(generateCity(2, { size: 3000 }), generateCity(1, { size: 15000 }));
}, 300_000);

const angDiff = (a: number, b: number): number => {
  let d = (a - b) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  if (d < -Math.PI) d += 2 * Math.PI;
  return Math.abs(d);
};
const len = (e: GEdge): number => polylineLength(e.pts);
const degrees = (c: City): Map<number, number> => {
  const m = new Map<number, number>();
  for (const e of c.roads.edges) for (const n of e.a === e.b ? [e.a] : [e.a, e.b]) m.set(n, (m.get(n) ?? 0) + 1);
  return m;
};
const at = (e: GEdge, s: number, c: City): Viewpoint => {
  const v = viewpointAt(c, pointAtChainage(e.pts, s).pt)!;
  expect(v.edgeId).toBe(e.id);
  return v;
};
/** Distance from p to the nearest road point, by brute force over every segment. */
function bruteNearest(c: City, p: Vec2): number {
  let best = Infinity;
  for (const e of c.roads.edges)
    for (let i = 1; i < e.pts.length; i++) {
      const a = e.pts[i - 1], b = e.pts[i];
      const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
      const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
      best = Math.min(best, dist(p, { x: a.x + dx * t, y: a.y + dy * t }));
    }
  return best;
}

describe.each([0, 1])('street walk (city %i)', (k) => {
  const city = (): City => cities[k];

  it('snaps a point 5 m off a street onto it', () => {
    const c = city();
    const edges = c.roads.edges.filter((e) => len(e) > 60 && e.cls !== 'motorway').slice(0, 40);
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) {
      const { pt, dir } = pointAtChainage(e.pts, len(e) / 2);
      const q = { x: pt.x - dir.y * 5, y: pt.y + dir.x * 5 };
      const v = viewpointAt(c, q)!;
      expect(v).not.toBeNull();
      expect(dist(v.pos, q)).toBeLessThanOrEqual(bruteNearest(c, q) + 0.01);
      expect(dist(v.pos, q)).toBeLessThan(5.01);
      // the viewpoint lies on its edge at chainage s
      const on = c.roads.edges.find((x) => x.id === v.edgeId)!;
      expect(dist(pointAtChainage(on.pts, v.s).pt, v.pos)).toBeLessThan(0.01);
    }
  });

  it('gives null for a point more than 150 m from any road', () => {
    const c = city();
    let found: Vec2 | null = null;
    for (let x = 0; x <= c.size && !found; x += 100)
      for (let y = 0; y <= c.size && !found; y += 100) if (bruteNearest(c, { x, y }) > 160) found = { x, y };
    // far outside the city is always out of reach
    expect(viewpointAt(c, { x: -500, y: -500 })).toBeNull();
    expect(viewpointAt(c, { x: NaN, y: 0 })).toBeNull();
    if (found) expect(viewpointAt(c, found)).toBeNull();
    // river centre: pick a river vertex far from roads if there is one
    for (const w of c.water.filter((w) => w.kind === 'river'))
      for (const p of w.centreline) if (bruteNearest(c, p) > 160) expect(viewpointAt(c, p)).toBeNull();
  });

  it('mid-edge: two steps of about 10 m with opposite headings', () => {
    const c = city();
    const edges = c.roads.edges.filter((e) => len(e) > 40).slice(0, 60);
    expect(edges.length).toBeGreaterThan(0);
    for (const e of edges) {
      const v = at(e, len(e) / 2, c);
      const steps = stepsFrom(c, v);
      expect(steps).toHaveLength(2);
      for (const st of steps) {
        expect(st.to.edgeId).toBe(e.id);
        expect(Math.abs(Math.abs(st.to.s - v.s) - 10)).toBeLessThanOrEqual(0.5);
      }
      expect(angDiff(steps[0].heading, steps[1].heading)).toBeCloseTo(Math.PI, 6);
    }
  });

  it('near a junction of degree k: k steps, one onto each edge leaving it', () => {
    const c = city();
    const deg = degrees(c);
    let tested = 0;
    for (const e of c.roads.edges) {
      if (tested >= 40) break;
      const kk = deg.get(e.b)!;
      if (kk < 3 || e.a === e.b || len(e) < 25) continue;
      const v = at(e, len(e) - 4, c);
      const steps = stepsFrom(c, v);
      expect(steps).toHaveLength(kk);
      const onto = steps.map((s) => s.to.edgeId).sort((p, q) => p - q);
      const want = c.roads.edges.filter((x) => x.a === e.b || x.b === e.b).map((x) => x.id).sort((p, q) => p - q);
      expect(onto).toEqual(want);
      tested++;
    }
    expect(tested).toBeGreaterThan(0);
  });

  it('a dead end offers only the way back', () => {
    const c = city();
    const deg = degrees(c);
    let tested = 0;
    for (const e of c.roads.edges) {
      if (tested >= 40) break;
      if (e.a === e.b || len(e) < 25) continue;
      const ends: [number, number][] = [];
      if (deg.get(e.b) === 1) ends.push([e.b, len(e) - 3]);
      if (deg.get(e.a) === 1) ends.push([e.a, 3]);
      for (const [, s] of ends) {
        const steps = stepsFrom(c, at(e, s, c));
        expect(steps).toHaveLength(1);
        expect(steps[0].to.edgeId).toBe(e.id);
        tested++;
      }
    }
    expect(tested).toBeGreaterThan(0);
  });

  it('100 steps forward never throw and stay on road edges', () => {
    const c = city();
    const ids = new Set(c.roads.edges.map((e) => e.id));
    const starts = c.roads.edges.filter((_, i) => i % Math.ceil(c.roads.edges.length / 8) === 0).slice(0, 8);
    for (const e of starts) {
      let v = at(e, len(e) / 2, c);
      for (let i = 0; i < 100; i++) {
        const steps = stepsFrom(c, v);
        expect(steps.length).toBeGreaterThan(0);
        v = steps[0].to;
        expect(ids.has(v.edgeId)).toBe(true);
        const on = c.roads.edges.find((x) => x.id === v.edgeId)!;
        expect(dist(pointAtChainage(on.pts, v.s).pt, v.pos)).toBeLessThan(0.01);
      }
    }
  });

  it('eye height: bridge deck is the higher end, elsewhere the ground, plus 1.7 m', () => {
    const c = city();
    const bridges = c.roads.edges.filter((e) => e.bridge && len(e) > 4).slice(0, 10);
    for (const e of bridges) {
      const a = e.pts[0], b = e.pts[e.pts.length - 1];
      const v = at(e, len(e) / 2, c);
      expect(v.z).toBeCloseTo(Math.max(heightAt(c.terrain, a.x, a.y), heightAt(c.terrain, b.x, b.y)) + 1.7, 9);
    }
    const flat = c.roads.edges.filter((e) => !e.bridge && len(e) > 20).slice(0, 20);
    for (const e of flat) {
      const v = at(e, len(e) / 2, c);
      expect(v.z).toBeCloseTo(heightAt(c.terrain, v.pos.x, v.pos.y) + 1.7, 9);
    }
    if (k === 1) expect(bridges.length).toBeGreaterThan(0);
  });

  it('viewpointFacing stands near the front edge and looks at the building', () => {
    const c = city();
    const plots = c.plots.filter((_, i) => i % Math.ceil(c.plots.length / 200) === 0);
    let ok = 0, near = 0;
    for (const pl of plots) {
      const v = viewpointFacing(c, pl);
      if (!v) continue;
      ok++;
      const mid = { x: (pl.footprint[0].x + pl.footprint[1].x) / 2, y: (pl.footprint[0].y + pl.footprint[1].y) / 2 };
      // set-back plots (stations, big sheds) stand further from their street; the snap limit is 60 m
      expect(dist(v.pos, mid)).toBeLessThan(60);
      if (dist(v.pos, mid) < 15) near++;
      const cen = { x: 0, y: 0 };
      for (const q of pl.footprint) { cen.x += q.x / 4; cen.y += q.y / 4; }
      expect(angDiff(v.heading, Math.atan2(cen.y - v.pos.y, cen.x - v.pos.x))).toBeLessThan(0.2);
    }
    expect(ok).toBe(plots.length);
    expect(near).toBeGreaterThan(ok * 0.95);
  });

  it('placeLabel names the street and ranges the plots on each side', () => {
    const c = city();
    let withBoth = 0;
    for (const e of c.roads.edges.filter((x) => x.streetId && len(x) > 40).slice(0, 80)) {
      // another road may cross this point and win the snap, so label the edge the viewpoint landed on
      const v = viewpointAt(c, pointAtChainage(e.pts, len(e) / 2).pt)!;
      const on = c.roads.edges.find((x) => x.id === v.edgeId)!;
      const lab = placeLabel(c, v);
      expect(lab.street).toBe(on.streetId === undefined ? null : c.streets.find((s) => s.id === on.streetId)!.name);
      for (const r of [lab.left, lab.right]) if (r !== null) expect(r).toMatch(/^\d+(–\d+)?$/);
      if (lab.left && lab.right) withBoth++;
    }
    expect(withBoth).toBeGreaterThan(0);
  });

  it('is deterministic', () => {
    const c = city();
    const e = c.roads.edges.find((x) => len(x) > 40)!;
    const p = pointAtChainage(e.pts, len(e) / 2).pt;
    const v1 = viewpointAt(c, p)!, v2 = viewpointAt(c, p)!;
    expect(v1).toEqual(v2);
    expect(stepsFrom(c, v1)).toEqual(stepsFrom(c, v2));
    expect(placeLabel(c, v1)).toEqual(placeLabel(c, v2));
  });
});
