import { describe, expect, it } from 'vitest';
import { Camera } from '../../src/map/camera';

const mk = () => { const c = new Camera(15000); c.resize(800, 600); return c; };

describe('Camera', () => {
  it('toWorld(toScreen(p)) round-trips', () => {
    const c = mk();
    c.flyTo({ x: 4000, y: 9000 }, 3.3);
    const p = { x: 4123.5, y: 8888.25 };
    const s = c.toScreen(p.x, p.y);
    const q = c.toWorld(s.x, s.y);
    expect(q.x).toBeCloseTo(p.x, 6);
    expect(q.y).toBeCloseTo(p.y, 6);
  });
  it('zoomAt keeps the world point under the cursor fixed', () => {
    const c = mk();
    const before = c.toWorld(200, 150);
    c.zoomAt(2.5, 200, 150);
    const after = c.toWorld(200, 150);
    expect(after.x).toBeCloseTo(before.x, 6);
    expect(after.y).toBeCloseTo(before.y, 6);
    expect(c.mpp).toBeGreaterThan(0);
  });
  it('clamps mpp to [0.05, 60]', () => {
    const c = mk();
    c.zoomAt(1000, 400, 300);
    c.zoomAt(1000, 400, 300);
    expect(c.mpp).toBe(0.05);
    c.zoomAt(1e-9, 400, 300);
    expect(c.mpp).toBe(60);
  });
  it('clamps the centre', () => {
    const c = mk();
    c.panBy(-1e9, -1e9);
    expect(c.cx).toBe(1.1 * 15000);
    expect(c.cy).toBe(1.1 * 15000);
    c.panBy(1e9, 1e9);
    expect(c.cx).toBe(-0.1 * 15000);
    expect(c.cy).toBe(-0.1 * 15000);
  });
  it('survives resize(0,0) then resize(800,600)', () => {
    const c = new Camera(15000);
    c.resize(0, 0);
    c.resize(800, 600);
    c.fit();
    for (const v of [c.cx, c.cy, c.mpp, c.w, c.h, c.toWorld(10, 10).x, c.toScreen(5, 5).y]) expect(Number.isFinite(v)).toBe(true);
    expect(c.w).toBe(800);
  });
  it('zoomLevel is within 0..9 and rises as mpp falls', () => {
    const c = mk();
    c.flyTo({ x: 7500, y: 7500 }, 60);
    expect(c.zoomLevel()).toBe(0);
    c.flyTo({ x: 7500, y: 7500 }, 0.05);
    expect(c.zoomLevel()).toBe(9);
    c.flyTo({ x: 7500, y: 7500 }, 15000 / 256 / 32);
    expect(c.zoomLevel()).toBe(5);
  });
});
