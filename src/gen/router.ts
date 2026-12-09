import { datan2, dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';

/** Default lattice step, metres. */
const DEFAULT_STEP = 100;
/** Default number of heading states. */
const DEFAULT_HEADINGS = 32;
/** Default safety cap on expanded search states. */
const DEFAULT_MAX_EXPAND = 400_000;
/** Spacing of the returned path, metres. */
const OUTPUT_SPACING = 25;
/** Default sampling interval of `minRadius`, metres. */
const RADIUS_SAMPLE = 50;
/** Arc points are generated at about this spacing before resampling, metres. */
const ARC_SPACING = 5;
/** Search states are de-duplicated on a grid of this fraction of the step. */
const CELL_FRACTION = 0.5;
/** Cost added per heading bin turned, as a fraction of the move length (keeps paths from wobbling). */
const TURN_COST_PER_BIN = 0.02;
const TWO_PI = 2 * 3.141592653589793;
const PI = 3.141592653589793;
const EPS = 1e-9;

export interface RouteOpts {
  minRadius: number; // metres
  step?: number; // lattice step (m), default 100
  headings?: number; // heading states, default 32
  startHeading?: number; // radians; undefined = free
  endHeading?: number; // radians; undefined = free
  cost(a: Vec2, b: Vec2): number; // >= distance; Infinity = forbidden
  maxExpand?: number; // safety cap; default 400_000
}

const len = (a: Vec2, b: Vec2): number => Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));

/** Signed smallest difference a - b, in (-PI, PI]. */
function angleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > PI) d -= TWO_PI;
  else if (d <= -PI) d += TWO_PI;
  return d;
}

/** Resample at spacing d, keeping both ends. */
export function resample(pts: Vec2[], d: number): Vec2[] {
  if (pts.length < 2 || !(d > 0)) return pts.map((p) => ({ x: p.x, y: p.y }));
  const out: Vec2[] = [{ x: pts[0].x, y: pts[0].y }];
  let seg = 0;
  let segStart = 0; // arc length at pts[seg]
  let segLen = len(pts[0], pts[1]);
  let total = 0;
  for (let i = 1; i < pts.length; i++) total += len(pts[i - 1], pts[i]);
  for (let k = 1; k * d < total - EPS; k++) {
    const s = k * d;
    while (seg < pts.length - 2 && s > segStart + segLen) {
      segStart += segLen;
      seg++;
      segLen = len(pts[seg], pts[seg + 1]);
    }
    const t = segLen > 0 ? (s - segStart) / segLen : 0;
    const a = pts[seg];
    const b = pts[seg + 1];
    out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  }
  const last = pts[pts.length - 1];
  out.push({ x: last.x, y: last.y });
  return out;
}

/** Smallest circumradius over consecutive triples after resampling at `sample` m (default 50). */
export function minRadius(pts: Vec2[], sample = RADIUS_SAMPLE): number {
  const r = resample(pts, sample);
  let best = Infinity;
  for (let i = 2; i < r.length; i++) {
    const a = r[i - 2];
    const b = r[i - 1];
    const c = r[i];
    const cross = Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
    if (cross < EPS) continue;
    const rad = (len(a, b) * len(b, c) * len(a, c)) / (2 * cross);
    if (rad < best) best = rad;
  }
  return best;
}

