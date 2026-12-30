import { polylineLength } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import type { RailEdge, RailLine, RailNode, TransitRoute, TransitStop, Transfer } from '../../model/types';
import { HEADWAY, RAIL_KMH, minutesAt } from '../transit';

/** Rail route colours, by line index. */
const RAIL_COLOURS = ['#c0392b', '#8e44ad', '#16a085', '#d35400', '#2c3e50', '#7f8c8d', '#27ae60', '#b7950b', '#6c3483', '#1f618d'];

/**
 * Every rail line as a route: its stations in line order, its track the line's edges joined (oriented along the
 * line) from its first station to its last (a low-level line's ends beyond them are left off), and the ride minutes between stations at RAIL_KMH. One stop per station node, entered by its
 * station_entrance transfer.
 */
export function railRoutes(
  rail: { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[] },
  transfers: Transfer[],
): { routes: TransitRoute[]; stops: TransitStop[] } {
  const byPair = new Map<string, RailEdge[]>();
  for (const e of rail.edges) {
    const key = e.a < e.b ? `${e.a},${e.b}` : `${e.b},${e.a}`;
    const l = byPair.get(key);
    if (l) l.push(e); else byPair.set(key, [e]);
  }
  const entranceOf = new Map<number, number>();
  for (const t of transfers) if (t.kind === 'station_entrance' && t.railNode !== undefined && !entranceOf.has(t.railNode)) entranceOf.set(t.railNode, t.roadNode);
  const stops = new Map<number, TransitStop>();
  const routes: TransitRoute[] = [];
  rail.lines.forEach((line, li) => {
    const track: Vec2[] = [];
    const stopIds: string[] = [];
    const minutes: number[] = [];
    let sinceStop: Vec2[] | null = null;
    let first = -1, last = -1; // track indices of the first and last stations
    const visit = (id: number): void => {
      const n = rail.nodes[id];
      if (!n.station) return;
      // trains run through a station that nobody can get to
      const entrance = entranceOf.get(id);
      if (entrance === undefined) return;
      if (first < 0) first = Math.max(0, track.length - 1);
      last = Math.max(0, track.length - 1);
      if (sinceStop) minutes.push(minutesAt(polylineLength(sinceStop), RAIL_KMH));
      sinceStop = [{ x: n.x, y: n.y }];
      stopIds.push(`r${id}`);
      let s = stops.get(id);
      if (!s) {
        s = { id: `r${id}`, name: n.station.name, at: { x: n.x, y: n.y }, entrance, routeIds: [], railNode: id };
        stops.set(id, s);
      }
    };
    for (let i = 0; i < line.nodeIds.length; i++) {
      const a = line.nodeIds[i];
      if (i > 0) {
        const b = a, from = line.nodeIds[i - 1];
        const cands = byPair.get(from < b ? `${from},${b}` : `${b},${from}`) ?? [];
        const e = cands.find((x) => x.lineIds.includes(line.id)) ?? cands[0];
        if (!e) throw new Error(`line ${line.id}: no edge ${from}-${b}`);
        const pts = e.a === from ? e.pts : [...e.pts].reverse();
        for (let j = track.length ? 1 : 0; j < pts.length; j++) track.push(pts[j]);
        if (sinceStop) for (let j = 1; j < pts.length; j++) (sinceStop as Vec2[]).push(pts[j]);
      }
      visit(a);
    }
    // a line with one station carries nobody anywhere: no route (its station is a stop only if another line serves it)
    if (stopIds.length < 2) return;
    for (const id of stopIds) stops.get(+id.slice(1))!.routeIds.push(line.id);
    routes.push({
      id: line.id, mode: 'rail', name: `Line ${line.id}`, colour: RAIL_COLOURS[li % RAIL_COLOURS.length],
      stopIds, loop: false, headway: HEADWAY[line.kind], track: track.slice(first, last + 1), minutes,
    });
  });
  for (const s of stops.values()) s.routeIds.sort();
  return { routes, stops: [...stops.values()].filter((s) => s.routeIds.length > 0).sort((a, b) => (a.railNode! - b.railNode!)) };
}
