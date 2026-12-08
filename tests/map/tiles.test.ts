import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { TileCache } from '../../src/map/tiles';
import type { City } from '../../src/model/types';

const calls: string[] = [];
class StubCtx {
  fillStyle = ''; strokeStyle = ''; lineWidth = 1; lineCap = ''; lineJoin = ''; imageSmoothingEnabled = true;
  createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
}
for (const m of ['fillRect', 'beginPath', 'moveTo', 'lineTo', 'closePath', 'fill', 'stroke', 'setLineDash', 'drawImage', 'putImageData']) {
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
});
