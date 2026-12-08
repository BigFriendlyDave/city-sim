// Deterministic maths: only + - * / and Math.sqrt/floor/abs (all exact under IEEE 754),
// so results are bit-identical across JS engines.

const PI = 3.141592653589793;
const PIO2 = 1.5707963267948966;
const INV_PIO2 = 0.6366197723675814;
// Cody-Waite split of pi/2 (fdlibm): first part has trailing zero bits so k*P1 is exact.
const P1 = 1.5707963267341256;
const P2 = 6.077100506506192e-11;
const P3 = 2.0222662487959506e-21;
const LN2_HI = 6.931471803691238e-01;
const LN2_LO = 1.9082149292705877e-10;
const INV_LN2 = 1.4426950408889634;

function round(x: number): number { return Math.floor(x + 0.5); }

function sinPoly(r: number): number {
  const r2 = r * r;
  // f[i] = (2i+1)!
  const f = [1, 6, 120, 5040, 362880, 39916800, 6227020800, 1307674368000, 355687428096000,
    121645100408832000, 51090942171709440000, 25852016738884976640000];
  let acc = 0;
  for (let i = f.length - 1; i >= 0; i--) acc = (i % 2 === 0 ? 1 : -1) / f[i] + r2 * acc;
  return r * acc;
}

function cosPoly(r: number): number {
  const r2 = r * r;
  // f[i] = (2i)!
  const f = [1, 2, 24, 720, 40320, 3628800, 479001600, 87178291200, 20922789888000,
    6402373705728000, 2432902008176640000, 1124000727777607680000];
  let acc = 0;
  for (let i = f.length - 1; i >= 0; i--) acc = (i % 2 === 0 ? 1 : -1) / f[i] + r2 * acc;
  return acc;
}

/** Reduce x to r in [-pi/4, pi/4] and quadrant k mod 4. */
function reduce(x: number): [number, number] {
  const k = round(x * INV_PIO2);
  const r = ((x - k * P1) - k * P2) - k * P3;
  return [r, ((k % 4) + 4) % 4];
}

export function dsin(x: number): number {
  if (!Number.isFinite(x)) return NaN;
  const [r, q] = reduce(x);
  switch (q) {
    case 0: return sinPoly(r);
    case 1: return cosPoly(r);
    case 2: return -sinPoly(r);
    default: return -cosPoly(r);
  }
}

export function dcos(x: number): number {
  if (!Number.isFinite(x)) return NaN;
  const [r, q] = reduce(x);
  switch (q) {
    case 0: return cosPoly(r);
    case 1: return -sinPoly(r);
    case 2: return -cosPoly(r);
    default: return sinPoly(r);
  }
}

function atanPoly(t: number): number {
  // t in [0, ~0.2]
  const t2 = t * t;
  let acc = 0;
  for (let i = 14; i >= 0; i--) acc = (i % 2 === 0 ? 1 : -1) / (2 * i + 1) + t2 * acc;
  return t * acc;
}

function atan01(t: number): number {
  // t in [0, 1]; halve the angle twice via atan t = 2 atan(t / (1 + sqrt(1 + t^2)))
  const a = t / (1 + Math.sqrt(1 + t * t));
  const b = a / (1 + Math.sqrt(1 + a * a));
  return 4 * atanPoly(b);
}

export function datan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  const ax = Math.abs(x), ay = Math.abs(y);
  if (ax === 0 && ay === 0) return 0;
  let a = ax >= ay ? atan01(ay / ax) : PIO2 - atan01(ax / ay);
  if (x < 0) a = PI - a;
  return y < 0 ? -a : a;
}

export function dexp(x: number): number {
  if (Number.isNaN(x)) return NaN;
  if (x > 709.78) return Infinity;
  if (x < -745.2) return 0;
  const k = round(x * INV_LN2);
  const r = (x - k * LN2_HI) - k * LN2_LO;
  let acc = 0;
  for (let i = 18; i >= 0; i--) acc = 1 / FACT[i] + r * acc;
  // multiply by 2^k in exact steps (powers of two are exact)
  let out = acc;
  let n = k;
  while (n > 0) { const s = n > 500 ? 500 : n; out *= pow2(s); n -= s; }
  while (n < 0) { const s = n < -500 ? 500 : -n; out /= pow2(s); n += s; }
  return out;
}

const FACT: number[] = (() => {
  const f = [1];
  for (let i = 1; i <= 20; i++) f.push(f[i - 1] * i);
  return f;
})();

function pow2(n: number): number {
  let r = 1, b = 2, e = n;
  while (e > 0) { if (e % 2 === 1) r *= b; b *= b; e = Math.floor(e / 2); }
  return r;
}

export function dlog(x: number): number {
  if (Number.isNaN(x) || x < 0) return NaN;
  if (x === 0) return -Infinity;
  if (x === Infinity) return Infinity;
  let m = x, e = 0;
  while (m >= 1.4142135623730951) { m /= 2; e++; }
  while (m < 0.7071067811865476) { m *= 2; e--; }
  const s = (m - 1) / (m + 1);
  const s2 = s * s;
  let acc = 0;
  for (let i = 22; i >= 0; i--) acc = 1 / (2 * i + 1) + s2 * acc;
  return (e * LN2_HI + 2 * s * acc) + e * LN2_LO;
}

export function dpow(x: number, y: number): number {
  if (y === 0) return 1;
  if (Number.isNaN(x) || Number.isNaN(y)) return NaN;
  if (Number.isInteger(y) && Math.abs(y) <= 1024) {
    let r = 1, b = x, e = Math.abs(y);
    while (e > 0) { if (e % 2 === 1) r *= b; b *= b; e = Math.floor(e / 2); }
    return y < 0 ? 1 / r : r;
  }
  if (x < 0) return NaN;
  if (x === 0) return y > 0 ? 0 : Infinity;
  return dexp(y * dlog(x));
}

export function dhypot(...v: number[]): number {
  let s = 0;
  for (const a of v) s += a * a;
  return Math.sqrt(s);
}
