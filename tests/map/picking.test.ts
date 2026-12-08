import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { makePicker } from '../../src/map/picking';
import type { City } from '../../src/model/types';
import type { Vec2 } from '../../src/core/geom';

let city: City;
let pick: (p: Vec2) => ReturnType<ReturnType<typeof makePicker>>;
beforeAll(() => {
  city = generateCity(1, { size: 4000 });
  pick = makePicker(city);
}, 60000);

const centroid = (f: Vec2[]): Vec2 => ({ x: f.reduce((s, v) => s + v.x, 0) / f.length, y: f.reduce((s, v) => s + v.y, 0) / f.length });

describe('makePicker', () => {
  it('returns the plot at the centre of its footprint', () => {
    expect(city.plots.length).toBeGreaterThan(100);
    for (let i = 0; i < city.plots.length; i += Math.ceil(city.plots.length / 300)) {
      const p = city.plots[i];
      expect(pick(centroid(p.footprint))?.id).toBe(p.id);
    }
  });

  it('returns null on the river centreline', () => {
    const river = city.water.find((w) => w.kind === 'river')!;
    expect(river).toBeTruthy();
    for (const v of river.centreline) expect(pick(v)).toBeNull();
    for (let i = 1; i < river.centreline.length; i++) {
      const a = river.centreline[i - 1], b = river.centreline[i];
      expect(pick({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).toBeNull();
    }
  });

  it('returns null on road centrelines', () => {
    let n = 0;
    for (const e of city.roads.edges) {
      if (e.cls === 'footpath') continue;
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], b = e.pts[i];
        expect(pick({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })).toBeNull();
        n++;
      }
    }
    expect(n).toBeGreaterThan(100);
  });

  it('returns null outside the city', () => {
    const s = city.size;
    for (const p of [{ x: -5, y: 100 }, { x: 100, y: -5 }, { x: s + 5, y: 100 }, { x: 100, y: s + 5 }, { x: NaN, y: 10 }, { x: -1e9, y: 1e9 }]) {
      expect(pick(p)).toBeNull();
    }
  });
});
