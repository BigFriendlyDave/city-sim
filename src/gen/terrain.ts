import { makeNoise } from '../core/noise';
import { makeRng, deriveSeed } from '../core/rng';
import { dcos, dsin, dexp } from '../core/dmath';
import type { Terrain } from '../model/types';

const CELL = 25;
/** Half-width of the flat valley floor: the meander belt of the main river stays on it (metres). */
const FLOOR_HALF_WIDTH = 950;
/** Distance over which the valley side rises from the floor to its full height. */
const FLOOR_RAMP = 1650;
const DEG = 3.141592653589793 / 180;

const smoothstep = (a: number, b: number, v: number): number => {
  const t = Math.min(1, Math.max(0, (v - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function generateTerrain(seed: number, size: number): Terrain {
  const s = deriveSeed(seed, 'terrain');
  const { fbm } = makeNoise(s);
  const rng = makeRng(deriveSeed(seed, 'terrain.drumlins'));
  const w = Math.floor(size / CELL) + 1;
  const h = w;
  const height = new Float32Array(w * h);

  // Valley line (1-D fbm, offset off the integer lattice).
  const riverLineY: number[] = new Array(w);
  for (let i = 0; i < w; i++) {
    riverLineY[i] = 0.55 * size + 600 * fbm((i * CELL) / 4000 + 0.37, 0.61, 3);
  }

  // Drumlins: Gaussian ellipses, WNW-ESE, kept clear of the valley.
  const count = rng.int(40, 70);
  const drumlins: { x: number; y: number; len: number; wid: number; angle: number; hgt: number }[] = [];
  for (let tries = 0; drumlins.length < count && tries < count * 50; tries++) {
    const x = rng.range(0, size);
    const y = rng.range(0, size);
    const col = Math.min(w - 1, Math.max(0, Math.round(x / CELL)));
    if (Math.abs(y - riverLineY[col]) <= FLOOR_HALF_WIDTH + 400) continue;
    drumlins.push({
      x, y,
      len: rng.range(600, 1200),
      wid: rng.range(250, 450),
      angle: (20 + rng.range(-8, 8)) * DEG, // WNW-ESE: runs east-and-south in the y-south frame
      hgt: rng.range(12, 30),
    });
  }

  for (let j = 0; j < h; j++) {
    const y = j * CELL;
    for (let i = 0; i < w; i++) {
      const x = i * CELL;
      const off = Math.abs(y - riverLineY[i]);
      const base = 20 + 90 * smoothstep(FLOOR_HALF_WIDTH, FLOOR_HALF_WIDTH + FLOOR_RAMP, off);
      // flat valley floor so the meander belt sits in low ground; rolling relief fades in beside it
      const floor = smoothstep(FLOOR_HALF_WIDTH, FLOOR_HALF_WIDTH + FLOOR_RAMP, off);
      const rolling = 25 * fbm(x / 1500 + 0.37, y / 1500 + 0.71, 4) * floor;
      height[j * w + i] = base + rolling;
    }
  }

  for (const d of drumlins) {
    const ca = dcos(d.angle), sa = dsin(d.angle);
    const sl = d.len / 4, sw = d.wid / 4;
    // bounding radius of 3 sigma along the long axis covers the footprint
    const r = 3 * sl;
    const i0 = Math.max(0, Math.floor((d.x - r) / CELL)), i1 = Math.min(w - 1, Math.ceil((d.x + r) / CELL));
    const j0 = Math.max(0, Math.floor((d.y - r) / CELL)), j1 = Math.min(h - 1, Math.ceil((d.y + r) / CELL));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i * CELL - d.x, dy = j * CELL - d.y;
        const u = dx * ca + dy * sa;
        const v = -dx * sa + dy * ca;
        const e = (u * u) / (2 * sl * sl) + (v * v) / (2 * sw * sw);
        if (e < 9) height[j * w + i] += d.hgt * dexp(-e);
      }
    }
  }

  for (let k = 0; k < height.length; k++) {
    height[k] = Math.min(160, Math.max(0, height[k]));
  }

  return {
    size, cell: CELL, w, h, height, riverLineY,
    debug: { drumlins: drumlins.map(({ x, y, len, wid, angle }) => ({ x, y, len, wid, angle })) },
  };
}

function sample(t: Terrain, i: number, j: number): number {
  const ci = Math.min(t.w - 1, Math.max(0, i));
  const cj = Math.min(t.h - 1, Math.max(0, j));
  return t.height[cj * t.w + ci];
}

/** Bilinear height in metres; coordinates outside the map are clamped. */
export function heightAt(t: Terrain, x: number, y: number): number {
  const fx = Math.min(t.w - 1, Math.max(0, x / t.cell));
  const fy = Math.min(t.h - 1, Math.max(0, y / t.cell));
  const i = Math.min(t.w - 2, Math.floor(fx)), j = Math.min(t.h - 2, Math.floor(fy));
  const tx = fx - i, ty = fy - j;
  const a = sample(t, i, j) * (1 - tx) + sample(t, i + 1, j) * tx;
  const b = sample(t, i, j + 1) * (1 - tx) + sample(t, i + 1, j + 1) * tx;
  return a * (1 - ty) + b * ty;
}

/** Rise over run (gradient magnitude) from central differences. */
export function slopeAt(t: Terrain, x: number, y: number): number {
  const d = t.cell;
  const gx = (heightAt(t, x + d, y) - heightAt(t, x - d, y)) / (2 * d);
  const gy = (heightAt(t, x, y + d) - heightAt(t, x, y - d)) / (2 * d);
  return Math.sqrt(gx * gx + gy * gy);
}
