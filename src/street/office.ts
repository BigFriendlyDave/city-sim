// The front of an office building: its walls and windows, its entrance with a number over it, the plate that lists the
// firms inside, and a front of their own for those that serve the public. Its own seed, so that no other draw for the
// building changes.
import { deriveSeed, makeRng } from '../core/rng';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { Business, City, Plot } from '../model/types';
import { paintFor } from './shops';
import type { Office, SceneBuilding } from './types';

/** Trades that people walk in to off the street. */
export const PUBLIC_TRADES: ReadonlySet<string> = new Set(['bank', 'estate agents', 'travel agents']);
/** Half the entrance's width, the plate's width, the gap between things, and the least and most width of a firm's front (m). */
const HALF_WAY = 2.2, PLATE = 3.2, GAP = 0.35, FRONT_LEAST = 4.2, FRONT_MOST = 10;
/** A front may be this much under the building's floor where the street falls away, and has a door from this width up, at most
 * this far above the ground (m). */
const FALL = 1.2, DOOR_FROM = 5.5, DOOR_STEP = 0.35;
const LOOK = 1;

interface Style { surface: SceneBuilding['surface']; glazing: Office['glazing']; walls: string[]; weight: number }
const STYLES: readonly Style[] = [
  { surface: 'stone', glazing: 'single', walls: ['#c2b08a', '#b8a47e', '#c6a572', '#a9a294'], weight: 3 },
  { surface: 'brick', glazing: 'single', walls: ['#a35c45', '#8f4f3f', '#7d4a3c'], weight: 2 },
  { surface: 'brick', glazing: 'bands', walls: ['#a8745a', '#8f4f3f', '#b39a78'], weight: 2 },
  { surface: 'render', glazing: 'bands', walls: ['#cfccc1', '#b7bcbd', '#a7adb0', '#c9c0ae'], weight: 3 },
  { surface: 'render', glazing: 'grid', walls: ['#73828c', '#748a82', '#83878e', '#66809a'], weight: 3 },
];
const PAINTS = ['#2b3338', '#1f3a5f', '#234a38', '#5e1f2a', '#3a3340'], INK = '#f2ecdc';

/** `floor` is the building's, and `surface` the drawn ground at a point. */
export function officeOf(city: City, plot: Plot, firms: readonly Business[], base: number, floor: number, surface: (p: Vec2) => number): { office: Office; wall: string; surface: SceneBuilding['surface'] } {
  const rng = makeRng(deriveSeed(plot.seed ^ deriveSeed(city.seed, 'street'), 'office'));
  const [a, b] = plot.footprint, len = dist(a, b), m = len / 2;
  const style = rng.weighted(STYLES.map((s) => [s, s.weight] as [Style, number]));
  const wall = rng.pick(style.walls), paint = rng.pick(PAINTS);
  /** The lowest and highest ground from s0 to s1 along the front. */
  const under = (s0: number, s1: number): [number, number] => {
    let lo = Infinity, hi = -Infinity;
    const count = Math.max(1, Math.ceil((s1 - s0) / LOOK));
    for (let k = 0; k <= count; k++) {
      const t = (s0 + ((s1 - s0) * k) / count) / len;
      const z = surface({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      if (z < lo) lo = z;
      if (z > hi) hi = z;
    }
    return [Math.max(base - 0.5, lo), hi];
  };
  const way = { from: m - HALF_WAY, to: m + HALF_WAY, foot: Math.min(floor, under(m - HALF_WAY, m + HALF_WAY)[0]) };
  // the plate on one side of the entrance; the first front has the other side to itself
  const after = rng.next() < 0.5;
  const plate = after ? { from: way.to + GAP, to: way.to + GAP + PLATE } : { from: way.from - GAP - PLATE, to: way.from - GAP };
  const free: [number, number][] = after ? [[GAP, way.from - GAP], [plate.to + GAP, len - GAP]] : [[way.to + GAP, len - GAP], [GAP, plate.from - GAP]];
  const fronts: Office['fronts'] = [];
  const callers = firms.filter((f) => PUBLIC_TRADES.has(f.trade));
  for (const [s0, s1] of free) {
    const f = callers[fronts.length], wide = Math.min(FRONT_MOST, s1 - s0);
    if (!f || wide < FRONT_LEAST) continue;
    // beside the entrance or the plate, whichever is there
    const from = s1 <= m ? s1 - wide : s0, to = from + wide;
    const [foot, high] = under(from, to);
    // no room under the next floor's windows where the street rises
    if (high > floor + 0.4) continue;
    const at = Math.max(floor - FALL, Math.min(floor, high));
    fronts.push({
      name: f.name, trade: f.trade, ...paintFor(f.trade, rng), turn: rng.int(0, 3), from, to, foot: Math.min(foot, at), floor: at,
      door: wide >= DOOR_FROM && at - under((from + to) / 2 - 0.5, (from + to) / 2 + 0.5)[0] <= DOOR_STEP,
    });
  }
  const number = plot.address.number;
  const label = [number === undefined ? '' : String(number), plot.address.name ?? ''].filter((s) => s !== '').join('  ');
  return { office: { glazing: style.glazing, paint, ink: INK, label, firms: firms.map((f) => ({ name: f.name, trade: f.trade })), way, plate, fronts }, wall, surface: style.surface };
}
