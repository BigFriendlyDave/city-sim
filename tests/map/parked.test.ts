import { describe, expect, it } from 'vitest';
import type { CarsAnswer } from '../../src/game/protocol';
import { nearFirst, parkedCars, type Parked } from '../../src/map/parked';
import type { SceneCar } from '../../src/street/types';

const space = (id: string, x = 0): SceneCar => ({ id, at: { x, y: 0 }, z: 0, along: { x: 1, y: 0 }, rise: 0, lean: 0, shape: 'hatch', colour: '#111111' });
const van = (id: string): NonNullable<CarsAnswer[number]> => ({ id, shape: 'van', colour: '#222222' });
const tick = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

/** A case whose answers are given by hand. */
function desk(wanted: { near: string[]; all: string[] }) {
  const asked: { spaces: string[]; answer(p: Parked | null): void; fail(): void }[] = [];
  const d = { stamp: 'day' as string | null, wanted, asked, changes: 0 };
  const cars = parkedCars({
    stamp: () => d.stamp, wanted: () => d.wanted, changed: () => { d.changes++; },
    ask: (spaces) => new Promise((answer, reject) => { asked.push({ spaces, answer, fail: () => reject(new Error('no')) }); }),
  });
  return { d, cars };
}

describe('the cars drawn during a case', () => {
  it('are the street\'s own with no case, and nothing is asked', async () => {
    const { d, cars } = desk({ near: ['a'], all: ['a'] });
    d.stamp = null;
    await cars.refresh();
    expect(d.asked).toEqual([]);
    expect(cars.dress([space('a')])).toEqual([space('a')]);
  });

  it('come nearest first, stand in the spaces they are said to, and settle once the nearest are known', async () => {
    const { d, cars } = desk({ near: ['a', 'b'], all: ['a', 'b', 'c'] });
    let ready = false;
    void cars.refresh().then(() => { ready = true; });
    expect(cars.dress([space('a')])).toEqual([]);
    expect(d.asked[0].spaces).toEqual(['a', 'b']);
    d.asked[0].answer({ stamp: 'day', cars: [van('z'), null] });
    await tick();
    expect(ready).toBe(true);
    expect(cars.dress([space('a', 7), space('b'), space('c')])).toEqual([{ ...space('a', 7), ...van('z') }]);
    expect(d.asked[1].spaces).toEqual(['c']);
    d.asked[1].answer({ stamp: 'day', cars: [van('c')] });
    await tick();
    expect(d.asked.length).toBe(2);
    // walking on: only what is new is asked about
    d.wanted = { near: ['b', 'c'], all: ['b', 'c', 'd'] };
    void cars.refresh();
    expect(d.asked[2].spaces).toEqual(['d']);
  });

  it('keep still until all of a new time is known', async () => {
    const { d, cars } = desk({ near: ['a'], all: ['a', 'b'] });
    void cars.refresh();
    d.asked[0].answer({ stamp: 'day', cars: [van('a')] });
    await tick();
    d.asked[1].answer({ stamp: 'day', cars: [van('b')] });
    await tick();
    d.stamp = 'night';
    void cars.refresh();
    const at = [space('a'), space('b')];
    expect(cars.dress(at).map((c) => c.id)).toEqual(['a', 'b']);
    expect(d.asked[2].spaces).toEqual(['a', 'b']);
    d.asked[2].answer({ stamp: 'night', cars: [null, van('b')] });
    await tick();
    expect(cars.dress(at).map((c) => c.id)).toEqual(['b']);
  });

  it('are asked about again if the clock moved while asking', async () => {
    const { d, cars } = desk({ near: ['a'], all: ['a'] });
    void cars.refresh();
    d.stamp = 'night';
    void cars.refresh();
    d.asked[0].answer({ stamp: 'night', cars: [van('x')] });
    await tick();
    expect(cars.dress([space('a')])).toEqual([]);
    d.asked[1].answer({ stamp: 'night', cars: [null] });
    await tick();
    expect(d.asked.length).toBe(2);
    expect(cars.dress([space('a')])).toEqual([]);
  });

  it('are the street\'s own again when the case ends or cannot say', async () => {
    const { d, cars } = desk({ near: ['a'], all: ['a'] });
    void cars.refresh();
    d.asked[0].answer({ stamp: 'day', cars: [null] });
    await tick();
    d.stamp = null;
    await cars.refresh();
    expect(cars.dress([space('a')])).toEqual([space('a')]);
    d.stamp = 'late';
    const settled = cars.refresh();
    d.asked[1].fail();
    await settled;
    expect(cars.dress([space('a')])).toEqual([space('a')]);
    expect(d.changes).toBeGreaterThan(2);
  });

  it('are drawn again if the case ends before it has said anything', async () => {
    const { d, cars } = desk({ near: ['a'], all: ['a'] });
    const settled = cars.refresh();
    d.stamp = null;
    d.asked[0].answer(null);
    await settled;
    expect(d.changes).toBe(1);
    expect(cars.dress([space('a')])).toEqual([space('a')]);
  });

  it('are wanted within a radius first', () => {
    expect(nearFirst([space('a', 10), space('b', 90)], { x: 0, y: 0 }, 50)).toEqual({ near: ['a'], all: ['a', 'b'] });
  });
});
