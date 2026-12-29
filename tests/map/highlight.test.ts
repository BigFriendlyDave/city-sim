import { describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { Camera } from '../../src/map/camera';
import { drawStreet, stretchesOf } from '../../src/map/highlight';

const city = generateCity(2, { size: 3000 });
const street = city.streets.reduce((a, b) => (b.edgeIds.length > a.edgeIds.length ? b : a));

function drawn(mpp: number) {
  const log = { moves: 0, points: 0, strokes: 0 };
  const ctx = { lineWidth: 0, save() {}, restore() {}, setLineDash() {}, beginPath() {}, moveTo() { log.moves++; log.points++; }, lineTo() { log.points++; }, stroke() { log.strokes++; } };
  const cam = new Camera(city.size);
  cam.mpp = mpp;
  drawStreet(ctx as unknown as CanvasRenderingContext2D, cam, street, city);
  return { ...log, width: ctx.lineWidth };
}

describe('a street picked in search', () => {
  it('is highlighted along every stretch of it, in one stroke', () => {
    const edges = stretchesOf(city, street);
    expect(edges.map((e) => e.id)).toEqual(street.edgeIds);
    expect(edges.every((e) => e.streetId === street.id)).toBe(true);
    expect(drawn(1)).toMatchObject({ strokes: 1, moves: edges.length, points: edges.reduce((a, e) => a + e.pts.length, 0) });
  });

  it('shows from far off, and covers the road close to', () => {
    const wide = Math.max(...stretchesOf(city, street).map((e) => e.width));
    expect(drawn(50).width).toBe(7);
    expect(drawn(0.1).width).toBeGreaterThan(wide / 0.1);
  });
});
