// The line `off` metres to the side of a polyline (+ is left), mitred at its bends. Carriageways, kerbs and pavements
// are all drawn along these, and their heights are sampled on them, so that their edges meet.
import { dhypot } from '../core/dmath';
import type { Vec2 } from '../core/geom';

/** A point per vertex of the polyline: where the line arrives and where it leaves. They differ only across a bevel. */
export interface Offsets { into: Vec2[]; out: Vec2[] }

/** The outside of a bend is bevelled rather than let reach further than this many offsets from its corner. */
const MITRE_LIMIT = 2;
/** The inside of a bend is followed to its crossing, however sharp, up to this many offsets away. */
const LOST = 10;

/** An offset segment: from q in direction d, `len` long; it starts at vertex `i`. */
interface Seg { i: number; q: Vec2; d: Vec2; len: number }
/** A segment still on the line, with where along it the line takes it up and how it was joined to the one before. */
interface Kept extends Seg { from: number; into: Vec2; out: Vec2; before: number }

export function offsetLine(pts: Vec2[], off: number): Offsets {
  if (off === 0) return { into: pts, out: pts };
  const along = (s: Seg, t: number): Vec2 => ({ x: s.q.x + s.d.x * t, y: s.q.y + s.d.y * t });
  const kept: Kept[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], c = pts[i + 1];
    const len = dhypot(c.x - a.x, c.y - a.y);
    if (len < 1e-6) continue;
    const d = { x: (c.x - a.x) / len, y: (c.y - a.y) / len };
    const seg: Seg = { i, q: { x: a.x - d.y * off, y: a.y + d.x * off }, d, len };
    for (;;) {
      const top = kept[kept.length - 1];
      if (!top) { kept.push({ ...seg, from: -Infinity, into: seg.q, out: seg.q, before: 0 }); break; }
      const cross = top.d.x * d.y - top.d.y * d.x, dot = top.d.x * d.x + top.d.y * d.y;
      const bevel = (): void => { kept.push({ ...seg, from: 0, into: along(top, top.len), out: seg.q, before: top.len }); };
      if (Math.abs(cross) < 1e-9) {
        // nothing is left of the one before: a straight continuation takes its place
        if (dot > 0 && top.from > top.len && kept.length > 1) { kept.pop(); continue; }
        if (dot > 0) kept.push({ ...seg, from: 0, into: seg.q, out: seg.q, before: top.len });
        else bevel();
        break;
      }
      // where the two offset lines cross, as a distance along each
      const wx = seg.q.x - top.q.x, wy = seg.q.y - top.q.y;
      const before = (wx * d.y - wy * d.x) / cross, from = (wx * top.d.y - wy * top.d.x) / cross;
      const x = along(top, before);
      const far = dhypot(x.x - a.x, x.y - a.y) > MITRE_LIMIT * Math.abs(off);
      const inside = off * cross > 0;
      // on the inside of a bend a segment shorter than the overlap has nothing left: join the one before it instead
      if (before < top.from - 1e-9 && kept.length > 1) { kept.pop(); continue; }
      // (and a road doubling right back on itself has no useful crossing at all)
      const lost = before < 0 && from > len && dhypot(x.x - a.x, x.y - a.y) > LOST * Math.abs(off);
      if (inside ? lost : far) bevel();
      else kept.push({ ...seg, from, into: x, out: x, before });
      break;
    }
  }
  const into = pts.slice(), out = pts.slice();
  if (!kept.length) return { into, out };
  const set = (v: number, a: Vec2, b: Vec2): void => { into[v] = a; out[v] = b; };
  const first = kept[0], last = kept[kept.length - 1];
  // the first segment may have nothing left either: the line then starts where the next one takes over
  const start = kept.length > 1 && kept[1].before < 0 ? kept[1].into : first.q;
  for (let v = 0; v <= first.i; v++) set(v, start, start);
  for (let k = 1; k < kept.length; k++) {
    const join = kept[k];
    // the vertices of the segments dropped between the two all come to the join
    for (let v = kept[k - 1].i + 1; v <= join.i; v++) set(v, v === kept[k - 1].i + 1 ? join.into : join.out, join.out);
  }
  const end = last.from > last.len ? last.out : along(last, last.len);
  for (let v = last.i + 1; v < pts.length; v++) set(v, end, end);
  return { into, out };
}

/** Offsets moved so much further to the left per point: `by` times `k`. */
export function furtherOut(pts: Vec2[], o: Offsets, by: number[], k: number): Offsets {
  const move = (p: Vec2, i: number): Vec2 => {
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)], l = dhypot(b.x - a.x, b.y - a.y) || 1, d = by[i] * k;
    return d ? { x: p.x - ((b.y - a.y) / l) * d, y: p.y + ((b.x - a.x) / l) * d } : p;
  };
  const into = o.into.map(move);
  return { into, out: o.out.map((p, i) => (p === o.into[i] ? into[i] : move(p, i))) };
}

/**
 * Where a road runs on as another at an angle: the two share one mitre there. `from` is this road's own next point out
 * from the node and `next` the other road's, both as the city has them.
 */
