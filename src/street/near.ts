// Whether a point is near a line or a shape. Most are far off, which the box round them tells at once; each box is kept.
import { bbox, pointInPolygon, projectToPolyline } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';

const boxes = new WeakMap<Vec2[], BBox>();
/** The box round some points, worked out once: they must not change afterwards. */
export function boxOf(pts: Vec2[]): BBox {
  let b = boxes.get(pts);
  if (!b) { b = bbox(pts); boxes.set(pts, b); }
  return b;
}
/** A hair more than is asked for, so that rounding never decides. */
const HAIR = 1e-6;
/** Whether p is within r of the box round some points. */
export function inBox(pts: Vec2[], p: Vec2, r = 0): boolean {
  const b = boxOf(pts), m = r + HAIR;
  return p.x > b.minX - m && p.x < b.maxX + m && p.y > b.minY - m && p.y < b.maxY + m;
}
/** Lines and outlines with more points than this are looked at in pieces of so many (a river can have hundreds). */
const LONG = 40, PIECE = 12;
interface Piece { pts: Vec2[]; box: BBox }
const lines = new WeakMap<Vec2[], Piece[]>(), rings = new WeakMap<Vec2[], Piece[]>();
function piecesOf(pts: Vec2[], ring: boolean): Piece[] {
  const kept = ring ? rings : lines;
  let out = kept.get(pts);
  if (out) return out;
  out = [];
  const all = ring ? [...pts, pts[0]] : pts, by = pts.length > LONG ? PIECE : all.length;
  for (let i = 0; i + 1 < all.length; i += by) { const some = all.slice(i, i + by + 1); out.push({ pts: some, box: bbox(some) }); }
  kept.set(pts, out);
  return out;
}
const closer = (pieces: Piece[], p: Vec2, r: number): boolean => {
  const m = r + HAIR;
  for (const { pts, box: b } of pieces) if (p.x > b.minX - m && p.x < b.maxX + m && p.y > b.minY - m && p.y < b.maxY + m && projectToPolyline(pts, p).dist < r) return true;
  return false;
};
/** pointInPolygon, passing over the pieces wholly above or below p. */
function inside(polygon: Vec2[], p: Vec2): boolean {
  if (polygon.length <= LONG) return pointInPolygon(p, polygon);
  let odd = false;
  for (const { pts, box } of piecesOf(polygon, true)) {
    if (p.y < box.minY || p.y > box.maxY) continue;
    for (let i = 1; i < pts.length; i++) {
      const b = pts[i - 1], a = pts[i];
      if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) odd = !odd;
    }
  }
  return odd;
}
/** Whether p is less than r from a line. */
export const nearLine = (pts: Vec2[], p: Vec2, r: number): boolean => inBox(pts, p, r) && closer(piecesOf(pts, false), p, r);
/** Whether p is in a polygon. */
export const inShape = (polygon: Vec2[], p: Vec2): boolean => inBox(polygon, p) && inside(polygon, p);
/** Whether p is in a polygon, or less than r from its edge. */
export const nearShape = (polygon: Vec2[], p: Vec2, r: number): boolean =>
  inBox(polygon, p, r) && (closer(piecesOf(polygon, true), p, r) || inside(polygon, p));

/** The shapes that come into a box: those with an edge near it, or that lie all around it. */
export function shapesBy<T extends { polygon: Vec2[] }>(list: readonly T[], box: BBox): T[] {
  return list.filter(({ polygon }) => {
    const o = boxOf(polygon);
    if (o.minX > box.maxX || o.maxX < box.minX || o.minY > box.maxY || o.maxY < box.minY) return false;
    return piecesOf(polygon, true).some(({ box: b }) => b.minX <= box.maxX && b.maxX >= box.minX && b.minY <= box.maxY && b.maxY >= box.minY) || inside(polygon, { x: box.minX, y: box.minY });
  });
}
