import { bbox, dist, pointInPolygon } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { heightAt } from '../gen/terrain';
import type { City, WaterBody } from '../model/types';

/** A deck is at least this far above the water it crosses; if the end heights give less it is raised to DECK_RAISE above. */
export const DECK_CLEARANCE = 1.0;
export const DECK_RAISE = 1.5;
/** Non-river water is cut this far below its lowest bank. */
export const CUT_BELOW_BANK = 0.3;
const NEAR_WATER = 150;
const SAMPLE = 5;

interface Info { body: WaterBody; box: BBox; levels: number[] }
const cache = new WeakMap<City, Info[]>();
const decks = new WeakMap<City, WeakMap<Vec2[], number>>();

/**
 * Water level at each centreline vertex, independent of any viewpoint: at or below the lowest bank (the ground half a
 * width either side). Rivers keep their own level where that is lower; canals, docks and tributaries (no level of
 * their own) sit CUT_BELOW_BANK below the lowest bank or centre ground.
 */
function vertexLevels(city: City, w: WaterBody): number[] {
  const line = w.centreline.length > 0 ? w.centreline : w.polygon;
  const g = (p: Vec2): number => heightAt(city.terrain, p.x, p.y);
  return line.map((p, i) => {
    const a = line[Math.max(0, i - 1)], b = line[Math.min(line.length - 1, i + 1)];
    const len = dist(a, b) || 1;
    const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
    const half = (w.width[i] ?? 0) / 2;
    const bank = Math.min(g({ x: p.x + nx * half, y: p.y + ny * half }), g({ x: p.x - nx * half, y: p.y - ny * half }));
    if (w.kind === 'river') return Math.min(w.level?.[i] ?? Infinity, bank);
    return Math.min(bank, g(p)) - CUT_BELOW_BANK;
  });
}

export function waterInfo(city: City): Info[] {
  let c = cache.get(city);
  if (!c) {
    c = city.water.map((body) => ({ body, box: bbox(body.polygon), levels: vertexLevels(city, body) }));
    cache.set(city, c);
  }
  return c;
}

/**
 * Height of a bridge deck, shared by the scene (the road) and the walk (the eye): the higher end, or if that is under
 * DECK_CLEARANCE above the water it crosses, DECK_RAISE above that water.
 */
export function deckHeight(city: City, pts: Vec2[]): number {
  let m = decks.get(city);
  if (!m) { m = new WeakMap(); decks.set(city, m); }
  const hit = m.get(pts);
  if (hit !== undefined) return hit;
  const g = (p: Vec2): number => heightAt(city.terrain, p.x, p.y);
  const ends = Math.max(g(pts[0]), g(pts[pts.length - 1]));
  const samples: Vec2[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const n = Math.max(1, Math.ceil(dist(pts[i], pts[i + 1]) / SAMPLE));
    for (let k = 0; k < n; k++) samples.push({ x: pts[i].x + ((pts[i + 1].x - pts[i].x) * k) / n, y: pts[i].y + ((pts[i + 1].y - pts[i].y) * k) / n });
  }
  samples.push(pts[pts.length - 1]);
  const sb = bbox(samples);
  const mid = samples[samples.length >> 1];
  let reach = 0;
  for (const s of samples) reach = Math.max(reach, dist(s, mid));
  let level = -Infinity;
  for (const { body, box, levels } of waterInfo(city)) {
    if (box.minX > sb.maxX || box.maxX < sb.minX || box.minY > sb.maxY || box.maxY < sb.minY) continue;
    if (!samples.some((s) => pointInPolygon(s, body.polygon))) continue;
    // the highest level of this body near the bridge: any scene that holds the crossing holds a vertex at or below it
    const line = body.centreline.length > 0 ? body.centreline : body.polygon;
    let near = -Infinity, bd = Infinity, bl = -Infinity;
    for (let i = 0; i < line.length; i++) {
      const d = dist(line[i], mid);
      if (d <= reach + NEAR_WATER && levels[i] > near) near = levels[i];
      if (d < bd) { bd = d; bl = levels[i]; }
    }
    level = Math.max(level, near > -Infinity ? near : bl);
  }
  const deck = level > -Infinity && ends < level + DECK_CLEARANCE ? level + DECK_RAISE : ends;
  m.set(pts, deck);
  return deck;
}
