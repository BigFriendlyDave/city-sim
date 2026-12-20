import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { subUnits } from '../../src/gen/units';
import { makeRng } from '../../src/core/rng';
import { buildPopulation } from '../../src/people/population';
import { planLayout } from '../../src/homes/layout';
import type { FloorPlan, Rect, RoomKind } from '../../src/homes/types';
import type { BuildingType, City } from '../../src/model/types';
import type { Population } from '../../src/people/types';

interface World { city: City; pop: Population }
let big: World; // seed 1 at 15000
let small: World; // seed 2 at 3000
beforeAll(() => {
  const c1 = generateCity(1, { size: 15000 });
  big = { city: c1, pop: buildPopulation(c1) };
  const c2 = generateCity(2, { size: 3000 });
  small = { city: c2, pop: buildPopulation(c2) };
}, 300_000);

const RESIDENTIAL: BuildingType[] = ['tenement', 'flats', 'tower', 'shop_with_flats', 'terrace', 'semi', 'detached', 'villa', 'halls'];
const MIN_AREA: Partial<Record<RoomKind, number>> = { bedroom: 6, bathroom: 2.5, kitchen: 5, living: 10 };
const EPS = 1e-6;

function residents(w: World, pi: number, d: number): number[] {
  const k = w.pop.homeKey[pi] + d;
  const out: number[] = [];
  for (let i = w.pop.homeStart[k]; i < w.pop.homeStart[k + 1]; i++) out.push(i);
  return out;
}

function plotSize(w: World, pi: number): { W: number; D: number } {
  const f = w.city.plots[pi].footprint;
  return { W: Math.sqrt((f[1].x - f[0].x) ** 2 + (f[1].y - f[0].y) ** 2), D: Math.sqrt((f[3].x - f[0].x) ** 2 + (f[3].y - f[0].y) ** 2) };
}

const inside = (r: Rect, o: Rect): boolean =>
  r.x >= o.x - EPS && r.y >= o.y - EPS && r.x + r.w <= o.x + o.w + EPS && r.y + r.h <= o.y + o.h + EPS;
const overlap = (a: Rect, b: Rect): number =>
  Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));

