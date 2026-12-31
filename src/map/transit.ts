import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { SpatialGrid } from '../core/spatial';
import type { City, Plot, RailNode, TransitMode, TransitRoute, TransitStop } from '../model/types';
import type { Journey } from '../transit/planner';
import type { Camera } from './camera';
import { entranceOf, stationAt, stopAt } from './picking';
import { stationLabel, stationBase, stopLabel, stopMode, subwayLabel } from './search';
import { BUS_MIN_Z, STATION_PICK_PX, TRAM_STOP_MIN_Z } from './style';

const CELL = 100;

export interface StopRouteInfo {
  id: string; name: string; colour: string; mode: TransitMode;
  every: number; // headway, minutes
  prev: string | null; next: string | null; // neighbouring stop names; a loop wraps
}
export interface StopInfo {
  name: string;
  label: string; // the panel heading: "X Station" for rail, "X Subway" for the underground, "X tram stop" for trams, "X bus stop" for buses
  mode: TransitMode; // 'rail' for a rail node before transit arrives
  underground: boolean;
  routes: StopRouteInfo[]; // empty while transit is null
  entrance: Vec2 | null; // underground: the entrance's door
  street: string | null; // underground: the street the entrance is addressed to
  doorLine: string | null; // underground: the panel's "Entrance" row
  plotId: string | null; // underground: the entrance's building
}

/** A door further than this from its street's line is "off" it (m). */
const OFF_STREET_M = 40;

/** How the panel says where an entrance is: the number and street, the street, or "Off <street>" for one set well back. */
function doorLine(city: City, plot: Plot): string {
  const a = plot.address;
  if (a.number !== undefined) return `${a.number}${a.numberTo !== undefined ? `–${a.numberTo}` : ''} ${a.street}`;
  const st = city.streets.find((s) => s.id === plot.streetId);
  const off = !!st && st.line.length >= 2 && projectToPolyline(st.line, plot.entrance!.door).dist > OFF_STREET_M;
  return off ? `Off ${a.street}` : a.street;
}

/** The transit stop at a rail station node, or null (no transit yet, or not a station). */
export function stopForRailNode(city: City, nodeId: number): TransitStop | null {
  return city.transit?.stops.find((s) => s.railNode === nodeId) ?? null;
}

/**
 * What the station panel shows. Pass the stop, or null and the rail node clicked, or null and a subway station's
 * entrance plot (transit may not have arrived yet: then routes is empty).
 */
export function stopInfo(city: City, stop: TransitStop | null, node?: RailNode, plot?: Plot): StopInfo {
  const s = stop ?? (node ? stopForRailNode(city, node.id) : null);
  const rn = node ?? (s?.railNode !== undefined ? city.rail.nodes.find((n) => n.id === s.railNode) : undefined);
  const isRail = !!rn || s?.railNode !== undefined;
  const id = s?.id ?? (rn ? `r${rn.id}` : plot?.entrance?.stop);
  const name = s?.name ?? rn?.station?.name ?? stationBase(plot?.address.name ?? '');
  const mode: TransitMode = s && city.transit ? stopMode(city.transit, s) : isRail ? 'rail' : 'underground';
  const underground = isRail ? !!rn?.station?.underground : mode === 'underground';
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
  const e = underground && id !== undefined ? entranceOf(city, id) : null;
  const label = s && city.transit ? stopLabel(city.transit, s) : isRail ? stationLabel(name) : subwayLabel(name);
  return {
    name, label, mode, underground, routes,
    entrance: e?.at ?? null, street: e?.plot.address.street ?? null,
    doorLine: e ? doorLine(city, e.plot) : null, plotId: e?.plot.id ?? null,
  };
}

/**
 * The non-rail stop within STATION_PICK_PX screen pixels of a world point (mpp = metres per pixel): underground stops
 * at every zoom, tram stops only from TRAM_STOP_MIN_Z and bus stops only from BUS_MIN_Z (where their markers are
 * drawn), or when z is not given.
 */
