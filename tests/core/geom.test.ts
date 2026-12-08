import { describe, it, expect } from 'vitest';
import {
  add, sub, scale, dot, cross, len, dist, norm, perp, lerp, polylineLength, pointAtChainage,
  projectToPolyline, segIntersect, polygonArea, pointInPolygon, convexOverlap, bbox, simplify,
} from '../../src/core/geom';

const sq = (x: number, y: number, s: number) => [
  { x, y }, { x: x + s, y }, { x: x + s, y: y + s }, { x, y: y + s },
];

describe('vector ops', () => {
  it('basics', () => {
    expect(add({ x: 1, y: 2 }, { x: 3, y: 4 })).toEqual({ x: 4, y: 6 });
    expect(sub({ x: 1, y: 2 }, { x: 3, y: 4 })).toEqual({ x: -2, y: -2 });
    expect(scale({ x: 1, y: 2 }, 3)).toEqual({ x: 3, y: 6 });
    expect(dot({ x: 1, y: 2 }, { x: 3, y: 4 })).toBe(11);
    expect(cross({ x: 1, y: 0 }, { x: 0, y: 1 })).toBe(1);
    expect(len({ x: 3, y: 4 })).toBe(5);
    expect(dist({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    expect(norm({ x: 0, y: 5 })).toEqual({ x: 0, y: 1 });
    expect(norm({ x: 0, y: 0 })).toEqual({ x: 0, y: 0 });
    expect(lerp({ x: 0, y: 0 }, { x: 10, y: 20 }, 0.5)).toEqual({ x: 5, y: 10 });
  });
  it('perp is left of travel (east -> north)', () => {
    expect(perp({ x: 1, y: 0 })).toEqual({ x: 0, y: -1 });
  });
});

describe('polylines', () => {
  const pl = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
  it('length and chainage', () => {
    expect(polylineLength(pl)).toBe(20);
    expect(pointAtChainage(pl, 5)).toEqual({ pt: { x: 5, y: 0 }, dir: { x: 1, y: 0 } });
    expect(pointAtChainage(pl, 15)).toEqual({ pt: { x: 10, y: 5 }, dir: { x: 0, y: 1 } });
    expect(pointAtChainage(pl, 99).pt).toEqual({ x: 10, y: 10 });
    expect(pointAtChainage(pl, -3).pt).toEqual({ x: 0, y: 0 });
  });
  it('projectToPolyline side +1 is left (north when heading east)', () => {
    const l = [{ x: 0, y: 0 }, { x: 10, y: 0 }];
    expect(projectToPolyline(l, { x: 5, y: -2 })).toEqual({ s: 5, dist: 2, side: 1 });
    expect(projectToPolyline(l, { x: 5, y: 2 })).toEqual({ s: 5, dist: 2, side: -1 });
    expect(projectToPolyline(l, { x: 15, y: 0 }).s).toBe(10);
  });
  it('side agrees with perp', () => {
    const l = [{ x: 0, y: 0 }, { x: 0, y: 10 }]; // heading south; left is east
    const p = perp({ x: 0, y: 1 });
    expect(p.x).toBe(1);
    expect(Math.abs(p.y)).toBe(0);
    expect(projectToPolyline(l, { x: 3, y: 5 }).side).toBe(1);
  });
  it('simplify keeps endpoints and drops collinear points', () => {
    const p = [{ x: 0, y: 0 }, { x: 5, y: 0.01 }, { x: 10, y: 0 }, { x: 10, y: 10 }];
    expect(simplify(p, 0.1)).toEqual([p[0], p[2], p[3]]);
    expect(simplify(p, 0)).toEqual(p);
  });
});

describe('segIntersect', () => {
  const P = (x: number, y: number) => ({ x, y });
  it('crossing', () => {
    const r = segIntersect(P(0, 0), P(10, 10), P(0, 10), P(10, 0))!;
    expect(r.t).toBeCloseTo(0.5);
    expect(r.u).toBeCloseTo(0.5);
    expect(r.pt).toEqual({ x: 5, y: 5 });
  });
  it('parallel and non-reaching', () => {
    expect(segIntersect(P(0, 0), P(10, 0), P(0, 1), P(10, 1))).toBeNull();
    expect(segIntersect(P(0, 0), P(10, 0), P(0, 0), P(5, 0))).toBeNull();
    expect(segIntersect(P(0, 0), P(1, 1), P(5, 0), P(5, 10))).toBeNull();
  });
  it('touching', () => {
    const r = segIntersect(P(0, 0), P(10, 0), P(10, 0), P(10, 5))!;
    expect(r.t).toBe(1);
    expect(r.u).toBe(0);
    const t = segIntersect(P(0, 0), P(10, 0), P(5, 0), P(5, 5))!;
    expect(t.pt).toEqual({ x: 5, y: 0 });
  });
});

describe('polygons', () => {
  it('area is signed', () => {
    expect(polygonArea(sq(0, 0, 10))).toBe(100);
    expect(polygonArea(sq(0, 0, 10).reverse())).toBe(-100);
  });
  it('pointInPolygon', () => {
    const p = sq(0, 0, 10);
    expect(pointInPolygon({ x: 5, y: 5 }, p)).toBe(true);
    expect(pointInPolygon({ x: 15, y: 5 }, p)).toBe(false);
    expect(pointInPolygon({ x: -1, y: -1 }, p)).toBe(false);
  });
  it('convexOverlap', () => {
    expect(convexOverlap(sq(0, 0, 10), sq(5, 5, 10))).toBe(true);
    expect(convexOverlap(sq(0, 0, 10), sq(2, 2, 3))).toBe(true);
    expect(convexOverlap(sq(0, 0, 10), sq(10.01, 0, 10))).toBe(false);
    expect(convexOverlap(sq(0, 0, 10), sq(10, 0, 10))).toBe(false);
    expect(convexOverlap(sq(0, 0, 10).reverse(), sq(5, 5, 10))).toBe(true);
  });
  it('convexOverlap tolerates duplicated consecutive vertices', () => {
    const a = sq(0, 0, 10);
    a.splice(1, 0, { ...a[0] });
    expect(convexOverlap(a, sq(5, 5, 10))).toBe(true);
    expect(convexOverlap(sq(5, 5, 10), a)).toBe(true);
    expect(convexOverlap(a, sq(20, 20, 3))).toBe(false);
  });
  it('bbox', () => {
    expect(bbox(sq(2, 3, 4))).toEqual({ minX: 2, minY: 3, maxX: 6, maxY: 7 });
  });
});
