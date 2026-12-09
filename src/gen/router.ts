import { datan2, dcos, dsin } from '../core/dmath';
import type { Vec2 } from '../core/geom';

/** Default lattice step, metres. */
const DEFAULT_STEP = 100;
/** Default number of heading states. */
const DEFAULT_HEADINGS = 32;
/** Default cap on expanded search states: this many per move-length of straight-line distance... */
const EXPAND_PER_MOVE = 400;
/** ...but never fewer than this. */
const MIN_MAX_EXPAND = 50_000;
/** A final connector may be at most this factor longer than the straight line (plus two moves). */
const CONNECTOR_DETOUR = 1.5;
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
  /**
   * Cost of travelling a -> b, >= distance; Infinity = forbidden. It is always called on segments
   * no longer than one move (about `step` metres, see the module notes; longer connector legs are split),
   * with the segment's endpoints, not with the smoothed path: the arc fillets deviate from those chords
   * by up to ~2-7 m, so callers should buffer forbidden zones.
   */
  cost(a: Vec2, b: Vec2): number;
  /**
   * Optional lower bound on the cost still to pay from p to the goal. The search uses max(straight-line
   * distance, heuristic(p)), so a heuristic below the true remaining cost keeps results optimal and a poor one
   * costs nothing; omitted, the search is plain straight-line A*. Use it where the cost field makes the
   * straight line a poor guide (a winding corridor).
   */
  heuristic?(p: Vec2): number;
  /** Safety cap on expanded states; default max(50000, 400 * distance / moveLength) (a 15 km goal: 60000). */
  maxExpand?: number;
}

/*
 * Limits. Every search move has length L = max(step, 2R tan(bin/2)) (about 100 m for R <= 400, 197 m for
 * R = 1000). A goal closer than about 2L with fixed start/end headings may be unreachable (null).
 * Worst case (unreachable goal) costs about 3 cost() calls per expanded state, up to maxExpand states:
 * ~100k calls (~0.15 s with a trivial cost) for a 15 km goal at the default cap.
 * A fixed endHeading roughly opposite the bearing to the goal can exceed the default cap (null); pass a larger
 * `maxExpand` for such a route.
 */
const len = (a: Vec2, b: Vec2): number => Math.sqrt((b.x - a.x) * (b.x - a.x) + (b.y - a.y) * (b.y - a.y));

/** Signed smallest difference a - b, in (-PI, PI]. */
function angleDiff(a: number, b: number): number {
  let d = (a - b) % TWO_PI;
  if (d > PI) d -= TWO_PI;
  else if (d <= -PI) d += TWO_PI;
  return d;
}

/** Smallest capacity (a power of two) of the state table. */
const TABLE_MIN_CAPACITY = 1 << 12;

/**
 * Open-addressed hash table from integer-valued state keys (exact in a double) to the best g found and
 * a closed flag; replaces a Map plus a Set in the search's inner loop. Lookups only, never iterated,
 * so its layout cannot affect the route.
 */