export function makeStopPicker(city: City): (p: Vec2, mpp: number, z?: number) => TransitStop | null {
  const t = city.transit;
  const stops = (t?.stops ?? []).filter((s) => s.railNode === undefined);
  const tram = new Set(stops.filter((s) => stopMode(t!, s) === 'tram').map((s) => s.id));
  const bus = new Set(stops.filter((s) => stopMode(t!, s) === 'bus').map((s) => s.id));
  const grid = new SpatialGrid<{ s: TransitStop; at: Vec2 }>(city.size, CELL);
  for (const s of stops) {
    const at = stopAt(city, s);
    grid.insert({ s, at }, { minX: at.x, minY: at.y, maxX: at.x, maxY: at.y });
  }
  return (p, mpp, z) => {
    const trams = z === undefined || z >= TRAM_STOP_MIN_Z;
    const buses = z === undefined || z >= BUS_MIN_Z;
    const r = STATION_PICK_PX * mpp;
    let best: TransitStop | null = null;
    let bestD = Infinity;
    for (const { s, at } of grid.query({ minX: p.x - r, minY: p.y - r, maxX: p.x + r, maxY: p.y + r })) {
      if (!trams && tram.has(s.id)) continue;
      if (!buses && bus.has(s.id)) continue;
      const d = Math.hypot(at.x - p.x, at.y - p.y);
      if (d > r || d > bestD || (d === bestD && best && s.id > best.id)) continue;
      best = s;
      bestD = d;
    }
    return best;
  };
}

/**
 * A click near both a non-rail stop and a rail station takes the nearer of the two (a station on a tie): tram stops
 * sit beside the stations they are named after, and must not hide them.
 */
export function nearerPick(p: Vec2, stop: TransitStop | null, station: RailNode | null, city?: City): TransitStop | RailNode | null {
  if (!stop || !station) return stop ?? station;
  const a = city ? stopAt(city, stop) : stop.at, b = city ? stationAt(city, station) : station;
  const ds = Math.hypot(a.x - p.x, a.y - p.y), dn = Math.hypot(b.x - p.x, b.y - p.y);
  return ds < dn ? stop : station;
}

/** Whole minutes, rounded up (a hair over a whole minute from float sums is not another minute). */
const upMin = (m: number): number => Math.max(0, Math.ceil(m - 1e-9));

/** The legs panel's rows: one per leg, then the total; each figure is rounded up on its own. */
export function journeyRows(j: Journey | null, city: City): string[] {
  if (!j) return ['No route found'];
  const t = city.transit;
  const stopById = new Map((t?.stops ?? []).map((s) => [s.id, s]));
  const label = (id: string): string => {
    const s = stopById.get(id);
    return s && t ? stopLabel(t, s) : id;
  };
  const name = (id: string): string => stopById.get(id)?.name ?? id;
  const rows: string[] = [];
  for (const l of j.legs) {
    if (l.kind === 'walk') rows.push(`Walk ${upMin(l.minutes)} min`);
    else if (l.kind === 'wait') rows.push(`Wait ${upMin(l.minutes)} min at ${label(l.stopId)}`);
    else {
      const r = t?.routes.find((x) => x.id === l.routeId);
      rows.push(`${r?.name ?? l.routeId}: ${name(l.board)} → ${name(l.alight)}, ${l.stops} ${l.stops === 1 ? 'stop' : 'stops'}, ${upMin(l.minutes)} min`);
    }
  }
  rows.push(`Total ${upMin(j.minutes)} min`);
  return rows;
}

const WALK_COLOUR = '#4a4a4a';

/** A picked route over the tiles, in screen space: its track in its colour, 5 px, with its stops as rings. */
/** Each drawn route's stop points, found once (routes are immutable once generated). */
const routeStops = new WeakMap<TransitRoute, Vec2[]>();

/** The middle of a big station that is laid out afresh for the map, by its stop: not where the stop was generated. */
const hallOf = (city: City, stopId: string): RailNode | undefined => city.rail.nodes.find((n) => n.hall && `r${n.id}` === stopId);

function stopPoints(r: TransitRoute, city: City): Vec2[] {
  let pts = routeStops.get(r);
  if (!pts) {
    const at = new Map<string, Vec2>((city.transit?.stops ?? []).map((s) => [s.id, hallOf(city, s.id) ?? s.at]));
    pts = r.stopIds.map((id) => entranceOf(city, id)?.at ?? at.get(id)).filter((p): p is Vec2 => !!p);
    routeStops.set(r, pts);
  }
  return pts;
}

