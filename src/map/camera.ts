import type { Vec2 } from '../core/geom';

export const MIN_MPP = 0.05;
export const MAX_MPP = 60;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** World-to-screen camera. mpp = metres per (CSS) pixel; screen centre is (cx, cy). */
export class Camera {
  cx: number;
  cy: number;
  mpp: number;
  w = 1024;
  h = 768;

  constructor(readonly size: number) {
    this.cx = size / 2;
    this.cy = size / 2;
    this.mpp = clamp(size / 700, MIN_MPP, MAX_MPP);
  }

  /** Ignores non-positive or non-finite sizes (e.g. a hidden canvas). */
  resize(w: number, h: number): void {
    if (!(w > 0) || !(h > 0) || !isFinite(w) || !isFinite(h)) return;
    this.w = w;
    this.h = h;
  }

  /** Show the whole city. */
  fit(): void {
    this.cx = this.cy = this.size / 2;
    this.mpp = clamp((this.size * 1.04) / Math.min(this.w, this.h), MIN_MPP, MAX_MPP);
  }

  private clampCentre(): void {
    const lo = -0.1 * this.size, hi = 1.1 * this.size;
    this.cx = clamp(this.cx, lo, hi);
    this.cy = clamp(this.cy, lo, hi);
  }

  panBy(dxPx: number, dyPx: number): void {
    this.cx -= dxPx * this.mpp;
    this.cy -= dyPx * this.mpp;
    this.clampCentre();
  }

  /** factor > 1 zooms in (fewer metres per pixel). The world point under (sx, sy) stays put unless clamped. */
  zoomAt(factor: number, sxPx: number, syPx: number): void {
    if (!(factor > 0) || !isFinite(factor)) return;
    const before = this.toWorld(sxPx, syPx);
    this.mpp = clamp(this.mpp / factor, MIN_MPP, MAX_MPP);
    this.cx = before.x - (sxPx - this.w / 2) * this.mpp;
    this.cy = before.y - (syPx - this.h / 2) * this.mpp;
    this.clampCentre();
  }

  toWorld(sx: number, sy: number): Vec2 {
    return { x: this.cx + (sx - this.w / 2) * this.mpp, y: this.cy + (sy - this.h / 2) * this.mpp };
  }

  toScreen(x: number, y: number): Vec2 {
    return { x: (x - this.cx) / this.mpp + this.w / 2, y: (y - this.cy) / this.mpp + this.h / 2 };
  }

  /** Tile z whose tiles (size / 2^z metres across, 256 px) best match the current scale; 0..9. */
  zoomLevel(dpr = 1, tileSize = 256): number {
    const z = Math.round(Math.log2((this.size * dpr) / (tileSize * this.mpp)));
    return clamp(z, 0, 9) || 0;
  }

  flyTo(p: Vec2, mpp: number): void {
    this.cx = p.x;
    this.cy = p.y;
    this.mpp = clamp(mpp, MIN_MPP, MAX_MPP);
    this.clampCentre();
  }
}
