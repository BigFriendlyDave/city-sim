import type { Rng } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist, perp, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';

/** Spacing of the generated points, metres. */
const POINT_STEP = 25;
const TWO_PI = 2 * 3.141592653589793;
/** Wavelength of a bend is this many local river widths. */
export const MEANDER_WAVELENGTH_PER_WIDTH = 11;
/** Slow variation of wavelength and amplitude along the river. */
const REACH_LENGTH = 2000;
const WAVELENGTH_JITTER = 0.2;
const AMPLITUDE_JITTER = 0.12;
/** Bends within tightR of tightNear have their wavelength cut by up to this fraction. */
const TIGHTEN = 0.25;
/** Amplitude is faded in over this many metres (or a fifth of the axis) at both ends. */
const TAPER_LENGTH = 1200;
/** The deflection amplitude of the sine-generated curve, in radians, is searched in this range. */
const MAX_DEFLECTION = 1.75;
/** Each failed self-approach test scales the deflection by this factor. */
const SHRINK = 0.93;
/** Arc distance beyond which two parts of the curve count as non-adjacent, in widths. */
const ADJACENT_WIDTHS = 4;

/** Arc length divided by end-to-end distance. */
export function sinuosity(pts: Vec2[]): number {
  const d = dist(pts[0], pts[pts.length - 1]);
  return d === 0 ? 1 : polylineLength(pts) / d;
}

/** Piecewise-linear random profile with one knot per REACH_LENGTH. */
function profile(rng: Rng, length: number, jitter: number): (s: number) => number {
  const n = Math.max(2, Math.ceil(length / REACH_LENGTH) + 1);
  const knots: number[] = [];
  for (let i = 0; i < n; i++) knots.push(1 + rng.range(-jitter, jitter));
  return (s) => {
    const f = Math.min(n - 1 - 1e-9, Math.max(0, s / REACH_LENGTH));
    const i = Math.floor(f);
    return knots[i] + (knots[i + 1] - knots[i]) * (f - i);
  };
}

/**
 * A sine-generated meandering curve about the axis (Langbein-Leopold): the heading deviates from
 * the axis heading by deflection * sin(phase), the phase advancing 2 pi per local wavelength.
 * Wavelength is MEANDER_WAVELENGTH_PER_WIDTH x the local width, shortened near `tightNear`; the
 * deflection is solved by bisection so that arc length / axis length reaches opts.sinuosity,
 * then reduced where two non-adjacent parts of the curve come within 2 x width of each other.
 * Points are about 25 m apart, start and end exactly on the axis ends.
 */
export function meanderLine(
  axis: Vec2[], width: (s: number) => number, rng: Rng,
  opts: { sinuosity: number; tightNear?: Vec2; tightR?: number },
): Vec2[] {
  const axisLen = polylineLength(axis);
  const cum: number[] = [0];
  for (let i = 1; i < axis.length; i++) cum.push(cum[i - 1] + dist(axis[i - 1], axis[i]));
  /** Point and unit direction on the axis at chainage s (binary search over the cumulative length). */
  const pointAtChainage = (s: number): { pt: Vec2; dir: Vec2 } => {
    let a = 0, b = axis.length - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (cum[m] <= s) a = m; else b = m; }
    const l = cum[b] - cum[a] || 1;
    const t = Math.min(1, Math.max(0, (s - cum[a]) / l));
    return {
      pt: { x: axis[a].x + (axis[b].x - axis[a].x) * t, y: axis[a].y + (axis[b].y - axis[a].y) * t },
      dir: { x: (axis[b].x - axis[a].x) / l, y: (axis[b].y - axis[a].y) / l },
    };
  };
  const wl = profile(rng, axisLen, WAVELENGTH_JITTER);
  const amp = profile(rng, axisLen, AMPLITUDE_JITTER);
  const phase0 = rng.range(0, TWO_PI);
  const taper = Math.min(TAPER_LENGTH, axisLen / 5);

  const wavelengthAt = (s: number): number => {
    let w = MEANDER_WAVELENGTH_PER_WIDTH * width(s) * wl(s);
    if (opts.tightNear && opts.tightR) {
      const d = dist(pointAtChainage(s).pt, opts.tightNear);
      w *= 1 - TIGHTEN * Math.max(0, 1 - d / opts.tightR);
    }
    return w;
  };
  const taperAt = (s: number): number => {
    const e = Math.min(s, axisLen - s);
    const u = Math.min(1, Math.max(0, e / taper));
    return u * u * (3 - 2 * u);
  };

  const build = (deflection: number): { pts: Vec2[]; widths: number[] } => {
    const raw: { along: number; across: number }[] = [{ along: 0, across: 0 }];
    let along = 0, across = 0, ph = phase0;
    for (let i = 0; i < 100000 && along < axisLen; i++) {
      const w = wavelengthAt(along);
      const theta = deflection * amp(along) * taperAt(along) * dsin(ph);
      ph += (TWO_PI * POINT_STEP) / w;
      along += POINT_STEP * dcos(theta);
      across += POINT_STEP * dsin(theta);
      if (along >= axisLen) break;
      raw.push({ along, across });
    }
    // the sine-generated curve has a small net lateral drift: shear it back onto the axis end
    const drift = across / axisLen;
    const pts: Vec2[] = [];
    const widths: number[] = [];
    for (const r of raw) {
      const { pt, dir } = pointAtChainage(r.along);
      const n = perp(dir);
      const c = r.across - drift * r.along;
      pts.push({ x: pt.x + n.x * c, y: pt.y + n.y * c });
      widths.push(width(r.along));
    }
    const last = axis[axis.length - 1];
    pts[0] = { x: axis[0].x, y: axis[0].y };
    pts.push({ x: last.x, y: last.y });
    widths.push(width(axisLen));
    return { pts, widths };
  };

  const approaches = (pts: Vec2[], widths: number[]): boolean => {
    const cum = [0];
    for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + dist(pts[i - 1], pts[i]));
    for (let i = 0; i < pts.length; i++) {
      const lim = 2 * widths[i];
      const adj = ADJACENT_WIDTHS * widths[i];
      for (let j = i + 1; j < pts.length; j++) {
        if (cum[j] - cum[i] <= adj) continue;
        const dx = pts[j].x - pts[i].x;
        if (dx > lim || dx < -lim) continue;
        const dy = pts[j].y - pts[i].y;
        if (dx * dx + dy * dy < lim * lim) return true;
      }
    }
    return false;
  };

  // bisection on the deflection for the target sinuosity
  let lo = 0, hi = MAX_DEFLECTION;
  for (let it = 0; it < 28; it++) {
    const mid = (lo + hi) / 2;
    if (sinuosity(build(mid).pts) < opts.sinuosity) lo = mid; else hi = mid;
  }
  let deflection = (lo + hi) / 2;
  let out = build(deflection);
  for (let it = 0; it < 40 && approaches(out.pts, out.widths); it++) {
    deflection *= SHRINK;
    out = build(deflection);
  }
  return out.pts;
}