export function drawRoute(ctx: CanvasRenderingContext2D, cam: Camera, r: TransitRoute, city: City): void {
  if (r.track.length < 2) return;
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.setLineDash([]);
  ctx.strokeStyle = r.colour;
  ctx.lineWidth = 5;
  ctx.beginPath();
  r.track.forEach((p, i) => { const q = cam.toScreen(p.x, p.y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.lineWidth = 2;
  for (const p of stopPoints(r, city)) {
    const q = cam.toScreen(p.x, p.y);
    ctx.beginPath();
    ctx.arc(q.x, q.y, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  ctx.restore();
}

function walkStyle(ctx: CanvasRenderingContext2D): void {
  ctx.setLineDash([2, 4]);
  ctx.strokeStyle = WALK_COLOUR;
  ctx.lineWidth = 3;
}

/**
 * An underground station's platform is apart from its entrance building: where a ride starts or ends there, the way on
 * foot is joined from the door to the platform (the planner's walks already end at the door, and time them there; door
 * to platform is drawn but not timed). A change of train stays below ground. So is the way into a big station that is laid
 * out afresh: the walk ends at the path to its doors.
 */
function doorWays(city: City, j: Journey): Vec2[][] {
  const legs = j.legs.filter((l) => l.kind !== 'wait');
  const out: Vec2[][] = [];
  legs.forEach((l, i) => {
    if (l.kind !== 'ride' || l.path.length < 2) return;
    const before = legs[i - 1], after = legs[i + 1];
    const from = hallOf(city, l.board), to = hallOf(city, l.alight);
    if (from && before?.kind === 'walk' && before.path.length) out.push([before.path[before.path.length - 1], from.hall!.gate, from, l.path[0]]);
    if (to && after?.kind === 'walk' && after.path.length) out.push([l.path[l.path.length - 1], to, to.hall!.gate, after.path[0]]);
    const on = entranceOf(city, l.board)?.at, off = entranceOf(city, l.alight)?.at;
    if (on && before?.kind !== 'ride') {
      const from = before?.path[before.path.length - 1];
      out.push([...(from ? [from] : []), on, l.path[0]]);
    }
    if (off && after?.kind !== 'ride') {
      const to = after?.path[0];
      out.push([l.path[l.path.length - 1], off, ...(to ? [to] : [])]);
    }
  });
  return out;
}

/** The journey over the tiles, in screen space: walks dotted grey, rides in the route colour, a dot at each end. */
export function drawJourney(ctx: CanvasRenderingContext2D, cam: Camera, j: Journey, city: City): void {
  const line = (pts: { x: number; y: number }[]) => {
    ctx.beginPath();
    pts.forEach((p, i) => { const q = cam.toScreen(p.x, p.y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    ctx.stroke();
  };
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  let first: { x: number; y: number } | null = null;
  let last: { x: number; y: number } | null = null;
  for (const l of j.legs) {
    if (l.kind === 'wait' || l.path.length < 2) continue;
    first ??= l.path[0];
    last = l.path[l.path.length - 1];
    if (l.kind === 'walk') walkStyle(ctx);
    else {
      ctx.setLineDash([]);
      ctx.strokeStyle = city.transit?.routes.find((r) => r.id === l.routeId)?.colour ?? WALK_COLOUR;
      ctx.lineWidth = 5;
    }
    line(l.path);
  }
  walkStyle(ctx);
  for (const way of doorWays(city, j)) line(way);
  ctx.setLineDash([]);
  // a journey that starts or ends on a train does so at the station's door
  const moves = j.legs.filter((l) => l.kind !== 'wait');
  const head = moves[0], tail = moves[moves.length - 1];
  if (head?.kind === 'ride') first = entranceOf(city, head.board)?.at ?? first;
  if (tail?.kind === 'ride') last = entranceOf(city, tail.alight)?.at ?? last;
  for (const p of [first, last]) {
    if (!p) continue;
    const q = cam.toScreen(p.x, p.y);
    ctx.beginPath();
    ctx.arc(q.x, q.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = WALK_COLOUR;
    ctx.lineWidth = 3;
    ctx.stroke();
  }
  ctx.restore();
}