/** Replace each corner of a polyline with a tangent circular arc of radius R. */
function fillet(v: Vec2[], R: number): Vec2[] {
  const out: Vec2[] = [v[0]];
  for (let i = 1; i < v.length - 1; i++) {
    const a = v[i - 1];
    const b = v[i];
    const c = v[i + 1];
    const l1 = len(a, b);
    const l2 = len(b, c);
    const d1 = { x: (b.x - a.x) / l1, y: (b.y - a.y) / l1 };
    const d2 = { x: (c.x - b.x) / l2, y: (c.y - b.y) / l2 };
    const theta = datan2(d1.x * d2.y - d1.y * d2.x, d1.x * d2.x + d1.y * d2.y);
    const at = Math.abs(theta);
    if (at < 1e-6) {
      out.push(b);
      continue;
    }
    const tanHalf = dsin(at / 2) / dcos(at / 2);
    // each corner may use half of a shared segment; an end segment is not shared
    const avail = Math.min(i === 1 ? l1 : l1 / 2, i === v.length - 2 ? l2 : l2 / 2);
    const r = Math.min(R, avail / tanHalf);
    const t = r * tanHalf;
    const p1 = { x: b.x - d1.x * t, y: b.y - d1.y * t };
    const sgn = theta > 0 ? 1 : -1;
    const cx = p1.x - d1.y * r * sgn;
    const cy = p1.y + d1.x * r * sgn;
    const a0 = datan2(p1.y - cy, p1.x - cx);
    const n = Math.max(2, Math.ceil((at * r) / ARC_SPACING));
    for (let j = 0; j <= n; j++) {
      const ang = a0 + (theta * j) / n;
      out.push({ x: cx + r * dcos(ang), y: cy + r * dsin(ang) });
    }
  }
  out.push(v[v.length - 1]);
  return out;
}

/**
 * A* over (cell, heading) states with continuous positions (hybrid A*). Every move has the same length
 * `L` and turns by at most `kmax` heading bins, chosen so that a circular fillet of radius `minRadius`
 * fits at every vertex (tangent length <= L/2); the fillet pass therefore keeps the radius exactly.
 * Each (cell, heading) state is expanded once, so `cost` is called about once per move tried and never
 * for a move into an already closed state.
 */
