import { describe, it, expect } from 'vitest';
import { generateCity, hashCity, STAGES } from '../../src/gen/city';
import { GENERATOR_VERSION } from '../../src/model/types';

describe('generateCity', () => {
  it('same seed gives the same hash; different seeds differ', () => {
    const a = hashCity(generateCity(1, { size: 4000 }));
    const b = hashCity(generateCity(1, { size: 4000 }));
    const c = hashCity(generateCity(2, { size: 4000 }));
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  }, 30000);

  it('hash ignores genMs and plot array order, but not content', () => {
    const c = generateCity(3, { size: 3000 });
    const h = hashCity(c);
    c.stats.genMs += 1000;
    expect(hashCity(c)).toBe(h);
    c.plots.reverse();
    expect(hashCity(c)).toBe(h);
    const mutate = (what: string, f: () => void, undo: () => void): void => {
      f();
      expect(hashCity(c), what).not.toBe(h);
      undo();
      expect(hashCity(c), `${what} undone`).toBe(h);
    };
    const p0 = c.plots.find((q) => q.type === 'tenement')!;
    mutate('dwellings', () => { p0.dwellings += 1; }, () => { p0.dwellings -= 1; });
    mutate('footprint vertex', () => { p0.footprint[2].x += 0.01; }, () => { p0.footprint[2].x -= 0.01; });
    mutate('footprint count', () => { p0.footprint.push({ x: 0, y: 0 }); }, () => { p0.footprint.pop(); });
    mutate('address number', () => { p0.address.number = (p0.address.number ?? 0) + 2; }, () => { p0.address.number = (p0.address.number ?? 2) - 2; });
    const su = p0.address.subUnits!;
    mutate('subUnits', () => { p0.address.subUnits = su.slice(1); }, () => { p0.address.subUnits = su; });
    const e = c.roads.edges.find((x) => x.pts.length > 2)!;
    mutate('edge point', () => { e.pts[1].y += 0.01; }, () => { e.pts[1].y -= 0.01; });
    mutate('transfer', () => { c.transfers[0].roadNode += 1; }, () => { c.transfers[0].roadNode -= 1; });
  });

  it('reports stages in order and ends with done, 1', () => {
    const seen: [string, number][] = [];
    const c = generateCity(1, { size: 3000, onProgress: (s, f) => seen.push([s, f]) });
    expect(seen.map((s) => s[0])).toEqual([...STAGES, 'done']);
    expect(seen[seen.length - 1]).toEqual(['done', 1]);
    for (let i = 1; i < seen.length; i++) expect(seen[i][1]).toBeGreaterThan(seen[i - 1][1]);
    expect(c.version).toBe(GENERATOR_VERSION);
    expect(c.stats.plots).toBe(c.plots.length);
    expect(c.stats.dwellings).toBeGreaterThan(0);
    expect(c.stats.businessUnits).toBeGreaterThan(0);
    expect(c.transfers.length).toBeGreaterThan(0);
  });

  it('full size finishes within 12 s (logs stage timings)', () => {
    const times: Record<string, number> = {};
    const t0 = performance.now();
    const c = generateCity(1, { onStageTime: (s, ms) => { times[s] = Math.round(ms); } });
    const ms = performance.now() - t0;
    console.log('full-size seed 1', Math.round(ms), 'ms', JSON.stringify(c.stats), JSON.stringify(times));
    expect(c.size).toBe(15000);
    expect(ms).toBeLessThanOrEqual(12000);
  }, 60_000);
});
