import { bbox, dist, pointInPolygon } from '../core/geom';
import type { BBox, Vec2 } from '../core/geom';
import { heightAt } from '../gen/terrain';
import type { City, WaterBody } from '../model/types';
import { uncut } from './ground';

/** A deck is this far above the water it crosses, but climbs no steeper than CLIMB to get there. */
export const DECK_RAISE = 1.5;
const CLIMB = 0.15;
/** Non-river water is cut this far below its lowest bank. */
export const CUT_BELOW_BANK = 0.3;
const NEAR_WATER = 150;
const SAMPLE = 5;

interface Info { body: WaterBody; box: BBox; levels: number[] }
const cache = new WeakMap<City, Info[]>();
const decks = new WeakMap<City, WeakMap<Vec2[], Deck>>();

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

/** A bridge's deck, from its first point to its last: its height at some points along it, straight in between. */
interface Deck { s: number[]; z: number[] }

/**
 * A bridge runs from the ground at one end to the ground at the other, arching over what is higher in between: ground,
 * and DECK_RAISE above any water, though near its ends it climbs no steeper than CLIMB. Shared by the scene (the road)
 * and the walk (the eye).
 */
function deckOf(city: City, pts: Vec2[]): Deck {
  let m = decks.get(city);
  if (!m) { m = new WeakMap(); decks.set(city, m); }
  const hit = m.get(pts);
  if (hit) return hit;
  const samples: { p: Vec2; s: number }[] = [];
  let len = 0;
  for (let i = 0; i + 1 < pts.length; i++) {
    const l = dist(pts[i], pts[i + 1]), n = Math.max(1, Math.ceil(l / SAMPLE));
    for (let k = 0; k < n; k++) samples.push({ p: { x: pts[i].x + ((pts[i + 1].x - pts[i].x) * k) / n, y: pts[i].y + ((pts[i + 1].y - pts[i].y) * k) / n }, s: len + (l * k) / n });
    len += l;
  }
  const last = pts[pts.length - 1];
  const from = uncut(city, pts[0]), to = uncut(city, last);
  const sb = bbox(pts), mid = samples[samples.length >> 1].p;
  let reach = 0;
  for (const { p } of samples) reach = Math.max(reach, dist(p, mid));
  const waters: { polygon: Vec2[]; level: number }[] = [];
  for (const { body, box, levels } of waterInfo(city)) {
    if (box.minX > sb.maxX || box.maxX < sb.minX || box.minY > sb.maxY || box.maxY < sb.minY) continue;
    // the highest level of this body near the bridge: any scene that holds the crossing holds a vertex at or below it
    const line = body.centreline.length > 0 ? body.centreline : body.polygon;
    let near = -Infinity, bd = Infinity, bl = -Infinity;
    for (let i = 0; i < line.length; i++) {
      const d = dist(line[i], mid);
      if (d <= reach + NEAR_WATER && levels[i] > near) near = levels[i];
      if (d < bd) { bd = d; bl = levels[i]; }
    }
    waters.push({ polygon: body.polygon, level: near > -Infinity ? near : bl });
  }
  const out: Deck = { s: [0], z: [from] };
  const add = (s: number, z: number): void => {
    // keep the arch: drop points under the line from the one before them to this one
    while (out.s.length > 1) {
      const k = out.s.length - 1;
      if ((out.z[k] - out.z[k - 1]) * (s - out.s[k - 1]) > (z - out.z[k - 1]) * (out.s[k] - out.s[k - 1])) break;
      out.s.pop(); out.z.pop();
    }
    out.s.push(s); out.z.push(z);
  };
  for (const { p, s } of samples.slice(1)) {
    let need = -Infinity, wet = false;
    for (const w of waters) if (pointInPolygon(p, w.polygon)) { wet = true; need = Math.max(need, w.level + DECK_RAISE); }
    if (!wet) need = uncut(city, p);
    const most = Math.min(from + CLIMB * s, to + CLIMB * (len - s));
    // two ends too far apart in height for that: straight up from one to the other
    add(s, Math.max(from + ((to - from) * s) / (len || 1), Math.min(need, most)));
  }
  add(len, to);
  m.set(pts, out);
  return out;
}

/** The height of a bridge's deck `s` metres along it. */
export function deckAt(city: City, pts: Vec2[], s: number): number {
  const d = deckOf(city, pts);
  let i = 1;
  while (i + 1 < d.s.length && s > d.s[i]) i++;
  const l = d.s[i] - d.s[i - 1], t = l > 0 ? Math.max(0, Math.min(1, (s - d.s[i - 1]) / l)) : 0;
  return d.z[i - 1] + (d.z[i] - d.z[i - 1]) * t;
}
