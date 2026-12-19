import { describe, it, expect } from 'vitest';
import { runPipeline, DEFAULT_SIZE } from '../../src/gen/city';
import type { Pipeline } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { OLD_BAND, MERGED_REACH, MERGED_MIN_C, UNI_APART } from '../../src/gen/campus';
import { dist } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';

const cache = new Map<string, Required<Pipeline>>();
function build(seed: number, size: number): Required<Pipeline> {
  const key = `${seed}/${size}`;
  let p = cache.get(key);
  if (!p) { p = runPipeline(seed, { size, until: 'names' }) as Required<Pipeline>; cache.set(key, p); }
  return p;
}

const FULL: [number, number][] = [[1, DEFAULT_SIZE], [2, DEFAULT_SIZE], [8, DEFAULT_SIZE]];
const SMALL: [number, number][] = [[1, 4000], [1, 6000]];
const ALL = [...FULL, ...SMALL];
const T = 120_000;

function distToLine(p: Vec2, line: Vec2[]): number {
  let best = Infinity;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, dist(p, { x: a.x + dx * t, y: a.y + dy * t }));
  }
  return best;
}

describe('campus sites', () => {
  it.each(ALL)('city name, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    expect(p.cityName.length).toBeGreaterThan(0);
    expect(p.districts.map((d) => d.name)).not.toContain(p.cityName);
    expect(isReal(p.cityName)).toBe(false);
    const again = runPipeline(seed, { size, until: 'names' }) as Required<Pipeline>;
    expect(again.cityName).toBe(p.cityName);
    expect(again.universities).toEqual(p.universities);
  }, T);

  it.each(FULL)('full size has both universities, seed %i', (seed, size) => {
    const u = build(seed, size).universities;
    expect(u.map((x) => x.id)).toEqual(['U1', 'U2']);
    expect(u.map((x) => x.kind)).toEqual(['old', 'merged']);
  }, T);

  it.each(SMALL)('small maps have one, seed %i size %i', (seed, size) => {
    expect(() => build(seed, size)).not.toThrow();
    expect(build(seed, size).universities.length).toBe(1);
  }, T);

  it.each(ALL)('names, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const u1 = p.universities.find((u) => u.id === 'U1');
    const u2 = p.universities.find((u) => u.id === 'U2');
    if (u1) expect(u1.name).toBe(`University of ${p.cityName}`);
    if (u2) {
      expect(u2.name.startsWith('University of ')).toBe(true);
      expect(u2.name).not.toBe(`University of ${p.cityName}`);
      expect(isReal(u2.name)).toBe(false);
    }
    for (const u of p.universities) expect(isReal(u.name)).toBe(false);
  }, T);

  it.each(ALL)('old core site, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const k = size / DEFAULT_SIZE;
    const u1 = p.universities.find((u) => u.id === 'U1');
    if (!u1) return;
    expect(u1.cores.length).toBe(1);
    const c = u1.cores[0];
    const d = p.districts.find((x) => x.id === p.districtAt(c.at.x, c.at.y))!;
    expect(['tenement', 'terrace', 'villa']).toContain(d.type);
    const r = dist(c.at, p.centre);
    expect(r).toBeGreaterThanOrEqual(OLD_BAND[0] * k);
    expect(r).toBeLessThanOrEqual(OLD_BAND[1] * k);
    expect(p.g.nodes[c.node].x).toBe(c.at.x);
    expect(p.g.nodes[c.node].y).toBe(c.at.y);
  }, T);

  it.each(ALL)('merged cores, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    const k = size / DEFAULT_SIZE;
    const u2 = p.universities.find((u) => u.id === 'U2');
    if (!u2) return;
    expect(u2.cores.length).toBeGreaterThanOrEqual(2);
    expect(u2.cores.length).toBeLessThanOrEqual(3);
    const centreIds = new Set(p.districts.filter((d) => d.type === 'centre').map((d) => d.id));
    const centreNodes = p.g.nodes.filter((n) => centreIds.has(p.districtAt(n.x, n.y)));
    const old = p.universities.find((u) => u.id === 'U1');
    for (const c of u2.cores) {
      const inCentre = centreIds.has(p.districtAt(c.at.x, c.at.y));
      const near = centreNodes.some((n) => dist(n, c.at) <= MERGED_REACH * k);
      expect(inCentre || near).toBe(true);
      expect(dist(c.at, p.centre)).toBeGreaterThanOrEqual(MERGED_MIN_C * k);
      const nearest = Math.min(...u2.cores.filter((o) => o !== c).map((o) => dist(o.at, c.at)));
      expect(nearest).toBeGreaterThanOrEqual(200 * k);
      expect(nearest).toBeLessThanOrEqual(600 * k);
      if (old) expect(dist(c.at, old.cores[0].at)).toBeGreaterThanOrEqual(UNI_APART * k);
    }
  }, T);

  it.each(ALL)('core names, seed %i size %i', (seed, size) => {
    const p = build(seed, size);
    for (const u of p.universities) expect(u.cores[0].name).toBe(u.name);
    const u2 = p.universities.find((u) => u.id === 'U2');
    if (!u2) return;
    for (const c of u2.cores.slice(1)) expect(c.name).toMatch(/\S College$/);
    expect(new Set(u2.cores.map((c) => c.name)).size).toBe(u2.cores.length);
  }, T);

  it.each(FULL)('street named for the university, seed %i', (seed, size) => {
    const p = build(seed, size);
    const near = (at: Vec2) => p.streets.filter((s) => distToLine(at, s.line) <= 300).map((s) => s.name);
    for (const u of p.universities) {
      const stem = u.name.replace(/^University of /, '');
      expect(near(u.cores[0].at).some((n) => n.includes('University') || n.includes(stem))).toBe(true);
    }
    const colleges = p.universities.flatMap((u) => u.cores.slice(1));
    expect(colleges.length).toBeGreaterThan(0);
    expect(colleges.some((c) => near(c.at).some((n) => n.includes('College')))).toBe(true);
  }, T);
});
