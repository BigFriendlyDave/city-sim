import { dist } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import type { TransitStop, University } from '../../model/types';
import { walkFrom } from '../../transit/walk';
import type { WalkGraph } from '../../transit/walk';
import { stationDistrict } from '../names';
import type { RoadGraph } from '../roadgraph';
import type { Pipeline } from '../city';

/** Where stops go along a route (metres, real not x k). */
export interface StopRule {
  min: number; max: number; // the window for the next stop, from the last
  ideal: number; // the gap preferred within the window, and aimed at past a long stretch with no node
  lastMin: number; // no gap shorter than this (the last stop's gap: closer, the one before is dropped)
  share: number; // no stop within this of another stop of the same mode at another node
  carry?: boolean; // past a stretch with no node in the window, carry the shortfall to the next aim (a 250 m grid gives 250/500, not 250/250)
}

/** A route's path over the road graph, as a polyline: the track, and each path node's distance along it. */
export function lineTrack(g: RoadGraph, line: { nodes: number[]; edges: number[] }): { track: Vec2[]; cum: number[] } {
  const track: Vec2[] = [];
  const cum: number[] = [];
  let run = 0;
  line.nodes.forEach((v, i) => {
    if (i === 0) { const q = g.nodes[v]; track.push({ x: q.x, y: q.y }); cum.push(0); return; }
    const e = g.edges[line.edges[i - 1]];
    const pts = e.a === v ? [...e.pts].reverse() : e.pts;
    for (let j = 1; j < pts.length; j++) { run += dist(pts[j - 1], pts[j]); track.push({ x: pts[j].x, y: pts[j].y }); }
    cum.push(run);
  });
  return { track, cum };
}

/**
 * Path node indices to stop at, from the first to the last. The next stop lies rule.min..rule.max on from the last:
 * an existing stop's node first, then a junction (degree >= 3), then the gap nearest rule.ideal. With nothing in the
 * window (a long stretch with no node), the allowed node whose gap is nearest rule.ideal, at least rule.lastMin on and
 * short of the end. The last stop is at the end; if its gap is under rule.lastMin, the one before is dropped.
 */
export function pickStops(cum: number[], nodes: number[], rule: StopRule, isStop: (node: number) => boolean,
  crowded: (node: number) => boolean, degree: (node: number) => number): number[] {
  const last = nodes.length - 1;
  const picks = [0];
  let cur = 0;
  let owe = 0; // with rule.carry: the last fallback gap's shortfall from its aim
  while (cum[last] - cum[cur] > rule.max) {
    const win: number[] = [];
    for (let j = cur + 1; j < last && cum[j] - cum[cur] <= rule.max; j++) if (cum[j] - cum[cur] >= rule.min && !crowded(nodes[j])) win.push(j);
    let next = -1;
    if (win.length) {
      const score = (j: number): number[] => [isStop(nodes[j]) ? 0 : 1, degree(nodes[j]) >= 3 ? 0 : 1, Math.abs(cum[j] - cum[cur] - rule.ideal)];
      next = win.sort((a, b) => { const x = score(a), y = score(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a - b; })[0];
      owe = 0;
    } else {
      const aim = rule.ideal + owe;
      let bd = Infinity;
      for (let j = cur + 1; j < last; j++) {
        const gap = cum[j] - cum[cur];
        if (gap < rule.lastMin || cum[last] - cum[j] < rule.lastMin || crowded(nodes[j])) continue;
        const dd = Math.abs(gap - aim);
        if (dd < bd) { bd = dd; next = j; }
      }
      if (rule.carry && next >= 0) owe = Math.max(0, aim - (cum[next] - cum[cur]));
    }
    if (next < 0) break;
    picks.push(next);
    cur = next;
  }
  if (cum[last] - cum[picks[picks.length - 1]] < rule.lastMin && picks.length > 1) picks.pop();
  picks.push(last);
  return picks;
}

/** Stations (stops of other modes) by their entrance road node. */
export function stationsByEntrance(stations: TransitStop[]): Map<number, TransitStop[]> {
  const m = new Map<number, TransitStop[]>();
  for (const s of stations) { const l = m.get(s.entrance); if (l) l.push(s); else m.set(s.entrance, [s]); }
  return m;
}

/** A station's name as a tram or bus stop beside it takes it: without a trailing " Station" ("North Finfield Station" -> "North Finfield"). */
export function stationBase(name: string): string {
  return name.replace(/ Station$/, '');
}

/** The base name (stationBase) of the nearest station within maxWalk of the node (ties by id) whose base name is not taken yet; null if none. */
export function freeStationName(wg: WalkGraph, stationAt: Map<number, TransitStop[]>, node: number, maxWalk: number, taken: Set<string>): string | null {
  const near: [number, string, string][] = [];
  for (const [v, m] of walkFrom(wg, node, maxWalk)) for (const s of stationAt.get(v) ?? []) near.push([m, s.id, stationBase(s.name)]);
  near.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return near.find(([, , n]) => !taken.has(n))?.[2] ?? null;
}

/** Walk (m, along roads) from a campus core within which a tram or bus stop takes the core's name. */
export const CAMPUS_STOP_M = 250;

/** Campus cores by their road node: each core's name (a main core is named after its university, a college core after its college). */
export function campusesByEntrance(universities: University[]): Map<number, { name: string }[]> {
  const m = new Map<number, { name: string }[]>();
  for (const u of universities) for (const c of u.cores) { const l = m.get(c.node); if (l) l.push({ name: c.name }); else m.set(c.node, [{ name: c.name }]); }
  return m;
}

/** The name of the nearest campus core within maxWalk of the node (ties by name) whose name is not taken yet; null if none. */
export function freeCampusName(wg: WalkGraph, campusAt: Map<number, { name: string }[]>, node: number, maxWalk: number, taken: Set<string>): string | null {
  if (!campusAt.size) return null;
  const near: [number, string][] = [];
  for (const [v, m] of walkFrom(wg, node, maxWalk)) for (const c of campusAt.get(v) ?? []) near.push([m, c.name]);
  near.sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0));
  return near.find(([, n]) => !taken.has(n))?.[1] ?? null;
}

/** The name of the lowest-id street (not a motorway) at the node other than `own`, if any. */
export function crossStreetName(g: RoadGraph, node: number, own: string | undefined, streetName: Map<string, string>): string | undefined {
  return g.edgesAt(node).map((eid) => g.edges[eid]).filter((e) => e.streetId && e.streetId !== own && e.cls !== 'motorway')
    .sort((a, b) => a.id - b.id).map((e) => streetName.get(e.streetId!)).find((x) => x);
}

/** The name of the district a node lies in (as stations are assigned one). */
export function districtName(p: Pipeline, node: number): string | undefined {
  const g = p.g;
  return p.districts.find((d) => d.id === stationDistrict(g.nodes[node], p.centre, p.districts, p.districtAt))?.name;
}
