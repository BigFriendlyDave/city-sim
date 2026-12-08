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
  });

  it('hash ignores genMs but not content', () => {
    const c = generateCity(3, { size: 3000 });
    const h = hashCity(c);
    c.stats.genMs += 1000;
    expect(hashCity(c)).toBe(h);
    c.plots[0].dwellings += 1;
    expect(hashCity(c)).not.toBe(h);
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
