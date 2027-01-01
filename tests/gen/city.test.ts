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
    const wb = c.water.find((b) => b.kind === 'river')!;
    mutate('water centreline', () => { wb.centreline[1].x += 0.01; }, () => { wb.centreline[1].x -= 0.01; });
    mutate('water width', () => { wb.width[0] += 0.01; }, () => { wb.width[0] -= 0.01; });
    mutate('water point count', () => { wb.centreline.push({ x: 0, y: 0 }); }, () => { wb.centreline.pop(); });
    const name = wb.name;
    mutate('water name', () => { wb.name = `${name ?? ''}x`; }, () => { wb.name = name; });
    mutate('water kind', () => { wb.kind = 'canal'; }, () => { wb.kind = 'river'; });
    mutate('water id', () => { wb.id += 'x'; }, () => { wb.id = wb.id.slice(0, -1); });
    const cityName = c.name;
    mutate('city name', () => { c.name = `${cityName}x`; }, () => { c.name = cityName; });
    const u = c.universities[0];
    mutate('university name', () => { u.name += 'x'; }, () => { u.name = u.name.slice(0, -1); });
    mutate('university core', () => { u.cores[0].at.x += 0.01; }, () => { u.cores[0].at.x -= 0.01; });
    const cp = c.plots.find((q) => q.campus?.use === 'department')!;
    mutate('campus use', () => { cp.campus!.use = 'library'; }, () => { cp.campus!.use = 'department'; });
    mutate('campus departments', () => { cp.campus!.departments.push('x'); }, () => { cp.campus!.departments.pop(); });
    const hp = c.plots.find((q) => q.campus?.use === 'halls')!;
    mutate('campus beds', () => { hp.campus!.beds += 1; }, () => { hp.campus!.beds -= 1; });
    const bz = c.businesses[0];
    mutate('business name', () => { bz.name += 'x'; }, () => { bz.name = bz.name.slice(0, -1); });
    mutate('business size', () => { bz.size += 1; }, () => { bz.size -= 1; });
  }, 60_000); // builds a city: slow under a full parallel run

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
  }, 60_000); // builds a city: slow under a full parallel run

  it('stages up to units are unchanged', () => {
    // re-recorded when universities became street-naming landmarks (street names and ids change, so plots follow), and
    // again when universities joined the plots (campus buildings and halls; the digest now covers the city name,
    // universities and each plot's campus record), and again when Anderson and Boyd left the building surnames and
    // edge halls kept to housing and centre districts (campus names and hall positions), and again when the large employers and academies joined the plots (generator version 11), and again when named businesses joined the city (the digest now covers them), and again when the entrances stage gave every
    // underground station a building (generator version 12: converted and new plots, station entrances in the digest; open ground near a platform before a street far from it), and again when
    // the entrances got staff and a station host gave up one flat or its shop (dwellings, business units, businesses), and again
    // when every entrance took the road node by its door, interchange or not (only 4@6000 of these changes), and again when a house
    // became the last ground an entrance takes and 60-120 m the nearest of host, frontage and vacant plot (only 1@6000), and again when
    // cut-off surface stations got a second footpath, round their own building, and streets list every piece their edges were cut into (generator version 13), and again when stations
    // were named by where they lie (generator version 14: names only)
    for (const [seed, size, h] of [[1, 4000, 228869392], [1, 6000, 3585768678], [4, 6000, 2263121801]]) {
      expect(hashCity({ ...generateCity(seed, { size }), version: 3, transit: null }), `${seed}@${size}`).toBe(h);
    }
  }, 600_000);

  it('hash covers transit', () => {
    const c = generateCity(3, { size: 3000 });
    const h = hashCity(c);
    c.transit!.stops[0].at.x += 1;
    expect(hashCity(c)).not.toBe(h);
  }, 120_000);

  it('onCity comes before transit', () => {
    let seen: unknown = 'unset';
    const c = generateCity(3, { size: 3000, onCity: (x) => { seen = x.transit; } });
    expect(seen).toBeNull();
    expect(c.transit).not.toBeNull();
  }, 120_000);

  it('generator version is 14', () => {
    expect(GENERATOR_VERSION).toBe(14);
  });

  it('full size seed 1 finishes within 12 s (logs stage timings) with at least 150,000 plots', () => {
    // npm test runs other full-size builds in parallel workers, which stretches wall time on a loaded
    // machine; the CPU time of this thread (the generator is single-threaded; GC helper threads are
    // left out) is barely affected, so the lower of the two is held to the limit.
    const threadCpu = (process as unknown as { threadCpuUsage?: (p?: NodeJS.CpuUsage) => NodeJS.CpuUsage }).threadCpuUsage?.bind(process) ?? process.cpuUsage.bind(process);
    const times: Record<string, number> = {};
    const cpu0 = threadCpu();
    const t0 = performance.now();
    const c = generateCity(1, { onStageTime: (s, ms) => { times[s] = Math.round(ms); } });
    const wall = performance.now() - t0;
    const du = threadCpu(cpu0);
    const cpu = (du.user + du.system) / 1000;
    console.log('full-size seed 1', Math.round(wall), 'ms wall,', Math.round(cpu), 'ms cpu', JSON.stringify(c.stats), JSON.stringify(times));
    const ms = Math.min(wall, cpu);
    expect(c.size).toBe(15000);
    expect(ms).toBeLessThan(12000);
    expect(c.plots.length).toBeGreaterThanOrEqual(150_000);
    expect(c.stats.residents).toBeGreaterThanOrEqual(650_000);
    expect(c.stats.residents).toBeLessThanOrEqual(800_000);
  }, 60_000);
});
