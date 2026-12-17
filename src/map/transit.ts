import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, RailNode, TransitMode, TransitStop } from '../model/types';
import { entranceStreet, roadNodeById } from './picking';
import { stationLabel, subwayLabel } from './search';
import { STATION_PICK_PX } from './style';

const CELL = 100;

export interface StopRouteInfo {
  id: string; name: string; colour: string; mode: TransitMode;
  every: number; // headway, minutes
  prev: string | null; next: string | null; // neighbouring stop names; a loop wraps
}
export interface StopInfo {
  name: string;
  label: string; // the panel heading: "X Station" for rail, "X Subway" for the underground
  underground: boolean;
  routes: StopRouteInfo[]; // empty while transit is null
  entrance: Vec2 | null;
  street: string | null;
}

/** The transit stop at a rail station node, or null (no transit yet, or not a station). */
export function stopForRailNode(city: City, nodeId: number): TransitStop | null {
  return city.transit?.stops.find((s) => s.railNode === nodeId) ?? null;
}

/**
 * What the station panel shows. Pass the stop, or null and the rail node clicked (transit may not have arrived yet:
 * then routes is empty). Entrances are shown for stations below ground, as before.
 */
export function stopInfo(city: City, stop: TransitStop | null, node?: RailNode): StopInfo {
  const s = stop ?? (node ? stopForRailNode(city, node.id) : null);
  const rn = node ?? (s?.railNode !== undefined ? city.rail.nodes.find((n) => n.id === s.railNode) : undefined);
  const isRail = !!rn || s?.railNode !== undefined;
  const name = s?.name ?? rn?.station?.name ?? '';
  const underground = isRail ? !!rn?.station?.underground : !!s;
  const routes: StopRouteInfo[] = [];
  if (s && city.transit) {
    const byId = new Map(city.transit.stops.map((x) => [x.id, x]));
    for (const rid of s.routeIds) {
      const r = city.transit.routes.find((x) => x.id === rid);
      if (!r) continue;
      const i = r.stopIds.indexOf(s.id);
      if (i < 0) continue;
      const n = r.stopIds.length;
      const at = (j: number): string | null => {
        if (r.loop) j = (j + n) % n;
        if (j < 0 || j >= n || r.stopIds[j] === s.id) return null;
        return byId.get(r.stopIds[j])?.name ?? null;
      };
      routes.push({ id: r.id, name: r.name, colour: r.colour, mode: r.mode, every: r.headway, prev: at(i - 1), next: at(i + 1) });
    }
  }
  let entrance: Vec2 | null = null;
  let street: string | null = null;
  if (underground) {
    const road = s ? s.entrance : city.transfers.find((x) => x.kind === 'station_entrance' && x.railNode === rn?.id)?.roadNode;
    const q = road !== undefined ? roadNodeById(city, road) : undefined;
    if (q) {
      entrance = { x: q.x, y: q.y };
      street = entranceStreet(city, q.id, entrance);
    }
  }
  return { name, label: isRail ? stationLabel(name) : subwayLabel(name), underground, routes, entrance, street };
}

/** Underground stop within STATION_PICK_PX screen pixels of a world point (mpp = metres per pixel), at every zoom. */
export function makeStopPicker(city: City): (p: Vec2, mpp: number) => TransitStop | null {
  const stops = (city.transit?.stops ?? []).filter((s) => s.railNode === undefined);
  const grid = new SpatialGrid<TransitStop>(city.size, CELL);
  for (const s of stops) grid.insert(s, { minX: s.at.x, minY: s.at.y, maxX: s.at.x, maxY: s.at.y });
  return (p, mpp) => {
    const r = STATION_PICK_PX * mpp;
    let best: TransitStop | null = null;
    let bestD = Infinity;
    for (const s of grid.query({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
      const d = Math.hypot(s.at.x - p.x, s.at.y - p.y);
      if (d > r || d > bestD || (d === bestD && best && s.id > best.id)) continue;
      best = s;
      bestD = d;
    }
    return best;
  };
}
