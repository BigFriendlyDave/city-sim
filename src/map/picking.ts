import { bbox, pointInPolygon } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, Plot, RailNode, TransitStop } from '../model/types';
import { STATION_MIN_Z, STATION_PICK_PX, UNDERGROUND_MIN_Z } from './style';

const CELL = 100;

/** Plot under a world point, or null (water, roads, open space and the outside have no plot footprint). */
export function makePicker(city: City): (p: Vec2) => Plot | null {
  const grid = new SpatialGrid<Plot>(city.size, CELL);
  for (const pl of city.plots) grid.insert(pl, bbox(pl.footprint));
  return (p) => {
    if (!(p.x >= 0 && p.y >= 0 && p.x <= city.size && p.y <= city.size)) return null;
    for (const pl of grid.query({ minX: p.x, minY: p.y, maxX: p.x, maxY: p.y })) {
      if (pointInPolygon(p, pl.footprint)) return pl;
    }
    return null;
  };
}

/** Per city: stop id -> the plot holding that station's entrance. From the plots alone, so it works before transit. */
const entrances = new WeakMap<City, Map<string, Plot>>();

/** The entrance of an underground station by stop id ('u3', or 'r82' for a low-level rail node), or null. */
export function entranceOf(city: City, stop: string): { at: Vec2; plot: Plot } | null {
  let m = entrances.get(city);
  if (!m) {
    m = new Map();
    for (const p of city.plots) if (p.entrance) m.set(p.entrance.stop, p);
    entrances.set(city, m);
  }
  const plot = m.get(stop);
  return plot ? { at: { x: plot.entrance!.door.x, y: plot.entrance!.door.y }, plot } : null;
}

/** Where a rail station is shown on the map: an underground one at its entrance, never over its platform. */
export const stationAt = (city: City, n: RailNode): Vec2 =>
  (n.station?.underground ? entranceOf(city, `r${n.id}`)?.at : undefined) ?? { x: n.x, y: n.y };

/** Where a transit stop is shown on the map: a subway or low-level one at its entrance. */
export const stopAt = (city: City, s: TransitStop): Vec2 => entranceOf(city, s.id)?.at ?? s.at;

/** First tile z at which a station's marker (and so its pick target) is shown. */
export const stationMinZ = (n: RailNode): number => (n.station?.underground ? UNDERGROUND_MIN_Z : STATION_MIN_Z);

/**
 * Station marker within STATION_PICK_PX screen pixels of a world point (mpp = metres per pixel), or null.
 * With a zoom level z, stations whose marker is not yet shown at that zoom are skipped.
 */
export function makeStationPicker(city: City): (p: Vec2, mpp: number, z?: number) => RailNode | null {
  const stations = city.rail.nodes.filter((n) => n.station);
  const grid = new SpatialGrid<{ n: RailNode; at: Vec2 }>(city.size, CELL);
  for (const n of stations) {
    const at = stationAt(city, n);
    grid.insert({ n, at }, { minX: at.x, minY: at.y, maxX: at.x, maxY: at.y });
  }
  return (p, mpp, z) => {
    const r = STATION_PICK_PX * mpp;
    let best: RailNode | null = null;
    let bestD = Infinity;
    for (const { n, at } of grid.query({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
      if (z !== undefined && z < stationMinZ(n)) continue;
      const d = Math.hypot(at.x - p.x, at.y - p.y);
      if (d > r || d > bestD || (d === bestD && best && n.id > best.id)) continue;
      best = n;
      bestD = d;
    }
    return best;
  };
}

export interface StationInfo { name: string; underground: boolean; lineIds: string[]; entrance: Vec2 | null; street: string | null }

/** What the info panel shows for a station; underground, the entrance's door and the street it is addressed to. */
export function stationInfo(city: City, n: RailNode): StationInfo {
  const underground = !!n.station?.underground;
  const lineIds = city.rail.lines.filter((l) => l.nodeIds.includes(n.id)).map((l) => l.id);
  const e = underground ? entranceOf(city, `r${n.id}`) : null;
  return { name: n.station?.name ?? '', underground, lineIds, entrance: e?.at ?? null, street: e?.plot.address.street ?? null };
}
