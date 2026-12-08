import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { TileCache } from '../../src/map/tiles';
import type { City } from '../../src/model/types';

const calls: string[] = [];
class StubCtx {
  fillStyle = ''; strokeStyle = ''; lineWidth = 1; lineCap = ''; lineJoin = ''; imageSmoothingEnabled = true;
  createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
}
const pts: [number, number][] = [];
for (const m of ['moveTo', 'lineTo']) {
  (StubCtx.prototype as any)[m] = function (x: number, y: number) { calls.push(m); pts.push([x, y]); };
}
for (const m of ['fillRect', 'beginPath', 'closePath', 'fill', 'stroke', 'setLineDash', 'drawImage', 'putImageData']) {
  (StubCtx.prototype as any)[m] = function () { calls.push(m); };
}
class StubCanvas {
  constructor(public width: number, public height: number) {}
  getContext() { return new StubCtx(); }
}

let city: City;
beforeAll(() => {
  (globalThis as any).OffscreenCanvas = StubCanvas;
  city = generateCity(7, { size: 3000 });
}, 60000);

describe('TileCache', () => {
  it('renders requested tiles within budget; get is null then an image', () => {
    const cache = new TileCache(city, 256, 512);
    expect(cache.get(2, 1, 1)).toBeNull();
    expect(cache.get(5, 10, 10)).toBeNull();
    const n = cache.renderPending(1000);
    expect(n).toBe(2);
    expect(cache.get(2, 1, 1)).toBeInstanceOf(StubCanvas);
    expect(cache.get(5, 10, 10)).not.toBeNull();
    expect(calls).toContain('fill');
    expect(calls).toContain('stroke');
  });

  it('rejects out-of-range tiles', () => {
    const cache = new TileCache(city);
    expect(cache.get(10, 0, 0)).toBeNull();
    expect(cache.get(2, 4, 0)).toBeNull();
    expect(cache.renderPending(100)).toBe(0);
  });

  it('respects a zero budget by rendering at most one tile', () => {
    const cache = new TileCache(city);
    for (let i = 0; i < 6; i++) cache.get(4, i, 0);
    expect(cache.renderPending(0)).toBe(1);
    expect(cache.hasPending()).toBe(true);
  });

  it('evicts to maxTiles, least recently used first', () => {
    const cache = new TileCache(city, 256, 4);
    for (let i = 0; i < 8; i++) cache.get(3, i, 0);
    cache.renderPending(1e6);
    expect(cache.tileCount).toBe(4);
    // newest requests render first, so the earliest requests are the last rendered and survive
    expect(cache.peek(3, 0, 0)).not.toBeNull();
    expect(cache.peek(3, 7, 0)).toBeNull();
  });

  it('draws a wide road whose centreline is just outside the tile but whose body reaches in', () => {
    const fake = {
      ...city, plots: [], water: [], openSpaces: [], districts: [], terrain: { ...city.terrain, w: 0, h: 0 },
      rail: { nodes: [], edges: [] },
      roads: { nodes: [], edges: [{ id: 0, a: 0, b: 1, cls: 'motorway', width: 60, bridge: false,
        pts: [{ x: 1140, y: 0 }, { x: 1140, y: 375 }] }] },
    } as unknown as City;
    // z3 tile (2,0) spans x 750..1125 m, y 0..375 m; 256 px across, so the road centre is at ~266 px.
    const cache = new TileCache(fake);
    cache.get(3, 2, 0);
    pts.length = 0;
    cache.renderPending(1000);
    expect(pts.some(([x]) => x > 256 && x < 300)).toBe(true);
  });

  it('does not cache a tile when no 2d context is available', () => {
    const cache = new TileCache(city);
    const orig = StubCanvas.prototype.getContext;
    StubCanvas.prototype.getContext = () => null as any;
    cache.get(1, 0, 0);
    cache.renderPending(100);
    StubCanvas.prototype.getContext = orig;
    expect(cache.tileCount).toBe(0);
  });
});
