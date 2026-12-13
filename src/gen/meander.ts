import { makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dexp, dlog, dsin } from '../core/dmath';
import { dist, perp, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';

/** Spacing of the generated points, metres. */
const POINT_STEP = 25;
const PI = 3.141592653589793;
const TWO_PI = 2 * PI;
/** Wavelength of a bend is this many local river widths. */
export const MEANDER_WAVELENGTH_PER_WIDTH = 11;
/** Slow variation of wavelength and amplitude along the river. */
const REACH_LENGTH = 2000;
const WAVELENGTH_JITTER = 0.2;
const AMPLITUDE_JITTER = 0.12;
/**
 * Per-bend variation (each half-wave between axis crossings is one bend): a wavelength multiplier
 * drawn log-uniform in BEND_WAVELENGTH and an amplitude multiplier uniform in BEND_AMPLITUDE, or in
 * STRAIGHT_AMPLITUDE for a STRAIGHT_SHARE of bends (straighter reaches). A bend's values blend in
 * from the previous bend's over the first BEND_BLEND of it, so the curvature stays smooth.
 */
const BEND_WAVELENGTH: [number, number] = [0.55, 1.6];
const BEND_AMPLITUDE: [number, number] = [0.55, 1.25];
const STRAIGHT_SHARE = 0.15;
const STRAIGHT_AMPLITUDE: [number, number] = [0.2, 0.35];
const BEND_BLEND = 0.3;
/** Near `tightNear` (within tightR) the per-bend variation fades to this share: the town reach stays regular. */
const TOWN_VARIATION = 0.25;
/** A bend's amplitude multiplier is held to at most this times its wavelength multiplier (no tight, deep bends). */
const BEND_CURVATURE_MAX = 1.3;
/**
 * Tightest bend radius, in local widths: the local deflection is softly capped at the value whose
 * sine-generated curvature (deflection x 2 pi / wavelength) gives this radius.
 */
const MIN_RADIUS_WIDTHS = 1.15;
/**
 * Unequal neighbouring bends shift the centre of the swing off the axis, and those shifts would add
 * up along the river. Each bend gets a small heading bias that steers the swing's centre (the mean
 * of the last two apex offsets) RECENTRE of the way back to the axis over the bend, at most
 * RECENTRE_MAX_BIAS radians, so the river keeps returning to its valley axis.
 */
const RECENTRE = 0.5;
const RECENTRE_MAX_BIAS = 0.2;
/**
 * Kinoshita skew and flattening: heading = t * (sin p + t^2 (Js cos 3p - Jf sin 3p)) for local
 * deflection t. Js is +-SKEW per reach (seeded sign, interpolated between reaches), Jf is FLATTEN.
 */
const SKEW = 0.04;
const FLATTEN = 1 / 192;
/** Bends within tightR of tightNear have their wavelength cut by up to this fraction. */
const TIGHTEN = 0.25;
/** Amplitude is faded in over this many metres (or a fifth of the axis) at both ends. */
const TAPER_LENGTH = 1200;
/** The deflection amplitude of the sine-generated curve, in radians, is searched in this range. */
const MAX_DEFLECTION = 2.5;
/** Before version 2 (and with variation 0): deflection search ceiling and whole-curve shrink factor. */
const LEGACY_MAX_DEFLECTION = 1.75;
const LEGACY_SHRINK = 0.93;
/** Each failed self-approach test scales the offending bends' amplitude by this factor. */
const SHRINK = 0.9;
const MAX_SHRINK_PASSES = 150;
/** Arc distance beyond which two parts of the curve count as non-adjacent, in widths. */
const ADJACENT_WIDTHS = 4;
/** Bend amplitude kept on the steepest floor (flatness 0); flat floors (flatness 1) keep all of it. */
const FLAT_MIN_SCALE = 0.35;

/** Arc length divided by end-to-end distance. */
export function sinuosity(pts: Vec2[]): number {
  const d = dist(pts[0], pts[pts.length - 1]);
  return d === 0 ? 1 : polylineLength(pts) / d;
}

/** Piecewise-linear random profile with one knot per REACH_LENGTH (knot values from `draw`). */
function profile(rng: Rng, length: number, jitter: number, draw: () => number = () => 1 + rng.range(-jitter, jitter)): (s: number) => number {
  const n = Math.max(2, Math.ceil(length / REACH_LENGTH) + 1);
  const knots: number[] = [];
  for (let i = 0; i < n; i++) knots.push(draw());
  return (s) => {
    const f = Math.min(n - 1 - 1e-9, Math.max(0, s / REACH_LENGTH));
    const i = Math.floor(f);
    return knots[i] + (knots[i + 1] - knots[i]) * (f - i);
  };
}

/**
 * A sine-generated meandering curve about the axis (Langbein-Leopold with Kinoshita skew and
 * flattening): the heading deviates from the axis heading by t * (sin p + t^2 (Js cos 3p - Jf sin 3p)),
 * t the local deflection, the phase p advancing 2 pi per local wavelength. Wavelength is
 * MEANDER_WAVELENGTH_PER_WIDTH x the local width, shortened near `tightNear`; every bend draws its
 * own wavelength and amplitude multipliers. The deflection is solved by bisection so that arc
 * length / axis length reaches opts.sinuosity; then any bend that brings two non-adjacent parts of
 * the curve within 2 x width of each other, or reaches past opts.maxOffset from the axis, has its
 * own amplitude reduced.
 * Points are about 25 m apart, start and end exactly on the axis ends.
 */
export function meanderLine(
  axis: Vec2[], width: (s: number) => number, rng: Rng,
  opts: { sinuosity: number; tightNear?: Vec2; tightR?: number; variation?: number; maxOffset?: number; flatness?: (s: number) => number },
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
  const v = Math.min(1, Math.max(0, opts.variation ?? 1));
  // Seeded from the phase draw so the caller's rng sees exactly the draws it always did.
  const bendRng = makeRng((Math.floor(phase0 * 1e9) ^ 0x5bd1e995) >>> 0);
  const skew = profile(bendRng, axisLen, 0, () => (bendRng.next() < 0.5 ? -SKEW : SKEW) * v);

  // Per-bend multipliers, drawn lazily in bend order from bendRng (so bend h always gets the same values).
  const bendWl: number[] = [], bendAmp: number[] = [], shrink: number[] = [];
  const lwLo = dlog(BEND_WAVELENGTH[0]), lwHi = dlog(BEND_WAVELENGTH[1]);
  const bend = (h: number): void => {
    while (bendWl.length <= h) {
      const mw = dexp(lwLo + bendRng.next() * (lwHi - lwLo));
      const straight = bendRng.next() < STRAIGHT_SHARE;
      const a = Math.min(straight ? bendRng.range(STRAIGHT_AMPLITUDE[0], STRAIGHT_AMPLITUDE[1]) : bendRng.range(BEND_AMPLITUDE[0], BEND_AMPLITUDE[1]), BEND_CURVATURE_MAX * mw);
      bendWl.push(1 + (mw - 1) * v);
      bendAmp.push(1 + (a - 1) * v);
      shrink.push(1);
    }
  };
  const h0 = Math.floor(phase0 / PI);

  const wavelengthAt = (s: number): number => {
    let w = MEANDER_WAVELENGTH_PER_WIDTH * width(s) * wl(s);
    if (opts.tightNear && opts.tightR) {
      const d = dist(pointAtChainage(s).pt, opts.tightNear);
      w *= 1 - TIGHTEN * Math.max(0, 1 - d / opts.tightR);
    }
    return w;
  };
  /** Share of the per-bend variation kept at chainage s: TOWN_VARIATION at tightNear, all of it from tightR out. */
  const townFactor = (s: number): number => {
    if (!opts.tightNear || !opts.tightR || v === 0) return 1;
    const u = Math.min(1, dist(pointAtChainage(s).pt, opts.tightNear) / opts.tightR);
    return TOWN_VARIATION + (1 - TOWN_VARIATION) * u * u * (3 - 2 * u);
  };
  /** Bend amplitude share from the floor's flatness at s: FLAT_MIN_SCALE where steepest, 1 where flat (or no flatness given). */
  const flatScale = (s: number): number => {
    if (!opts.flatness) return 1;
    const f = Math.min(1, Math.max(0, opts.flatness(s)));
    return FLAT_MIN_SCALE + (1 - FLAT_MIN_SCALE) * f;
  };
  const taperAt = (s: number): number => {
    const e = Math.min(s, axisLen - s);
    const u = Math.min(1, Math.max(0, e / taper));
    return u * u * (3 - 2 * u);
  };

  const build = (deflection: number): { pts: Vec2[]; widths: number[]; bendOf: number[]; offs: number[] } => {
    const raw: { along: number; across: number; h: number }[] = [{ along: 0, across: 0, h: 0 }];
    let along = 0, across = 0, ph = phase0;
    const bias: number[] = [], apex: number[] = [];
    for (let i = 0; i < 100000 && along < axisLen; i++) {
      const fp = ph / PI, h = Math.floor(fp) - h0;
      bend(h);
      while (bias.length <= h) {
        // centre of the last swing (mean of the last two apex offsets), steered back over half a wavelength
        const centre = bias.length ? (apex[apex.length - 1] + across) / 2 : across;
        apex.push(across);
        const beta = (-RECENTRE * centre) / (0.5 * wavelengthAt(along) * bendWl[h]);
        bias.push(Math.min(RECENTRE_MAX_BIAS, Math.max(-RECENTRE_MAX_BIAS, beta)) * v);
      }
      const u = Math.min(1, (fp - Math.floor(fp)) / BEND_BLEND), b = u * u * (3 - 2 * u);
      const p = h > 0 ? h - 1 : h;
      const loc = townFactor(along);
      const mw = 1 + (bendWl[p] + (bendWl[h] - bendWl[p]) * b - 1) * loc;
      const ap = (1 + (bendAmp[p] - 1) * loc) * shrink[p], ah = (1 + (bendAmp[h] - 1) * loc) * shrink[h];
      const ma = ap + (ah - ap) * b;
      const bi = bias[p] + (bias[h] - bias[p]) * b;
      const lam = wavelengthAt(along) * mw;
      const t1 = deflection * amp(along) * taperAt(along) * ma * flatScale(along);
      const q = (v * t1) / (lam / (TWO_PI * MIN_RADIUS_WIDTHS * width(along))), q2 = q * q;
      const t = t1 / Math.sqrt(Math.sqrt(1 + q2 * q2));
      const theta = bi * taperAt(along) + t * (dsin(ph) + t * t * (skew(along) * dcos(3 * ph) - FLATTEN * v * dsin(3 * ph)));
      ph += (TWO_PI * POINT_STEP) / lam;
      along += POINT_STEP * dcos(theta);
      across += POINT_STEP * dsin(theta);
      if (along >= axisLen) break;
      raw.push({ along, across, h });
    }
    // the curve has a small net lateral drift: shear it back onto the axis end
    const drift = across / axisLen;
    const pts: Vec2[] = [];
    const widths: number[] = [];
    const bendOf: number[] = [];
    const offs: number[] = [];
    for (const r of raw) {
      const { pt, dir } = pointAtChainage(r.along);
      const n = perp(dir);
      const c = r.across - drift * r.along;
      pts.push({ x: pt.x + n.x * c, y: pt.y + n.y * c });
      widths.push(width(r.along));
      bendOf.push(r.h);
      offs.push(c);
    }
    const last = axis[axis.length - 1];
    pts[0] = { x: axis[0].x, y: axis[0].y };
    pts.push({ x: last.x, y: last.y });
    widths.push(width(axisLen));
    bendOf.push(raw[raw.length - 1].h);
    offs.push(0);
    return { pts, widths, bendOf, offs };
  };

  /** The first pair of non-adjacent points closer than 2 x width, or null. */
  const approaches = (pts: Vec2[], widths: number[]): [number, number] | null => {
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
        if (dx * dx + dy * dy < lim * lim) return [i, j];
      }
    }
    return null;
  };

  // Bisection on the deflection for the target sinuosity, then the bends holding an offending
  // pair are shrunk; the bisection is repeated with those bends held, so the sinuosity recovers.
  // With variation 0 (small maps) the whole curve's deflection is shrunk instead, as before version 2.
  const bisect = (hi: number): number => {
    let lo = 0;
    for (let it = 0; it < 28; it++) {
      const mid = (lo + hi) / 2;
      if (sinuosity(build(mid).pts) < opts.sinuosity) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  };
  if (v === 0) {
    let deflection = bisect(LEGACY_MAX_DEFLECTION);
    let out = build(deflection);
    const tooFar = (o: { offs: number[] }): boolean => opts.maxOffset !== undefined && o.offs.some((c) => c > opts.maxOffset! || c < -opts.maxOffset!);
    for (let it = 0; it < 40 && (approaches(out.pts, out.widths) || tooFar(out)); it++) {
      deflection *= LEGACY_SHRINK;
      out = build(deflection);
    }
    return out.pts;
  }
  let out = build(0);
  for (let round = 0; round < 3; round++) {
    const deflection = bisect(MAX_DEFLECTION);
    out = build(deflection);
    let clean = true;
    for (let it = 0; it < MAX_SHRINK_PASSES; it++) {
      // a bend reaching past maxOffset from the axis is shrunk like an approaching pair
      const far = opts.maxOffset === undefined ? -1 : out.offs.findIndex((c) => c > opts.maxOffset! || c < -opts.maxOffset!);
      const hit = far >= 0 ? [far, far] as [number, number] : approaches(out.pts, out.widths);
      if (!hit) break;
      clean = false;
      const a = out.bendOf[hit[0]], b = out.bendOf[hit[1]];
      shrink[a] *= SHRINK;
      if (a + 1 <= b && far < 0) shrink[a + 1] *= SHRINK;
      if (b > a + 1) shrink[b] *= SHRINK;
      out = build(deflection);
    }
    if (clean) break;
  }
  return out.pts;
}
