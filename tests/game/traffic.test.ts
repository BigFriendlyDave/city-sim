import { describe, expect, it } from 'vitest';
import { dist } from '../../src/core/geom';
import { front, keeperOf, lookOf, ringCars } from '../../src/game/cars';
import type { Reaction } from '../../src/game/react';
import { skippedTown } from '../../src/game/react';
import { buildRing } from '../../src/game/ring';
import { whereIs } from '../../src/game/routine';
import { carIn, parkedIn, spotsOf, standsAt, visitOf, visitsNear } from '../../src/game/traffic';
import { generateCity } from '../../src/gen/city';
import { buildPopulation } from '../../src/people/population';
import { plotIndex } from '../../src/people/query';
import { carsOn } from '../../src/street/cars';

const city = generateCity(2, { size: 3000 }), pop = buildPopulation(city);
const rings = [0, 1, 2, 3, 4, 5].map((s) => buildRing(city, pop, s));
const every = city.streets.flatMap((s) => carsOn(city, s));
const DAY = 1440, NOON = DAY + 720, EVENING = DAY + 20 * 60, NIGHT = DAY + 60;
const work = (i: number) => front(city.plots[plotIndex(city, pop, city.businesses[pop.work[i]].plotId)]);

describe('where the cars are', () => {
  it('has every car in its own space at night', () => {
    for (const s of every) expect(carIn(city, pop, rings[0], s, NIGHT)?.id).toBe(s.id);
  });

  it('never has one car in two spaces, and agrees with itself both ways', () => {
    for (const ring of rings.slice(0, 3)) for (const t of [NOON, EVENING, 5 * DAY + 720, 6 * DAY + 20 * 60]) {
      const seen = new Set<string>();
      for (const s of every) {
        const c = carIn(city, pop, ring, s, t);
        if (!c) continue;
        expect(seen.has(c.id), c.id).toBe(false);
        seen.add(c.id);
        expect(standsAt(city, pop, ring, c, t)?.id).toBe(s.id);
      }
      for (const c of every) {
        const s = standsAt(city, pop, ring, c, t);
        if (s) expect(seen.has(c.id), c.id).toBe(true);
      }
    }
  }, 60_000);

  it('follows the keepers: by work when they are at work, gone when they are out', () => {
    let byWork = 0, away = 0;
    for (const s of every) {
      const c = carIn(city, pop, rings[0], s, NOON), i = c && keeperOf(city, pop, rings[0], c);
      if (!c || c.id === s.id) { if (!c) away++; continue; }
      byWork++;
      expect(whereIs(city, pop, i!, NOON)).toBe('work');
      expect(dist(s.at, work(i!))).toBeLessThanOrEqual(rings[0].level.has(i!) || i === rings[0].decoy ? 400 : 200);
      expect(dist(c.at, work(i!))).toBeGreaterThan(250);
    }
    expect(byWork).toBeGreaterThan(50);
    expect(away).toBeGreaterThan(50);
    // the streets are not stripped by day
    expect((every.length - away) / every.length).toBeGreaterThan(0.6);
  });

  it('puts the case\'s cars where they are said to be, and nobody else\'s could be meant', () => {
    for (const ring of rings) { const looks = [...ringCars(city, pop, ring).values()].map((s) => lookOf(s.car)); expect(new Set(looks).size).toBe(looks.length); }
    let jobs = 0, seen = 0;
    for (const ring of rings) for (const [i, home] of ringCars(city, pop, ring)) {
      const spots = spotsOf(city, pop, ring, i);
      expect(spots[0]).toMatchObject({ space: { id: home.car.id }, when: spots.length > 1 ? 'evenings' : expect.stringMatching(/evenings|most days/) });
      if (pop.work[i] >= 0) jobs++;
      const by = spots[1];
      if (!by) continue;
      seen++;
      expect(by.when).toBe('weekdays');
      expect(standsAt(city, pop, ring, by.car, NOON)?.id).toBe(by.space.id);
      const street = city.streets.find((s) => s.id === by.space.streetId)!;
      const alike = carsOn(city, street).flatMap((s) => carIn(city, pop, ring, s, NOON) ?? []).filter((c) => c.words === by.car.words && c.plate.endsWith(by.ends));
      expect(alike.map((c) => c.id)).toEqual([by.car.id]);
    }
    expect(seen).toBeGreaterThan(jobs * 0.4);
  });

  it('has people call on the same person every week, suspects mostly on those who answer to them', () => {
    let down = 0, up = 0, by = 0;
    for (const ring of rings) for (const i of [...ring.members, ...every.map((c) => keeperOf(city, pop, ring, c))]) {
      const v = i === null ? null : visitOf(city, pop, ring, i);
      if (!v) continue;
      const home = front(city.plots[pop.plot[v.host]]), tonight = v.dow * DAY + 20 * 60;
      expect(dist(v.space.at, home)).toBeLessThanOrEqual(150);
      expect(dist(front(city.plots[pop.plot[i!]]), home)).toBeGreaterThan(250);
      for (const t of [tonight, tonight + 7 * DAY]) {
        const there = whereIs(city, pop, v.host, t) === 'home';
        expect(standsAt(city, pop, ring, v.car, t)?.id).toBe(there ? v.space.id : undefined);
        expect(carIn(city, pop, ring, v.space, t)?.id).toBe(there ? v.car.id : undefined);
      }
      expect(standsAt(city, pop, ring, v.car, v.dow * DAY + 23 * 60)?.id).toBe(v.car.id);
      if (!ring.level.has(i!)) { by++; continue; }
      const tie = ring.ties.find((t) => (t.lower === i && t.upper === v.host) || (t.upper === i && t.lower === v.host));
      if (tie) { if (tie.upper === i) down++; else up++; } else throw new Error('calls on nobody of theirs');
      // not once the ring is wary
      const react: Reaction = { step: 2, since: null, movedAt: null, kept: new Set() };
      expect(standsAt(city, pop, ring, v.car, tonight, react)).toBeNull();
      expect(carIn(city, pop, ring, v.space, tonight, react)).toBeNull();
      expect(visitsNear(city, pop, ring, home, 150, 1).some((x) => x.by === i)).toBe(true);
      expect(visitsNear(city, pop, ring, home, 150, 2).some((x) => x.by === i)).toBe(false);
    }
    expect(down).toBeGreaterThan(15);
    expect(down).toBeGreaterThan(2 * up);
    expect(by).toBeGreaterThan(down);
  }, 60_000);

  it('is gone with whoever leaves town', () => {
    let gone = 0;
    for (const ring of rings) {
      const react: Reaction = { step: 3, since: 7 * 60, movedAt: null, kept: new Set() }, i = skippedTown(ring, NOON, react.since)!;
      const car = ringCars(city, pop, ring).get(i)?.car;
      if (!car) continue;
      gone++;
      for (const t of [NOON, EVENING, NIGHT]) expect(standsAt(city, pop, ring, car, t, react)).toBeNull();
    }
    expect(gone).toBeGreaterThan(0);
  });

  it('answers the same whatever was asked before, and nothing for no such space', () => {
    const ids = every.map((c) => c.id), a = parkedIn(city, pop, buildRing(city, pop, 1), ids, NOON);
    expect(parkedIn(city, pop, buildRing(city, pop, 1), [...ids].reverse(), NOON).reverse()).toEqual(a);
    expect(parkedIn(city, pop, rings[1], ['x', '999999:0:0'], NOON)).toEqual([null, null]);
  }, 60_000);
});
