import { describe, expect, it } from 'vitest';
import { RETAIL_TRADES } from '../../src/gen/businessdata';
import { DISPLAYS, displayOf, displayPicture } from '../../src/map/displays';
import type { Display } from '../../src/map/displays';

const GRID = 24;
const sample = (kind: Display): number[] => {
  const at = displayPicture(kind), out: number[] = [];
  for (let j = 0; j < GRID; j++) for (let i = 0; i < 2 * GRID; i++) out.push(...at((i + 0.5) / (2 * GRID), (j + 0.5) / GRID));
  return out;
};
const apart = (a: number[], b: number[]): number => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

describe('window displays', () => {
  const pictures = new Map([...new Set<Display>(['plain', ...Object.values(DISPLAYS)])].map((k) => [k, sample(k)]));

  it('has one for every trade, and the plain window for anything else', () => {
    for (const t of RETAIL_TRADES) expect(DISPLAYS[t], t).toBeDefined();
    expect(displayOf('a trade nobody has')).toBe('plain');
  });

  it('draws colours in range, the same every time', () => {
    for (const [k, p] of pictures) {
      for (const v of p) if (!(v >= 0 && v < 290)) throw new Error(`${k}: ${v}`);
      expect(Math.max(...p), k).toBeGreaterThan(60);
    }
    expect(sample('fruit')).toEqual(pictures.get('fruit'));
  });

  it('gives no two sorts of shop the same window', () => {
    const all = [...pictures];
    for (let i = 0; i < all.length; i++) for (let j = 0; j < i; j++) expect(apart(all[i][1], all[j][1]), `${all[i][0]}, ${all[j][0]}`).toBeGreaterThan(4);
  });
});
