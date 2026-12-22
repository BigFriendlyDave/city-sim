import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { isReal } from '../../src/gen/names';
import { buildPopulation } from '../../src/people/population';
import { relativesOf } from '../../src/people/family';
import { personId, personName } from '../../src/people/register';
import { staffList, TITLES } from '../../src/people/query';
import { staffOf } from '../../src/people/work';
import { buildRing } from '../../src/game/ring';
import type { Ring, Tie } from '../../src/game/types';
import type { Population } from '../../src/people/types';
import type { City } from '../../src/model/types';

const SEEDS = Array.from({ length: 25 }, (_, k) => k);

/** Distance squared between two plots' front-edge midpoints (footprint corners 0 -> 1). */
function frontDist2(city: City, a: number, b: number): number {
  const mid = (p: number) => {
    const [u, v] = city.plots[p].footprint;
    return { x: (u.x + v.x) / 2, y: (u.y + v.y) / 2 };
  };
  const m = mid(a), n = mid(b);
  return (m.x - n.x) * (m.x - n.x) + (m.y - n.y) * (m.y - n.y);
}

for (const [seed, size] of [[2, 3000], [4, 4000]] as const) {
  describe(`ring, city ${seed} at ${size}`, () => {
    let city: City;
    let pop: Population;
    let rings: Ring[];
    beforeAll(() => {
      city = generateCity(seed, { size });
      pop = buildPopulation(city);
      rings = SEEDS.map((s) => buildRing(city, pop, s));
    }, 240_000);

    const relative = (t: Tie) => relativesOf(pop, t.lower).some((r) => r.i === t.upper);
    const workmate = (t: Tie) => pop.work[t.lower] >= 0 && pop.work[t.lower] === pop.work[t.upper];
    const near = (t: Tie) => pop.plot[t.lower] === pop.plot[t.upper] || frontDist2(city, pop.plot[t.lower], pop.plot[t.upper]) <= 3600;
    const at = (ring: Ring, l: number) => ring.members.filter((i) => ring.level.get(i) === l);

    it('has level sizes within range', () => {
      for (const ring of rings) {
        expect(at(ring, 3)).toEqual([ring.boss]);
        expect(at(ring, 2).length).toBeGreaterThanOrEqual(2);
        expect(at(ring, 2).length).toBeLessThanOrEqual(3);
        expect(at(ring, 1).length).toBeGreaterThanOrEqual(4);
        expect(at(ring, 1).length).toBeLessThanOrEqual(5);
        expect(at(ring, 0).length).toBeGreaterThanOrEqual(8);
        expect(at(ring, 0).length).toBeLessThanOrEqual(10);
        expect(ring.level.size).toBe(ring.members.length);
      }
    });

    it('gives nobody a housemate with the same first name', () => {
      for (const ring of rings) for (const i of ring.members) {
        for (let j = 0; j < pop.count; j++) {
          if (j !== i && pop.plot[j] === pop.plot[i] && pop.dwelling[j] === pop.dwelling[i]) expect(pop.given[j]).not.toBe(pop.given[i]);
        }
      }
    });

    it('is made of distinct adults with no real names, listed in order', () => {
      rings.forEach((ring, k) => {
        expect(ring.caseSeed).toBe(k);
        expect(ring.members).toEqual([...new Set(ring.members)].sort((a, b) => a - b));
        expect(new Set(ring.members.map((i) => personName(pop, i))).size).toBe(ring.members.length);
        for (const i of ring.members) {
          expect(pop.age[i]).toBeGreaterThanOrEqual(18);
          expect(pop.age[i]).toBeLessThanOrEqual(75);
          expect(isReal(personName(pop, i)), personName(pop, i)).toBe(false);
        }
      });
    });

    it('puts someone of standing in charge', () => {
      for (const ring of rings) {
        const w = pop.work[ring.boss];
        expect(w).toBeGreaterThanOrEqual(0);
        const b = city.businesses[w];
        const oldest = staffOf(pop, w).every((j) => pop.age[j] <= pop.age[ring.boss]);
        const title = staffList(city, pop, b.id, 1e9).people.find((p) => p.id === personId(city, pop, ring.boss))!.jobTitle;
        const top = TITLES[b.trade][TITLES[b.trade].length - 1];
        expect(oldest || title === top, `${title} at ${b.name}`).toBe(true);
      }
    });

    it('ties every member upwards, and leads from the start to the person in charge', () => {
      for (const ring of rings) {
        expect(ring.level.get(ring.start)).toBe(0);
        for (const t of ring.ties) expect(ring.level.get(t.upper)).toBe(ring.level.get(t.lower)! + 1);
        for (const i of ring.members) if (i !== ring.boss) expect(ring.ties.some((t) => t.lower === i)).toBe(true);
        let i = ring.start;
        for (let step = 0; step < 3; step++) i = ring.ties.find((t) => t.lower === i)!.upper;
        expect(i).toBe(ring.boss);
        expect(ring.ties).toEqual([...ring.ties].sort((a, b) => a.lower - b.lower || a.upper - b.upper));
      }
    });

    it('gives each tie the kind the register supports', () => {
      let all = 0, secret = 0;
      for (const ring of rings) {
        for (const t of ring.ties) {
          if (t.kind === 'relative') expect(relative(t)).toBe(true);
          else if (t.kind === 'workmate') expect(workmate(t)).toBe(true);
          else if (t.kind === 'neighbour') expect(near(t)).toBe(true);
          else expect(relative(t) || workmate(t) || near(t)).toBe(false);
        }
        const s = ring.ties.filter((t) => t.kind === 'secret').length;
        expect(s).toBeGreaterThanOrEqual(1);
        expect(s * 2).toBeLessThanOrEqual(ring.ties.length);
        all += ring.ties.length; secret += s;
      }
      expect(secret).toBeLessThan(all / 2);
    });

    it('is not obvious', () => {
      for (const ring of rings) {
        const perPlot = new Map<number, number>();
        for (const i of ring.members) perPlot.set(pop.plot[i], (perPlot.get(pop.plot[i]) ?? 0) + 1);
        expect(Math.max(...perPlot.values())).toBeLessThanOrEqual(3);
        expect(pop.plot[ring.start]).not.toBe(pop.plot[ring.boss]);
        expect(pop.work[ring.start]).not.toBe(pop.work[ring.boss]);
      }
    });

    it('spreads the start\'s chain over four homes', () => {
      for (const ring of rings) {
        const plots = [ring.start];
        for (let step = 0; step < 3; step++) plots.push(ring.ties.find((t) => t.lower === plots[step])!.upper);
        expect(new Set(plots.map((i) => pop.plot[i])).size).toBe(4);
      }
    });

    it('is the same from the same inputs and differs between case seeds', () => {
      for (const s of [0, 7, 24]) expect(buildRing(city, pop, s)).toEqual(rings[s]);
      expect(new Set(rings.map((r) => r.boss)).size).toBeGreaterThanOrEqual(20);
    });
  });
}

describe('ring, city 1 at 15000', () => {
  let city: City;
  let pop: Population;
  beforeAll(() => {
    city = generateCity(1, { size: 15000 });
    pop = buildPopulation(city);
  }, 600_000);

  it('builds in under 200 ms (median)', () => {
    const times = SEEDS.slice(0, 9).map((s) => {
      const t0 = performance.now();
      buildRing(city, pop, s);
      return performance.now() - t0;
    }).sort((a, b) => a - b);
    expect(times[4]).toBeLessThan(200);
  }, 60_000);
});
