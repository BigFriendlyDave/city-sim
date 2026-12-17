import { bbox, pointInPolygon, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, GNode, Plot, RailNode } from '../model/types';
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

/** First tile z at which a station's marker (and so its pick target) is shown. */
export const stationMinZ = (n: RailNode): number => (n.station?.underground ? UNDERGROUND_MIN_Z : STATION_MIN_Z);

/**
 * Station marker within STATION_PICK_PX screen pixels of a world point (mpp = metres per pixel), or null.
 * With a zoom level z, stations whose marker is not yet shown at that zoom are skipped.
 */
export function makeStationPicker(city: City): (p: Vec2, mpp: number, z?: number) => RailNode | null {
  const stations = city.rail.nodes.filter((n) => n.station);
  const grid = new SpatialGrid<RailNode>(city.size, CELL);
  for (const n of stations) grid.insert(n, { minX: n.x, minY: n.y, maxX: n.x, maxY: n.y });
  return (p, mpp, z) => {
    const r = STATION_PICK_PX * mpp;
    let best: RailNode | null = null;
    let bestD = Infinity;
    for (const n of grid.query({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
      if (z !== undefined && z < stationMinZ(n)) continue;
      const d = Math.hypot(n.x - p.x, n.y - p.y);
      if (d > r || d > bestD || (d === bestD && best && n.id > best.id)) continue;
      best = n;
      bestD = d;
    }
    return best;
  };
}

/** Road node by id: ids equal array indices once the graph is compacted; a search covers any city where they do not. */
export function roadNodeById(city: City, id: number): GNode | undefined {
  const q = city.roads.nodes[id];
  return q && q.id === id ? q : city.roads.nodes.find((r) => r.id === id);
}

/** Per city: rail node id -> its (first) station_entrance transfer's road node position, or null if that node is missing. */
const entranceCache = new WeakMap<City, Map<number, Vec2 | null>>();

/** Where an underground station's street-level entrance is: its station_entrance transfer's road node. */
export function stationEntrance(city: City, n: RailNode): Vec2 | null {
  let m = entranceCache.get(city);
  if (!m) {
    m = new Map();
    for (const t of city.transfers) {
      if (t.kind !== 'station_entrance' || t.railNode === undefined || m.has(t.railNode)) continue;
      const r = roadNodeById(city, t.roadNode);
      m.set(t.railNode, r ? { x: r.x, y: r.y } : null);
    }
    entranceCache.set(city, m);
  }
  const e = m.get(n.id);
  return e ? { x: e.x, y: e.y } : null;
}

/** The street an entrance at road node `road` (position `at`) opens onto: a named incident street, else the nearest one. */
export function entranceStreet(city: City, road: number, at: Vec2): string | null {
  const incident = city.roads.edges.filter((e) => (e.a === road || e.b === road) && e.streetId !== undefined).sort((a, b) => a.id - b.id);
  const named = incident.map((e) => city.streets.find((s) => s.id === e.streetId)).find((s) => s);
  if (named) return named.name;
  let street: string | null = null;
  let bestD = Infinity;
  for (const s of city.streets) {
    if (s.line.length < 2) continue;
    const d = projectToPolyline(s.line, at).dist;
    if (d < bestD) { bestD = d; street = s.name; }
  }
  return street;
}

export interface StationInfo { name: string; underground: boolean; lineIds: string[]; entrance: Vec2 | null; street: string | null }

/** What the info panel shows for a station; street is the entrance's nearest street name (underground only). */
export function stationInfo(city: City, n: RailNode): StationInfo {
  const underground = !!n.station?.underground;
  const lineIds = city.rail.lines.filter((l) => l.nodeIds.includes(n.id)).map((l) => l.id);
  const entrance = underground ? stationEntrance(city, n) : null;
  const street = entrance
    ? entranceStreet(city, city.transfers.find((x) => x.kind === 'station_entrance' && x.railNode === n.id)!.roadNode, entrance)
    : null;
  return { name: n.station?.name ?? '', underground, lineIds, entrance, street };
}
