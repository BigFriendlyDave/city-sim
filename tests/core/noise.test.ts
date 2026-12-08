import { describe, it, expect } from 'vitest';
import { makeNoise } from '../../src/core/noise';

describe('noise', () => {
  it('stays in [-1,1], is non-trivial, repeatable and seed-dependent', () => {
    const a = makeNoise(1), a2 = makeNoise(1), b = makeNoise(2);
    let lo = 1, hi = -1, diff = 0;
    for (let i = 0; i < 2000; i++) {
      const x = i * 0.37 - 300, y = i * 0.91 - 700;
      const v = a.noise2(x, y);
      expect(v).toBeGreaterThanOrEqual(-1);
      expect(v).toBeLessThanOrEqual(1);
      expect(a2.noise2(x, y)).toBe(v);
      if (b.noise2(x, y) !== v) diff++;
      lo = Math.min(lo, v); hi = Math.max(hi, v);
      const f = a.fbm(x, y, 5);
      expect(Math.abs(f)).toBeLessThanOrEqual(1);
    }
    expect(diff).toBeGreaterThan(1900);
    expect(lo).toBeLessThan(-0.5);
    expect(hi).toBeGreaterThan(0.5);
  });
  it('is continuous', () => {
    const n = makeNoise(7);
    for (let i = 0; i < 2000; i++) {
      const x = i * 0.173 - 100, y = i * 0.311 - 50;
      expect(Math.abs(n.noise2(x, y) - n.noise2(x + 1e-4, y))).toBeLessThan(1e-2);
      expect(Math.abs(n.fbm(x, y, 4) - n.fbm(x + 1e-4, y, 4))).toBeLessThan(1e-2);
    }
  });
  it('is zero at lattice points', () => {
    expect(makeNoise(3).noise2(4, 9)).toBe(0);
  });
});
