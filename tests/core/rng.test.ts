import { expect, test } from 'vitest';
import { makeRng, deriveSeed, seedFromInput } from '../../src/core/rng';

test('same seed same sequence', () => {
  const a = makeRng(42), b = makeRng(42);
  expect([...Array(100)].map(() => a.next())).toEqual([...Array(100)].map(() => b.next()));
});
test('next in [0,1) and int inclusive', () => {
  const r = makeRng(1);
  for (let i = 0; i < 10000; i++) { const v = r.next(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  const seen = new Set<number>(); for (let i = 0; i < 1000; i++) seen.add(r.int(3, 5));
  expect([...seen].sort()).toEqual([3, 4, 5]);
});
test('deriveSeed differs per label and is stable', () => {
  expect(deriveSeed(7, 'terrain')).toBe(deriveSeed(7, 'terrain'));
  expect(deriveSeed(7, 'terrain')).not.toBe(deriveSeed(7, 'water'));
});
test('seedFromInput normalises odd input', () => {
  expect(seedFromInput('123')).toBe(123);
  for (const s of ['', '  ', '-5', '99999999999999', 'Glasgow!', '1.5']) {
    const v = seedFromInput(s);
    expect(Number.isInteger(v)).toBe(true);
    expect(v).toBeGreaterThanOrEqual(0);
    expect(v).toBeLessThan(2 ** 32);
  }
  expect(seedFromInput('Glasgow!')).toBe(seedFromInput('Glasgow!'));
  expect(seedFromInput(' 123 ')).toBe(123);
});
test('range, pick, chance and weighted behave', () => {
  const r = makeRng(5);
  for (let i = 0; i < 1000; i++) { const v = r.range(2, 4); expect(v).toBeGreaterThanOrEqual(2); expect(v).toBeLessThan(4); }
  expect(['a', 'b']).toContain(r.pick(['a', 'b']));
  expect(r.chance(0)).toBe(false);
  expect(r.chance(1)).toBe(true);
  for (let i = 0; i < 200; i++) expect(r.weighted([['x', 0], ['y', 1]])).toBe('y');
});
