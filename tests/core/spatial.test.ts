import { describe, it, expect } from 'vitest';
import { SpatialGrid } from '../../src/core/spatial';

const B = (minX: number, minY: number, maxX: number, maxY: number) => ({ minX, minY, maxX, maxY });

describe('SpatialGrid', () => {
  it('returns an item spanning several cells once', () => {
    const g = new SpatialGrid<string>(100, 10);
    g.insert('wide', B(5, 5, 95, 15));
    expect(g.query(B(0, 0, 100, 100))).toEqual(['wide']);
  });
  it('returns insertion order and only nearby items', () => {
    const g = new SpatialGrid<string>(100, 10);
    g.insert('a', B(50, 50, 52, 52));
    g.insert('far', B(0, 0, 1, 1));
    g.insert('b', B(45, 45, 55, 55));
    expect(g.query(B(48, 48, 51, 51))).toEqual(['a', 'b']);
    expect(g.query(B(48, 48, 51, 51))).toEqual(['a', 'b']);
    expect(g.query(B(90, 90, 99, 99))).toEqual([]);
  });
  it('clamps boxes outside the grid and handles many items', () => {
    const g = new SpatialGrid<number>(100, 10);
    for (let i = 0; i < 5000; i++) g.insert(i, B(-50, -50, 150, 150));
    const r = g.query(B(-10, -10, 200, 200));
    expect(r.length).toBe(5000);
    expect(r[0]).toBe(0);
    expect(r[4999]).toBe(4999);
  });
});
