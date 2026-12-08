import { fnv1a32 } from './hash';

export type Rng = {
  /** Uniform in [0, 1). */
  next(): number;
  /** Uniform integer in [lo, hi], inclusive. */
  int(lo: number, hi: number): number;
  /** Uniform in [lo, hi). */
  range(lo: number, hi: number): number;
  pick<T>(a: readonly T[]): T;
  chance(p: number): boolean;
  weighted<T>(items: readonly [T, number][]): T;
};

function splitmix32(state: number): () => number {
  let s = state | 0;
  return () => {
    s = (s + 0x9e3779b9) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/** sfc32 generator, state seeded via splitmix32. */
export function makeRng(seed: number): Rng {
  const sm = splitmix32(seed);
  let a = sm(), b = sm(), c = sm(), d = sm();
  const raw = (): number => {
    const t = (((a + b) | 0) + d) | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = (c + (c << 3)) | 0;
    c = (c << 21) | (c >>> 11);
    c = (c + t) | 0;
    return t >>> 0;
  };
  for (let i = 0; i < 12; i++) raw();
  const next = (): number => raw() / 4294967296;
  return {
    next,
    int: (lo, hi) => lo + Math.floor(next() * (hi - lo + 1)),
    range: (lo, hi) => lo + next() * (hi - lo),
    pick: (arr) => arr[Math.floor(next() * arr.length)],
    chance: (p) => next() < p,
    weighted: (items) => {
      let total = 0;
      for (const it of items) total += it[1];
      let r = next() * total;
      let last = items[0][0];
      for (const [v, w] of items) {
        if (w <= 0) continue;
        last = v;
        if (r < w) return v;
        r -= w;
      }
      return last;
    },
  };
}

/** Derive an independent uint32 sub-seed for a named pipeline stage. */
export function deriveSeed(seed: number, label: string): number {
  let h = fnv1a32(label, ((seed >>> 0) ^ 0x811c9dc5) >>> 0);
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

/** Plain decimal below 2^32 is used as-is; anything else is hashed. */
export function seedFromInput(input: string): number {
  const t = input.trim();
  if (/^\d+$/.test(t)) {
    const n = Number(t);
    if (n < 4294967296) return n;
  }
  return fnv1a32(t);
}
