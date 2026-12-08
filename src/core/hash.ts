// Stable, engine-independent hashing (integer maths only).

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;

/** 32-bit FNV-1a over UTF-16 code units. `h` chains a previous hash. */
export function fnv1a32(s: string, h: number = FNV_OFFSET): number {
  let x = h >>> 0;
  for (let i = 0; i < s.length; i++) {
    x ^= s.charCodeAt(i);
    x = Math.imul(x, FNV_PRIME) >>> 0;
  }
  return x >>> 0;
}

function mixWord(h: number, w: number): number {
  let x = h;
  for (let i = 0; i < 4; i++) {
    x ^= (w >>> (i * 8)) & 0xff;
    x = Math.imul(x, FNV_PRIME) >>> 0;
  }
  return x;
}

/** Hash numbers after quantising each to 1e-3, so float noise below that is ignored. */
export function hashNumbers(a: ArrayLike<number>, h: number = FNV_OFFSET): number {
  let x = h >>> 0;
  for (let i = 0; i < a.length; i++) {
    const q = Math.round(a[i] * 1000);
    if (!Number.isFinite(q)) { x = mixWord(x, 0x7fc00000); continue; }
    x = mixWord(x, q | 0);
    x = mixWord(x, Math.floor(q / 4294967296) | 0);
  }
  return x >>> 0;
}
