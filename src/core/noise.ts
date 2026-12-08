import { dsin, dcos } from './dmath';

const GRAD_N = 16;
const GX = new Float64Array(GRAD_N);
const GY = new Float64Array(GRAD_N);
for (let i = 0; i < GRAD_N; i++) {
  const a = (i * 2 * 3.141592653589793) / GRAD_N;
  GX[i] = dcos(a);
  GY[i] = dsin(a);
}

function hash2(seed: number, x: number, y: number): number {
  let h = (seed ^ Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

const fade = (t: number): number => t * t * t * (t * (t * 6 - 15) + 10);

export function makeNoise(seed: number): {
  noise2(x: number, y: number): number;
  fbm(x: number, y: number, octaves: number, lacunarity?: number, gain?: number): number;
} {
  const s = seed | 0;
  const corner = (ix: number, iy: number, fx: number, fy: number): number => {
    const g = hash2(s, ix, iy) & (GRAD_N - 1);
    return GX[g] * fx + GY[g] * fy;
  };
  const noise2 = (x: number, y: number): number => {
    const fx0 = Math.floor(x), fy0 = Math.floor(y);
    const ix = fx0 | 0, iy = fy0 | 0;
    const fx = x - fx0, fy = y - fy0;
    const u = fade(fx), v = fade(fy);
    const n00 = corner(ix, iy, fx, fy);
    const n10 = corner(ix + 1, iy, fx - 1, fy);
    const n01 = corner(ix, iy + 1, fx, fy - 1);
    const n11 = corner(ix + 1, iy + 1, fx - 1, fy - 1);
    const a = n00 + (n10 - n00) * u;
    const b = n01 + (n11 - n01) * u;
    // unit gradients give |value| <= sqrt(2)/2; scale to fill [-1,1]
    const r = (a + (b - a) * v) * 1.4142135623730951;
    return r < -1 ? -1 : r > 1 ? 1 : r;
  };
  const fbm = (x: number, y: number, octaves: number, lacunarity = 2, gain = 0.5): number => {
    let sum = 0, amp = 1, norm = 0, f = 1;
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise2(x * f, y * f);
      norm += amp;
      amp *= gain;
      f *= lacunarity;
    }
    return norm === 0 ? 0 : sum / norm;
  };
  return { noise2, fbm };
}