export interface Corner {
  from: Vec2;
  next: Vec2;
  /** Of the two roads, this is the one the mitre is worked out along, so that both get the same numbers. */
  lead: boolean;
  /** The inside is mitred too; where a road is too short for that, the two overlap there as two square ends. */
  inner: boolean;
}
/** A road's corners at its first and its last point. */
export type Ends = [Corner | null, Corner | null];

/**
 * A corner `off` to the left of a road arriving at `node`: `own` is where the road's side arrives and `seam` where it
 * meets the other road's. A mitre has the two in one place. Past the mitre limit the outside is cut off instead, by a
 * straight piece that touches the circle `off` round the node, so that no kerb comes inside the carriageway there;
 * the two roads have half of it each.
 */
function meet(c: Corner, node: Vec2, off: number): { own: Vec2; seam: Vec2 } {
  const o = c.lead ? offsetLine([c.from, node, c.next], off) : offsetLine([c.next, node, c.from], -off);
  const into = o.into[1], out = o.out[1];
  if (into === out) return { own: into, seam: into };
  const mine = c.lead ? into : out;
  const mid = { x: (into.x + out.x) / 2, y: (into.y + out.y) / 2 };
  const far = dhypot(mid.x - node.x, mid.y - node.y);
  // the middle of the straight piece: out from the node towards the middle of the two sides' ends
  if (insideOf(c, node, off) || far < 1e-6) return { own: mine, seam: mid };
  const bx = (mid.x - node.x) / far, by = (mid.y - node.y) / far;
  const seam = { x: node.x + bx * Math.abs(off), y: node.y + by * Math.abs(off) };
  // and this road's side goes on past the node as far as that piece
  const length = dhypot(node.x - c.from.x, node.y - c.from.y);
  const dx = (node.x - c.from.x) / length, dy = (node.y - c.from.y) / length;
  const run = (Math.abs(off) - ((mine.x - node.x) * bx + (mine.y - node.y) * by)) / (dx * bx + dy * by);
  return { own: { x: mine.x + dx * run, y: mine.y + dy * run }, seam };
}

/** Whether `off` to the left of a road arriving at `node` is the inside of the corner. */
export const insideOf = (c: Corner, node: Vec2, off: number): boolean =>
  off * ((node.x - c.from.x) * (c.next.y - node.y) - (node.y - c.from.y) * (c.next.x - node.x)) > 0;

/**
 * `offsetLine` of a road with its corners: at such an end the line turns towards the other road's and stops where the
 * other's starts, at the same point from both. Across a bevel the end point has `into` and `out` apart.
 */
export function offsetRoad(pts: Vec2[], off: number, ends?: Ends): Offsets {
  const n = pts.length;
  // the road leaving its first point is the road arriving there, the other way about
  const at = ends && off !== 0 ? ([[ends[0], 0, -off], [ends[1], n - 1, off]] as const)
    .filter(([c, i, side]) => c !== null && (c.inner || !insideOf(c, pts[i], side))) : [];
  if (!at.length) return offsetLine(pts, off);
  // the line goes on into the other road, so that points near the end drop out as they would at a bend
  const head = at.find(([, i]) => i === 0)?.[0], tail = at.find(([, i]) => i !== 0)?.[0];
  const whole = offsetLine([...(head ? [head.next] : []), ...pts, ...(tail ? [tail.next] : [])], off);
  const skip = head ? 1 : 0;
  const into = whole.into.slice(skip, skip + n), out = whole.out.slice(skip, skip + n);
  for (const [c, i, side] of at) {
    const { own, seam } = meet(c!, pts[i], side);
    // the points that came to the corner with the end are the end's own
    const step = i === 0 ? 1 : -1;
    for (let v = i + step; v > 0 && v < n - 1 && Math.abs(into[v].x - own.x) + Math.abs(into[v].y - own.y) < 1e-6; v += step) into[v] = out[v] = own;
    into[i] = i === 0 ? seam : own;
    out[i] = i === 0 ? own : seam;
  }
  return { into, out };
}

/**
 * The outside of a corner `reach` metres out, the piece neither road has beside it: the node, one road's side, the
 * mitre (or the two ends of the straight piece and its middle), the other road's side.
 */
export function cornerPiece(c: Corner, node: Vec2, reach: number): Vec2[] {
  const off = insideOf(c, node, reach) ? -reach : reach;
  const beside = (p: Vec2, sign: number): Vec2 => {
    const dx = p.x - node.x, dy = p.y - node.y, k = (sign * off) / (dhypot(dx, dy) || 1);
    return { x: node.x - dy * k, y: node.y + dx * k };
  };
  const mine = meet(c, node, off);
  // the other road's corner, as it arrives
  const theirs = meet({ ...c, from: c.next, next: c.from, lead: !c.lead }, node, -off);
  const out = [node, beside(c.from, -1), mine.own];
  // square to the road arriving from `from`, and to the road leaving to `next`
  if (mine.own !== mine.seam) out.push(mine.seam, theirs.own);
  out.push(beside(c.next, 1));
  return out;
}
