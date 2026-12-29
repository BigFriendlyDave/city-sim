import type { City, GEdge, Street } from '../model/types';
import type { Camera } from './camera';

/** The band is this much wider than the road on each side, and never narrower than this in all (screen px). */
const BESIDE = 2, LEAST = 7;

const edgeMaps = new WeakMap<City, Map<number, GEdge>>();
/** The stretches of road a street is made of. */
export function stretchesOf(city: City, street: Street): GEdge[] {
  let m = edgeMaps.get(city);
  if (!m) edgeMaps.set(city, (m = new Map(city.roads.edges.map((e) => [e.id, e]))));
  return street.edgeIds.flatMap((id) => m.get(id) ?? []);
}

/** A see-through band along the whole of a street, over the tiles. */
export function drawStreet(ctx: CanvasRenderingContext2D, cam: Camera, street: Street, city: City): void {
  const edges = stretchesOf(city, street);
  if (!edges.length) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  ctx.strokeStyle = 'rgba(210,70,30,0.55)';
  ctx.lineWidth = Math.max(LEAST, Math.max(...edges.map((e) => e.width)) / cam.mpp + 2 * BESIDE);
  // one path, so that the band is no darker where stretches meet
  ctx.beginPath();
  for (const e of edges) e.pts.forEach((p, i) => { const q = cam.toScreen(p.x, p.y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
  ctx.stroke();
  ctx.restore();
}