/** Every problem with a plan, as text (empty when the plan is valid). */
function problems(w: World, pi: number, d: number, p: FloorPlan): string[] {
  const out: string[] = [];
  const tag = `${w.city.plots[pi].id}.${d} (${w.city.plots[pi].type})`;
  const { W, D } = plotSize(w, pi);
  const o = p.outline;
  if (!(o.w > 0 && o.h > 0 && o.x >= -EPS && o.y >= -EPS && o.x + o.w <= W + EPS && o.y + o.h <= D + EPS)) out.push(`${tag}: outline outside the plot`);
  const ids = new Set(p.rooms.map((r) => r.id));
  if (ids.size !== p.rooms.length) out.push(`${tag}: duplicate room ids`);
  for (const r of p.rooms) {
    if (!inside(r.rect, o)) out.push(`${tag}: ${r.id} ${r.kind} outside the outline`);
    if (!p.floors.includes(r.floor)) out.push(`${tag}: ${r.id} on an unlisted floor`);
    const min = MIN_AREA[r.kind];
    if (min !== undefined && r.rect.w * r.rect.h < min - EPS) out.push(`${tag}: ${r.id} ${r.kind} ${(r.rect.w * r.rect.h).toFixed(2)} m² < ${min}`);
  }
  for (let i = 0; i < p.rooms.length; i++) for (let j = i + 1; j < p.rooms.length; j++) {
    const a = p.rooms[i], b = p.rooms[j];
    if (a.floor === b.floor && overlap(a.rect, b.rect) > 0.01) out.push(`${tag}: ${a.id} overlaps ${b.id}`);
  }
  // reachability: from 'outside' for a house, from the common 'stair' for a flat; in a house the stair joins floors
  const adj = new Map<string, string[]>();
  const link = (a: string, b: string): void => { (adj.get(a) ?? adj.set(a, []).get(a)!).push(b); (adj.get(b) ?? adj.set(b, []).get(b)!).push(a); };
  for (const dr of p.doors) {
    if (!ids.has(dr.between[0])) out.push(`${tag}: door names unknown room ${dr.between[0]}`);
    link(dr.between[0], dr.between[1]);
  }
  const start = p.kind === 'house' ? 'outside' : 'stair';
  const seen = new Set<string>([start]);
  const queue = [start];
  while (queue.length) for (const n of adj.get(queue.shift()!) ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  for (const r of p.rooms) if (!seen.has(r.id)) out.push(`${tag}: ${r.id} ${r.kind} unreachable from ${start}`);
  // sleepers
  const people = residents(w, pi, d);
  const count = new Map<number, number>();
  for (const r of p.rooms) for (const s of r.sleeps) count.set(s, (count.get(s) ?? 0) + 1);
  for (const s of people) if (count.get(s) !== 1) out.push(`${tag}: person ${s} sleeps in ${count.get(s) ?? 0} rooms`);
  for (const s of count.keys()) if (!people.includes(s)) out.push(`${tag}: ${s} is not a resident`);
  return out;
}

/** Up to `k` dwellings (plot index, dwelling) of a type, chosen with a seeded rng. */
function sampleOfType(w: World, type: BuildingType, k: number, seed: number): [number, number][] {
  const plots: number[] = [];
  w.city.plots.forEach((p, i) => { if (p.type === type && p.dwellings > 0) plots.push(i); });
  if (!plots.length) return [];
  const r = makeRng(seed);
  const out: [number, number][] = [];
  for (let t = 0; t < k; t++) { const pi = plots[r.int(0, plots.length - 1)]; out.push([pi, r.int(0, w.city.plots[pi].dwellings - 1)]); }
  return out;
}

const SLEEP_KINDS: RoomKind[] = ['bedroom', 'study_bedroom', 'box_room', 'living', 'kitchen_living'];

describe('planLayout', () => {
  it('plans a dwelling of every residential type with a bathroom, a kitchen and somewhere to sleep', () => {
    for (const type of RESIDENTIAL) {
      const w = sampleOfType(big, type, 1, 7).length ? big : small;
      const [[pi, d]] = sampleOfType(w, type, 1, 7);
      const p = planLayout(w.city, w.pop, pi, d);
      expect(problems(w, pi, d, p), type).toEqual([]);
      const kinds = new Set(p.rooms.map((r) => r.kind));
      expect(kinds.has('bathroom'), type).toBe(true);
      expect(kinds.has('kitchen') || kinds.has('kitchen_living'), type).toBe(true);
      expect(p.rooms.some((r) => r.kind === 'bedroom' || r.kind === 'study_bedroom'), type).toBe(true);
      expect(p.kind, type).toBe(type === 'halls' ? 'halls_flat' : ['terrace', 'semi', 'detached', 'villa'].includes(type) ? 'house' : 'flat');
      if (p.kind === 'house') {
        expect(p.floors.length, type).toBeGreaterThanOrEqual(2);
        expect(p.rooms.filter((r) => r.floor === 0).some((r) => r.kind === 'bedroom'), type).toBe(false);
      } else expect(p.floors.length, type).toBe(1);
      if (type === 'shop_with_flats') expect(p.floors[0]).toBeGreaterThanOrEqual(1);
      if (type === 'villa') expect(p.rooms.some((r) => r.kind === 'dining' || r.kind === 'utility' || r.kind === 'box_room')).toBe(true);
    }
  });

  it('500 sampled dwellings across both cities: inside, no overlaps, reachable, minimum sizes, everyone sleeps once', () => {
    const picks: [World, number, number][] = [];
    for (const [w, seed] of [[big, 11], [small, 12]] as [World, number][])
      RESIDENTIAL.forEach((t, k) => { for (const [pi, d] of sampleOfType(w, t, 28, seed * 100 + k)) picks.push([w, pi, d]); });
    const r = makeRng(99);
    while (picks.length < 500) {
      const w = r.chance(0.5) ? big : small;
      const pi = r.int(0, w.city.plots.length - 1);
      if (w.city.plots[pi].dwellings > 0) picks.push([w, pi, r.int(0, w.city.plots[pi].dwellings - 1)]);
    }
    expect(picks.length).toBeGreaterThanOrEqual(500);
    const bad: string[] = [];
    for (const [w, pi, d] of picks) {
      const p = planLayout(w.city, w.pop, pi, d);
      bad.push(...problems(w, pi, d, p));
      for (const room of p.rooms) if (room.sleeps.length) expect(SLEEP_KINDS).toContain(room.kind);
      expect(p.rooms.filter((x) => x.kind === 'living' || x.kind === 'kitchen_living').reduce((s, x) => s + x.sleeps.length, 0)).toBeLessThanOrEqual(1);
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('every dwelling in the seed-2 city plans validly', () => {
    const bad: string[] = [];
    small.city.plots.forEach((pl, pi) => { for (let d = 0; d < pl.dwellings; d++) bad.push(...problems(small, pi, d, planLayout(small.city, small.pop, pi, d))); });
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('tenement flats on one landing do not overlap and fit within the plot width', () => {
    for (const w of [big, small]) {
      let checked = 0;
      w.city.plots.forEach((pl, pi) => {
        if (pl.type !== 'tenement' || checked >= 300) return;
        checked++;
        const units = subUnits(pl);
        const { W } = plotSize(w, pi);
        const byFloor = new Map<string, Rect[]>();
        units.forEach((u, d) => { const f = u.split('/')[0]; (byFloor.get(f) ?? byFloor.set(f, []).get(f)!).push(planLayout(w.city, w.pop, pi, d).outline); });
        for (const outs of byFloor.values()) {
          for (let i = 0; i < outs.length; i++) for (let j = i + 1; j < outs.length; j++) expect(overlap(outs[i], outs[j])).toBeLessThanOrEqual(0.01);
          expect(Math.min(...outs.map((o) => o.x))).toBeGreaterThanOrEqual(-EPS);
          expect(Math.max(...outs.map((o) => o.x + o.w))).toBeLessThanOrEqual(W + EPS);
        }
        units.forEach((u, d) => expect(planLayout(w.city, w.pop, pi, d).floors).toEqual([Number(u.split('/')[0])]));
      });
      expect(checked).toBeGreaterThan(0);
    }
  });

  it('halls flats have one study bedroom per resident, each sleeping that student', () => {
    for (const w of [big, small]) {
      for (const [pi, d] of sampleOfType(w, 'halls', 20, 5)) {
        const p = planLayout(w.city, w.pop, pi, d);
        const people = residents(w, pi, d);
        const studies = p.rooms.filter((r) => r.kind === 'study_bedroom');
        expect(studies.length).toBe(people.length);
        expect(studies.map((r) => r.sleeps.length)).toEqual(studies.map(() => 1));
        expect(studies.map((r) => r.sleeps[0]).sort((a, b) => a - b)).toEqual(people);
        expect(p.rooms.filter((r) => r.kind === 'kitchen_living').length).toBe(1);
        const baths = p.rooms.filter((r) => r.kind === 'bathroom').length;
        expect(baths >= 1 && baths <= 2).toBe(true);
      }
    }
  });

  it('Review Focus 1: the largest household in a flat still sleeps everyone, at most 3 to a bedroom', () => {
    for (const w of [big, small]) {
      let best: [number, number, number] = [-1, -1, 0];
      w.city.plots.forEach((pl, pi) => {
        if (pl.type !== 'tenement' && pl.type !== 'flats' && pl.type !== 'tower') return;
        for (let d = 0; d < pl.dwellings; d++) { const n = residents(w, pi, d).length; if (n > best[2]) best = [pi, d, n]; }
      });
      const [pi, d, n] = best;
      expect(n).toBeGreaterThanOrEqual(5);
      const p = planLayout(w.city, w.pop, pi, d);
      expect(problems(w, pi, d, p)).toEqual([]);
      for (const r of p.rooms) if (r.kind === 'bedroom' || r.kind === 'box_room') expect(r.sleeps.length).toBeLessThanOrEqual(3);
    }
  });

  it('Review Focus 3: the narrowest terrace and the narrowest three-door tenement still plan', () => {
    let terrace = -1, tenement = -1;
    big.city.plots.forEach((pl, pi) => {
      if (pl.type === 'terrace' && (terrace < 0 || plotSize(big, pi).W < plotSize(big, terrace).W)) terrace = pi;
      if (pl.type === 'tenement' && pl.dwellings % 3 === 0 && pl.dwellings !== 6 && (tenement < 0 || plotSize(big, pi).W < plotSize(big, tenement).W)) tenement = pi;
    });
    expect(plotSize(big, terrace).W).toBeLessThan(5.2);
    for (const pi of [terrace, tenement])
      for (let d = 0; d < big.city.plots[pi].dwellings; d++) expect(problems(big, pi, d, planLayout(big.city, big.pop, pi, d))).toEqual([]);
  });

  it('is deterministic', () => {
    for (const [pi, d] of [...sampleOfType(big, 'tenement', 5, 3), ...sampleOfType(big, 'villa', 5, 3), ...sampleOfType(big, 'tower', 5, 3)])
      expect(planLayout(big.city, big.pop, pi, d)).toEqual(planLayout(big.city, big.pop, pi, d));
  });

  it('costs under 5 ms per dwelling (median over 200 at seed 1 / 15000)', () => {
    const picks: [number, number][] = [];
    RESIDENTIAL.forEach((t, k) => picks.push(...sampleOfType(big, t, 23, 400 + k)));
    const times: number[] = [];
    for (const [pi, d] of picks.slice(0, 200)) {
      const t0 = performance.now();
      planLayout(big.city, big.pop, pi, d);
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    console.log(`planLayout median ${median.toFixed(3)} ms over ${times.length} dwellings`);
    expect(median).toBeLessThan(5);
  });
});
