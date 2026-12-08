import { expect, test } from 'vitest';
import { dsin, dcos, datan2, dexp, dlog, dpow, dhypot } from '../../src/core/dmath';
import { fnv1a32, hashNumbers } from '../../src/core/hash';

test('dmath accurate to 1e-9 vs Math', () => {
  for (let x = -20; x <= 20; x += 0.0137) {
    expect(Math.abs(dsin(x) - Math.sin(x))).toBeLessThan(1e-9);
    expect(Math.abs(dcos(x) - Math.cos(x))).toBeLessThan(1e-9);
    expect(Math.abs(dexp(x / 4) - Math.exp(x / 4)) / Math.exp(x / 4)).toBeLessThan(1e-9);
  }
  for (const [y, x] of [[1, 1], [-1, 1], [1, -1], [-1, -1], [0, 1], [0, -1], [1, 0], [-1, 0], [0, 0]])
    expect(Math.abs(datan2(y, x) - Math.atan2(y, x))).toBeLessThan(1e-9);
  expect(Math.abs(dpow(2.5, 3.3) - Math.pow(2.5, 3.3))).toBeLessThan(1e-9);
});
test('datan2 over a sweep, dlog, dpow, dhypot', () => {
  for (let a = -3.1; a <= 3.1; a += 0.0173)
    expect(Math.abs(datan2(Math.sin(a) * 7, Math.cos(a) * 7) - Math.atan2(Math.sin(a) * 7, Math.cos(a) * 7))).toBeLessThan(1e-9);
  for (const x of [1e-6, 0.01, 0.5, 1, 2, 10, 12345.678, 1e9])
    expect(Math.abs(dlog(x) - Math.log(x)) / Math.max(1, Math.abs(Math.log(x)))).toBeLessThan(1e-9);
  expect(dpow(3, 4)).toBe(81);
  expect(dpow(2, -2)).toBe(0.25);
  expect(dpow(5, 0)).toBe(1);
  expect(dpow(0, 2.5)).toBe(0);
  expect(dhypot(3, 4)).toBe(5);
});
test('hashing is stable and quantised', () => {
  expect(fnv1a32('')).toBe(0x811c9dc5);
  expect(fnv1a32('a')).toBe(0xe40c292c);
  expect(hashNumbers([1.0001, 2])).toBe(hashNumbers([1.0002, 2]));
  expect(hashNumbers([1.001, 2])).not.toBe(hashNumbers([1.003, 2]));
});