class StateTable {
  keys: Float64Array;
  vals: Float64Array;
  closed: Uint8Array;
  used: Uint8Array;
  private mask: number;
  private count = 0;
  constructor(capacity = TABLE_MIN_CAPACITY) {
    this.keys = new Float64Array(capacity);
    this.vals = new Float64Array(capacity);
    this.closed = new Uint8Array(capacity);
    this.used = new Uint8Array(capacity);
    this.mask = capacity - 1;
  }
  private slotOf(key: number): number {
    const lo = key % 4294967296 | 0;
    const hi = Math.floor(key / 4294967296) | 0;
    let x = Math.imul(lo ^ Math.imul(hi, 0x85ebca6b), 0x9e3779b1);
    x ^= x >>> 15;
    return x & this.mask;
  }
  /** Slot holding `key`, or -1. */
  find(key: number): number {
    for (let i = this.slotOf(key); ; i = (i + 1) & this.mask) {
      if (this.used[i] === 0) return -1;
      if (this.keys[i] === key) return i;
    }
  }
  /** Slot for `key`, inserted (open, best = Infinity) if absent. */
  private slot(key: number): number {
    if ((this.count + 1) * 2 > this.mask + 1) this.grow();
    let i = this.slotOf(key);
    for (; this.used[i] === 1; i = (i + 1) & this.mask) if (this.keys[i] === key) return i;
    this.used[i] = 1;
    this.keys[i] = key;
    this.vals[i] = Infinity;
    this.count++;
    return i;
  }
  setBest(key: number, g: number): void { this.vals[this.slot(key)] = g; }
  isClosed(key: number): boolean { const i = this.find(key); return i >= 0 && this.closed[i] === 1; }
  close(key: number): void { this.closed[this.slot(key)] = 1; }
  private grow(): void {
    const { keys, vals, closed, used } = this;
    const cap = (this.mask + 1) * 2;
    this.keys = new Float64Array(cap);
    this.vals = new Float64Array(cap);
    this.closed = new Uint8Array(cap);
    this.used = new Uint8Array(cap);
    this.mask = cap - 1;
    for (let j = 0; j < used.length; j++) {
      if (used[j] === 0) continue;
      let i = this.slotOf(keys[j]);
      while (this.used[i] === 1) i = (i + 1) & this.mask;
      this.used[i] = 1; this.keys[i] = keys[j]; this.vals[i] = vals[j]; this.closed[i] = closed[j];
    }
  }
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

/** Remove vertices (and repeats) where the path does not turn, so fillets see whole straight runs. */
function dropCollinear(v: Vec2[]): Vec2[] {
  const out: Vec2[] = [v[0]];
  for (let i = 1; i < v.length; i++) {
    if (len(out[out.length - 1], v[i]) < EPS) continue;
    while (out.length >= 2 && i < v.length) {
      const a = out[out.length - 2];
      const b = out[out.length - 1];
      const cr = (b.x - a.x) * (v[i].y - b.y) - (b.y - a.y) * (v[i].x - b.x);
      const dt = (b.x - a.x) * (v[i].x - b.x) + (b.y - a.y) * (v[i].y - b.y);
      if (Math.abs(cr) < 1e-9 * len(a, b) * len(b, v[i]) && dt > 0) out.pop();
      else break;
    }
    out.push(v[i]);
  }
  return out;
}

/** Replace each corner of a polyline with a tangent circular arc of radius R. */
function fillet(raw: Vec2[], R: number): Vec2[] {
  const v = dropCollinear(raw);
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
  const rawCost = opts.cost;
  const hOpt = opts.heuristic;
  /** Estimated remaining cost from p to the goal. */
  const estimate = (p: Vec2): number => {
    const e = len(p, goal);
    if (!hOpt) return e;
    const v = hOpt(p);
    return v > e ? v : e;
  };
  /** cost() of a segment, evaluated in pieces of at most L so sparse-sampling costs stay valid on long legs. */
  const cost = (a: Vec2, b: Vec2): number => {
    const n = Math.max(1, Math.ceil(len(a, b) / L - 1e-9));
    if (n === 1) return rawCost(a, b);
    let total = 0;
    let prev = a;
    for (let i = 1; i <= n; i++) {
      const q = i === n ? b : { x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n };
      const c = rawCost(prev, q);
      if (!(c < Infinity)) return Infinity;
      total += c;
      prev = q;
    }
    return total;
  };
  const bin = TWO_PI / H;
  const halfTan = dsin(bin / 2) / dcos(bin / 2);
  const L = Math.max(step, 2 * R * halfTan);
  /** Largest turn (radians) allowed at a vertex whose shortest adjacent segment is `l`. */
  const fit = (l: number): number => 2 * datan2(l, 2 * R) + 1e-9;
  const kmax = Math.max(1, Math.floor(fit(L) / bin));
  const cell = step * CELL_FRACTION;
  const maxExpand = opts.maxExpand ?? Math.max(MIN_MAX_EXPAND, Math.floor((EXPAND_PER_MOVE * len(start, goal)) / L));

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
  const T: Vec2 = goal;
  let extra = 0;
  if (hasStart) {
    const c = cost(start, S);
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
  // best g per state key, and whether the state is closed (every closed key has a best entry)
  const table = new StateTable();

  // binary heap ordered by (f, insertion index)
  const hf: number[] = [];
  const hs: number[] = [];
  const hid: number[] = [];
  let seq = 0;
  const less = (i: number, j: number): boolean => hf[i] < hf[j] || (hf[i] === hf[j] && hs[i] < hs[j]);
  const swap = (i: number, j: number): void => {
    const f = hf[i]; hf[i] = hf[j]; hf[j] = f;
    const q = hs[i]; hs[i] = hs[j]; hs[j] = q;
    const d = hid[i]; hid[i] = hid[j]; hid[j] = d;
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
    table.setBest(keyOf(S.x, S.y, h), 0);
    push(estimate(S) + extra, id);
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
      verts.push({ x: px[id], y: py[id] });
      if (len(verts[verts.length - 1], goal) > EPS) verts.push({ x: goal.x, y: goal.y });
      return resample(fillet(verts, R), OUTPUT_SPACING);
    }
    const x = px[id];
    const y = py[id];
    const h = ph[id];
    const g = pg[id];
    const key = keyOf(x, y, h);
    if (table.isClosed(key)) continue;
    table.close(key);
    if (++expanded > maxExpand) return null;
    const free = pparent[id] < 0 && !hasStart; // no incoming direction to respect
    const hAng = base + h * bin;

    if (hasEnd) {
      // constructive finish: carry on along the heading to a point W on the line back from the goal along
      // endHeading, turn there by one fillet, and run straight into the goal along endHeading
      const ex = dcos(endAngle);
      const ey = dsin(endAngle);
      const dx = goal.x - x;
      const dy = goal.y - y;
      const det = ux[h] * ey - uy[h] * ex;
      let wx = NaN;
      let wy = NaN;
      let a = 0;
      let s = 0;
      if (Math.abs(det) > EPS) {
        a = (dx * ey - dy * ex) / det;
        s = (ux[h] * dy - uy[h] * dx) / det;
        wx = goal.x - s * ex;
        wy = goal.y - s * ey;
      } else if (Math.abs(ux[h] * dy - uy[h] * dx) < 1e-6 && ux[h] * dx + uy[h] * dy > 0) {
        a = len({ x, y }, goal);
        wx = goal.x;
        wy = goal.y;
      }
      if (wx === wx && a >= 0 && s >= -EPS && a + s <= CONNECTOR_DETOUR * len({ x, y }, goal) + 2 * L) {
        const turn = Math.abs(angleDiff(endAngle, hAng));
        const t = R * (dsin(turn / 2) / dcos(turn / 2));
        // the corner may use half of the (merged) segment behind it, the whole last leg
        const behind = pparent[id] >= 0 || hasStart ? (L + a) / 2 : a;
        if (turn < PI - 0.1 && (turn < 1e-6 || (t <= behind && t + OUTPUT_SPACING <= s))) {
          const c1 = a < EPS ? 0 : cost({ x, y }, { x: wx, y: wy });
          const c2 = c1 < Infinity && s > EPS ? cost({ x: wx, y: wy }, goal) : 0;
          if (c1 + c2 < Infinity) push(g + c1 + c2, addState(wx, wy, h, g + c1 + c2, id, true));
        }
      }
    } else {
      // free end: one last move onto the goal, turning at most what a fillet allows
      const dT = len({ x, y }, T);
      if (dT <= L + EPS) {
        let ok = true;
        if (dT >= EPS && !free) ok = Math.abs(angleDiff(datan2(T.y - y, T.x - x), hAng)) <= fit(Math.min(dT, L));
        if (ok) {
          const c = dT < EPS ? 0 : cost({ x, y }, T);
          if (c < Infinity) push(g + c, addState(T.x, T.y, h, g + c, id, true));
        }
      }
    }

    for (let dh = -kmax; dh <= kmax; dh++) {
      const h2 = (h + dh + H) % H;
      const qx = x + L * ux[h2];
      const qy = y + L * uy[h2];
      const k2 = keyOf(qx, qy, h2);
      const slot = table.find(k2);
      if (slot >= 0 && table.closed[slot] === 1) continue;
      const pen = TURN_COST_PER_BIN * L * Math.abs(dh);
      const known = slot >= 0 ? table.vals[slot] : undefined;
      if (known !== undefined && known <= g + L + pen) continue; // cost >= distance: cannot improve
      const c = cost({ x, y }, { x: qx, y: qy });
      if (!(c < Infinity)) continue;
      const g2 = g + c + pen;
      if (known !== undefined && known <= g2) continue;
      table.setBest(k2, g2);
      push(g2 + estimate({ x: qx, y: qy }), addState(qx, qy, h2, g2, id));
    }
  }
  return null;
}