export function routeCurved(start: Vec2, goal: Vec2, opts: RouteOpts): Vec2[] | null {
  const R = opts.minRadius;
  const step = opts.step ?? DEFAULT_STEP;
  const H = opts.headings ?? DEFAULT_HEADINGS;
  const maxExpand = opts.maxExpand ?? DEFAULT_MAX_EXPAND;
  const cost = opts.cost;
  const bin = TWO_PI / H;
  const halfTan = dsin(bin / 2) / dcos(bin / 2);
  const L = Math.max(step, 2 * R * halfTan);
  /** Largest turn (radians) allowed at a vertex whose shortest adjacent segment is `l`. */
  const fit = (l: number): number => 2 * datan2(l, 2 * R) + 1e-9;
  const kmax = Math.max(1, Math.floor(fit(L) / bin));
  const cell = step * CELL_FRACTION;

  // heading bins are aligned to startHeading so the first move leaves exactly along it
  const base = opts.startHeading ?? 0;
  const ux: number[] = [];
  const uy: number[] = [];
  for (let h = 0; h < H; h++) {
    ux.push(dcos(base + h * bin));
    uy.push(dsin(base + h * bin));
  }

  const hasStart = opts.startHeading !== undefined;
  const hasEnd = opts.endHeading !== undefined;
  const S: Vec2 = hasStart ? { x: start.x + L * dcos(base), y: start.y + L * dsin(base) } : start;
  const T: Vec2 = hasEnd
    ? { x: goal.x - L * dcos(opts.endHeading as number), y: goal.y - L * dsin(opts.endHeading as number) }
    : goal;
  let extra = 0;
  if (hasStart) {
    const c = cost(start, S);
    if (!(c < Infinity)) return null;
    extra += c;
  }
  if (hasEnd) {
    const c = cost(T, goal);
    if (!(c < Infinity)) return null;
    extra += c;
  }

  // state storage
  const px: number[] = [];
  const py: number[] = [];
  const ph: number[] = [];
  const pg: number[] = [];
  const pparent: number[] = [];
  const pgoal: boolean[] = [];
  const keyOf = (x: number, y: number, h: number): number =>
    (Math.floor(x / cell) * 1048576 + Math.floor(y / cell)) * 1024 + h;
  const best = new Map<number, number>();
  const closed = new Set<number>();

  // binary heap ordered by (f, insertion index)
  const hf: number[] = [];
  const hs: number[] = [];
  const hid: number[] = [];
  let seq = 0;
  const less = (i: number, j: number): boolean => hf[i] < hf[j] || (hf[i] === hf[j] && hs[i] < hs[j]);
  const swap = (i: number, j: number): void => {
    [hf[i], hf[j]] = [hf[j], hf[i]];
    [hs[i], hs[j]] = [hs[j], hs[i]];
    [hid[i], hid[j]] = [hid[j], hid[i]];
  };
  const push = (f: number, id: number): void => {
    hf.push(f);
    hs.push(seq++);
    hid.push(id);
    let i = hf.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!less(i, p)) break;
      swap(i, p);
      i = p;
    }
  };
  const pop = (): number => {
    const top = hid[0];
    const n = hf.length - 1;
    swap(0, n);
    hf.pop();
    hs.pop();
    hid.pop();
    let i = 0;
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < n && less(l, m)) m = l;
      if (r < n && less(r, m)) m = r;
      if (m === i) break;
      swap(i, m);
      i = m;
    }
    return top;
  };

  const addState = (x: number, y: number, h: number, g: number, parent: number, goalNode = false): number => {
    px.push(x);
    py.push(y);
    ph.push(h);
    pg.push(g);
    pparent.push(parent);
    pgoal.push(goalNode);
    return px.length - 1;
  };
  const seed = (h: number): void => {
    const id = addState(S.x, S.y, h, 0, -1);
    best.set(keyOf(S.x, S.y, h), 0);
    push(len(S, T), id);
  };
  if (hasStart) seed(0);
  else for (let h = 0; h < H; h++) seed(h);

  const endAngle = hasEnd ? (opts.endHeading as number) : 0;
  let expanded = 0;
  while (hf.length > 0) {
    const id = pop();
    if (pgoal[id]) {
      const verts: Vec2[] = [];
      for (let s = pparent[id]; s >= 0; s = pparent[s]) verts.push({ x: px[s], y: py[s] });
      verts.reverse();
      if (hasStart) verts.unshift({ x: start.x, y: start.y });
      if (len(verts[verts.length - 1], T) > EPS) verts.push({ x: T.x, y: T.y });
      if (hasEnd) verts.push({ x: goal.x, y: goal.y });
      return resample(fillet(verts, R), OUTPUT_SPACING);
    }
    const x = px[id];
    const y = py[id];
    const h = ph[id];
    const g = pg[id];
    const key = keyOf(x, y, h);
    if (closed.has(key)) continue;
    closed.add(key);
    if (++expanded > maxExpand) return null;
    const free = pparent[id] < 0 && !hasStart; // no incoming direction to respect
    const hAng = base + h * bin;

    // try to finish: one last move onto T that respects the turn limits at both ends
    const dT = len({ x, y }, T);
    if (dT <= L + EPS) {
      let ok = true;
      if (dT < EPS) {
        ok = !hasEnd || Math.abs(angleDiff(hAng, endAngle)) <= fit(L);
      } else {
        const dir = datan2(T.y - y, T.x - x);
        const lim = fit(Math.min(dT, L));
        if (!free && Math.abs(angleDiff(dir, hAng)) > lim) ok = false;
        if (ok && hasEnd && Math.abs(angleDiff(endAngle, dir)) > lim) ok = false;
      }
      if (ok) {
        const c = dT < EPS ? 0 : cost({ x, y }, T);
        if (c < Infinity) push(g + c + extra, addState(T.x, T.y, h, g + c, id, true));
      }
    }

    for (let dh = -kmax; dh <= kmax; dh++) {
      const h2 = (h + dh + H) % H;
      const qx = x + L * ux[h2];
      const qy = y + L * uy[h2];
      const k2 = keyOf(qx, qy, h2);
      if (closed.has(k2)) continue;
      const pen = TURN_COST_PER_BIN * L * Math.abs(dh);
      const known = best.get(k2);
      if (known !== undefined && known <= g + L + pen) continue; // cost >= distance: cannot improve
      const c = cost({ x, y }, { x: qx, y: qy });
      if (!(c < Infinity)) continue;
      const g2 = g + c + pen;
      if (known !== undefined && known <= g2) continue;
      best.set(k2, g2);
      push(g2 + len({ x: qx, y: qy }, T), addState(qx, qy, h2, g2, id));
    }
  }
  return null;
}
