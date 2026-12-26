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
