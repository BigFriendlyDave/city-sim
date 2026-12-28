import { deriveSeed, makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { BuildingType, Business, City, Plot } from '../model/types';
import { shopFrontOf } from './shops';
import type { Roof, SceneBuilding } from './types';

/** A building's look: everything but where it stands on the ground. */
export type Look = Omit<SceneBuilding, 'footprint' | 'base' | 'plinth' | 'plotId' | 'doors' | 'steps' | 'shop' | 'centre' | 'office'> & { doors: { at: Vec2; label: string }[]; shop: ReturnType<typeof shopFrontOf> | null };

export const DOOR_W = 1;
/** A loading door is 4 m wide, or 60% of a narrow front. */
export const loadingWidth = (front: number): number => Math.min(4, 0.6 * front);

/** The unit vector out of the front wall (footprint edge 0→1), away from the middle of the building. */
export function frontNormal(F: Vec2[]): Vec2 {
  const a = F[0], b = F[1];
  const len = dist(a, b) || 1;
  const n = { x: (b.y - a.y) / len, y: -(b.x - a.x) / len };
  let cx = 0, cy = 0;
  for (const p of F) { cx += p.x / F.length; cy += p.y / F.length; }
  return n.x * ((a.x + b.x) / 2 - cx) + n.y * ((a.y + b.y) / 2 - cy) < 0 ? { x: -n.x, y: -n.y } : n;
}

interface Spec {
  storeys: [number, number];
  /** Storey height (m). */
  sh: number;
  roofs: [Roof, number][];
  walls: string[];
  roofColour: string;
  /** Window density multiplier (0 = blank walls). */
  win: number;
}
const SLATE = '#4a4d55', TILE = '#8a4b3a', GREY_FLAT = '#6b6e72', FLAT_LIGHT = '#8a8d90';
const BRICK = ['#a35c45', '#8f4f3f', '#b0694d'], CREAM = ['#d8cfb4', '#cbbf9f', '#e0d8c2'], CONCRETE = ['#a9a9a4', '#9b9d9e', '#b5b3ab'];
/** The look table. Types not listed in the brief are the builder's call. */
const SPECS: Record<Exclude<BuildingType, 'gap_site' | 'car_park'>, Spec> = {
  tenement: { storeys: [3, 4], sh: 3.2, roofs: [['pitched', 1]], walls: [], roofColour: SLATE, win: 1 },
  terrace: { storeys: [2, 2], sh: 2.9, roofs: [['pitched', 1]], walls: BRICK, roofColour: TILE, win: 1 },
  semi: { storeys: [2, 2], sh: 2.9, roofs: [['hipped', 2], ['pitched', 1]], walls: [...CREAM, ...BRICK], roofColour: TILE, win: 1 },
  detached: { storeys: [2, 2], sh: 3, roofs: [['hipped', 2], ['pitched', 2]], walls: [...CREAM, ...BRICK], roofColour: TILE, win: 1 },
  villa: { storeys: [2, 3], sh: 3.3, roofs: [['hipped', 3], ['pitched', 1]], walls: ['#c9a46a', '#bfae8e', '#d1c4a4'], roofColour: SLATE, win: 1.2 },
  flats: { storeys: [4, 6], sh: 2.9, roofs: [['flat', 1]], walls: [...BRICK, ...CONCRETE], roofColour: GREY_FLAT, win: 1 },
  tower: { storeys: [12, 20], sh: 2.9, roofs: [['flat', 1]], walls: CONCRETE, roofColour: GREY_FLAT, win: 1 },
  shop: { storeys: [1, 2], sh: 3.8, roofs: [['flat', 2], ['pitched', 1]], walls: [...BRICK, ...CREAM], roofColour: GREY_FLAT, win: 0.8 },
  shop_with_flats: { storeys: [3, 4], sh: 3.4, roofs: [['pitched', 1]], walls: ['#9c4a3a', '#c9a46a', '#a35c45'], roofColour: SLATE, win: 1 },
  office: { storeys: [4, 8], sh: 3.6, roofs: [['flat', 1]], walls: ['#8e9aa3', '#a7adb0', '#7f8a92'], roofColour: GREY_FLAT, win: 1.5 },
  industrial: { storeys: [1, 2], sh: 5, roofs: [['flat', 1], ['pitched', 1]], walls: ['#9a9a94', '#8c8f8f'], roofColour: GREY_FLAT, win: 0.3 },
  warehouse: { storeys: [1, 1], sh: 7, roofs: [['pitched', 1], ['flat', 1]], walls: ['#8f9a8f', '#9a9a94', '#7f8c99'], roofColour: GREY_FLAT, win: 0 },
  school: { storeys: [2, 3], sh: 3.6, roofs: [['flat', 1], ['hipped', 1]], walls: [...BRICK, '#c9a46a'], roofColour: SLATE, win: 1.4 },
  church: { storeys: [1, 1], sh: 11, roofs: [['pitched', 1]], walls: ['#a89f8d', '#9a8f7d', '#b2a58b'], roofColour: SLATE, win: 0.5 },
  station: { storeys: [1, 2], sh: 4.5, roofs: [['pitched', 1], ['flat', 1]], walls: ['#8b4b3a', '#7d7f80'], roofColour: SLATE, win: 0.8 },
  shopping_centre: { storeys: [2, 3], sh: 5, roofs: [['flat', 1]], walls: ['#b9b6ac', '#a9aeb2'], roofColour: GREY_FLAT, win: 0.4 },
  university: { storeys: [3, 5], sh: 4, roofs: [['pitched', 1], ['hipped', 1]], walls: ['#b8a47e', '#a9876a', '#9c8f7a'], roofColour: SLATE, win: 1.4 },
  halls: { storeys: [4, 6], sh: 3, roofs: [['flat', 1]], walls: [...BRICK, ...CONCRETE], roofColour: GREY_FLAT, win: 1 },
  hospital: { storeys: [3, 5], sh: 3.8, roofs: [['flat', 1]], walls: ['#cfc9bb', '#b9b2a3'], roofColour: FLAT_LIGHT, win: 1.4 },
  council: { storeys: [3, 4], sh: 4.2, roofs: [['hipped', 1]], walls: ['#b8a47e', '#c2b08a'], roofColour: SLATE, win: 1.2 },
  police: { storeys: [2, 3], sh: 3.4, roofs: [['flat', 1]], walls: [...BRICK, ...CONCRETE], roofColour: GREY_FLAT, win: 1 },
  fire_station: { storeys: [2, 2], sh: 4, roofs: [['flat', 1], ['hipped', 1]], walls: ['#a35c45', '#8f4f3f'], roofColour: GREY_FLAT, win: 0.7 },
  bus_depot: { storeys: [1, 1], sh: 6, roofs: [['flat', 1], ['pitched', 1]], walls: ['#9a9a94', '#8c8f8f'], roofColour: GREY_FLAT, win: 0.2 },
  rail_depot: { storeys: [1, 1], sh: 7, roofs: [['pitched', 1]], walls: ['#8f9a8f', '#8c8f8f'], roofColour: GREY_FLAT, win: 0.2 },
  underground_entrance: { storeys: [1, 1], sh: 4, roofs: [['flat', 1]], walls: ['#8b4b3a', '#7d7f80'], roofColour: GREY_FLAT, win: 0.8 },
};
const RED = '#9c4a3a', BLOND = '#c9a46a';

const STONE_TYPES: BuildingType[] = ['tenement', 'villa', 'church', 'university', 'council'];
const METAL_TYPES: BuildingType[] = ['warehouse', 'industrial', 'bus_depot', 'rail_depot'];
export const DOOR_COLOURS = ['#2f4a6d', '#6e2b2b', '#2f5a43', '#2b2b2e', '#d8d4c8', '#7a5234'];

const clamp8 = (v: number): number => (v < 0 ? 0 : v > 255 ? 255 : Math.round(v));
const hex2 = (v: number): string => clamp8(v).toString(16).padStart(2, '0');
/** `base` (#rrggbb) with each channel moved by the same ±`amt` brightness step. */
function jitter(base: string, rng: Rng, amt: number): string {
  const d = rng.range(-amt, amt);
  const n = parseInt(base.slice(1), 16);
  return `#${hex2((n >> 16) + d)}${hex2(((n >> 8) & 255) + d)}${hex2((n & 255) + d)}`;
}

/** The look rng for a plot: depends only on the plot and the city seed, never on what else is in view. */
export function lookRng(city: City, plot: Plot): Rng {
  return makeRng((plot.seed ^ deriveSeed(city.seed, 'street')) >>> 0);
}

const frontLen = (p: Plot): number => dist(p.footprint[0], p.footprint[1]);
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

function doorsOf(p: Plot): { at: Vec2; label: string }[] {
  const a = p.footprint[0], b = p.footprint[1];
  const n0 = p.address.number;
  if (n0 === undefined) return [{ at: lerp(a, b, 0.5), label: p.address.name ?? '' }];
  const labels: string[] = [];
  const to = p.address.numberTo ?? n0;
  // numbers run in steps of 2 along one side of a street; a range is one close per number (at most 6)
  for (let n = n0; n <= to && labels.length < 6; n += 2) labels.push(`${n}`);
  if (labels.length === 0) labels.push(`${n0}`);
  return labels.map((label, i) => ({ at: lerp(a, b, (i + 0.5) / labels.length), label }));
}

/** The look of a plot's building, or null where there is none (gap sites and car parks are open ground). */
export function lookOf(city: City, plot: Plot): Look | null {
  if (plot.type === 'gap_site' || plot.type === 'car_park') return null;
  const spec = SPECS[plot.type];
  const rng = lookRng(city, plot);
  const storeys = rng.int(spec.storeys[0], spec.storeys[1]);
  const roof = rng.weighted(spec.roofs);
  let wall: string, base = '';
  if (plot.type === 'tenement') {
    // one sandstone per street, so a terrace of tenements reads as one; the shade varies per building
    wall = jitter((deriveSeed(city.seed, `street:${plot.streetId}`) & 1) === 0 ? RED : BLOND, rng, 14);
  } else {
    base = rng.pick(spec.walls);
    wall = jitter(base, rng, 10);
  }
  const surface = STONE_TYPES.includes(plot.type) ? 'stone' : METAL_TYPES.includes(plot.type) ? 'metal' : BRICK.includes(base) ? 'brick' : 'render';
  const roofSurface = roof === 'flat' ? 'flat' : spec.roofColour === SLATE ? 'slate' : spec.roofColour === TILE ? 'tile' : 'flat';
  // its own seed, so that the draws above are as they always were
  const doorColour = makeRng(deriveSeed(plot.seed ^ deriveSeed(city.seed, 'street'), 'door')).pick(DOOR_COLOURS);
  const roofColour = jitter(spec.roofColour, rng, 8);
  const perStorey = spec.win === 0 ? 0 : Math.max(2, Math.min(14, Math.round((frontLen(plot) / 3) * spec.win)));
  const spacing = perStorey === 0 ? 0 : frontLen(plot) / perStorey;
  // a warehouse has one large loading door in the middle of its front
  const loading = plot.type === 'warehouse';
  const doors = loading ? [{ at: lerp(plot.footprint[0], plot.footprint[1], 0.5), label: doorsOf(plot)[0].label }] : doorsOf(plot);
  let sign: string | null = null, shop: Look['shop'] = null;
  const e = plot.entrance;
  if (e) sign = plot.address.name ?? null;
  else if (plot.type === 'shop' || plot.type === 'shop_with_flats') {
    const here = businessesAt(city).get(plot.id);
    if (here) {
      const b = rng.pick(here);
      sign = b.name;
      shop = shopFrontOf(city, plot, b.trade);
    }
  }
  return { height: storeys * spec.sh, storeys, roof, wall, roofColour, surface, roofSurface, doorColour, windows: { perStorey, spacing }, doors, loading, sign, shop, entrance: e ? { at: e.door, label: e.line === 'subway' ? 'SUBWAY' : 'RAILWAY' } : null };
}

const businessCache = new WeakMap<City, Map<string, Business[]>>();
export function businessesAt(city: City): Map<string, Business[]> {
  let m = businessCache.get(city);
  if (!m) {
    m = new Map();
    for (const b of city.businesses) {
      const l = m.get(b.plotId);
      if (l) l.push(b); else m.set(b.plotId, [b]);
    }
    businessCache.set(city, m);
  }
  return m;
}
