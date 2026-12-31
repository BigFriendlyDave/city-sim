import { describe, expect, it } from 'vitest';
import { pointInPolygon, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { makeRng } from '../../src/core/rng';
import { inShape, nearLine, nearShape } from '../../src/street/near';

describe('whether a point is near a line or a shape', () => {
  it('comes out as if every part of it were looked at, for short ones and long', () => {
    const rng = makeRng(7);
    for (const n of [4, 12, 41, 200]) {
      // a crooked ring, with points of equal heights in it
      const ring: Vec2[] = Array.from({ length: n }, (_, k) => {
        const t = k / n, side = t < 0.5 ? t * 2 : 2 - t * 2;
        return { x: Math.round(side * 1000), y: Math.round((t < 0.5 ? 0 : 60) + rng.range(-15, 15)) };
      });
      let near = 0, within = 0;
      for (let i = 0; i < 4000; i++) {
        const p = { x: rng.range(-60, 1060), y: i % 3 ? rng.range(-60, 120) : Math.round(rng.range(-60, 120)) }, r = rng.range(0, 30);
        const far = projectToPolyline([...ring, ring[0]], p).dist, inn = pointInPolygon(p, ring);
        expect(inShape(ring, p)).toBe(inn);
        expect(nearShape(ring, p, r)).toBe(inn || far < r);
        expect(nearLine(ring, p, r)).toBe(projectToPolyline(ring, p).dist < r);
        near += Number(far < r); within += Number(inn);
      }
      expect(near).toBeGreaterThan(100);
      expect(within).toBeGreaterThan(100);
    }
  });
});
