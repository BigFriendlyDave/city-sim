import { dist, projectToPolyline } from '../../core/geom';
import type { Vec2 } from '../../core/geom';
import { datan2 } from '../../core/dmath';
import { deriveSeed, makeRng } from '../../core/rng';
import type { TransitRoute, TransitStop } from '../../model/types';
import { MinHeap, buildWalkGraph, walkFrom } from '../../transit/walk';
import type { WalkGraph } from '../../transit/walk';
import { stationDistrict } from '../names';
import { HEADWAY, INTERCHANGE_M, TRAM_KMH, minutesAt } from '../transit';
import type { Pipeline } from '../city';

/** A tram route's ends lie this far from the centre (m x k), short of the city edge. */
export const TRAM_END_MIN = 5000, TRAM_END_MAX = 6500;
/** Degrees between a route's two ends, seen from the centre. */
export const TRAM_APART = 90;
/** Degrees between the ends of different routes (so they take different radials). */
export const TRAM_SPREAD = 35;
/** A route passes within this distance of the centre (m x kk): its two halves meet there. */
export const TRAM_CENTRE_R = 800;
/** An end must head inward: within its first TRAM_END_RUN m x kk of track it closes TRAM_END_CLOSE m x kk on the centre. */
export const TRAM_END_RUN = 600, TRAM_END_CLOSE = 200;
/** The route-shape distances scale by kk = max(k, TRAM_MIN_K): on small maps one road edge is longer than 600 m x k. */
export const TRAM_MIN_K = 0.5;
/** The fallback band's inner edge (m x k), for a map where no pair of ends fits the band. */
const TRAM_END_FALLBACK = 3000;
/** Cost per metre: trams keep to main roads and take local streets only where they must. */
const MAIN_COST = 1, LOCAL_COST = 3;
/** An end within INTERCHANGE_M walk of a station is preferred, then one near a shopping street (m x k). */
const END_ANCHOR_R = 300;

/** Most spread ends considered for pairing. */
const PAIR_POOL = 12;

/** A tram route's path over the road graph: road node ids from end A to end B, and the edge ids joining them. */
export interface TramLine { nodes: number[]; edges: number[] }

const DEG = 180 / Math.PI;
const adiff = (a: number, b: number): number => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

interface End { node: number; bearing: number; prio: number; direct: number }

/**
 * The tram routes' paths: ends in the outer suburbs (TRAM_END_MIN-TRAM_END_MAX m x k out), paired across the centre at
 * least TRAM_APART apart, each joined by the cheapest path over main and local roads (main roads cheaper).
 */
export function tramLines(seed: number, p: Pipeline, railStops: TransitStop[], wg?: WalkGraph): TramLine[] {
  const g = p.g;
  const size = g.size;
  const k = size / 15000;
  const c = p.centre;
  const usable = (eid: number): boolean => {
    const e = g.edges[eid];
    return !!e && !g.isRemoved(eid) && (e.cls === 'main' || e.cls === 'local');
  };
  const n = g.nodes.length;
  const len = new Float64Array(g.edges.length);
  g.edges.forEach((e, i) => { let s = 0; for (let j = 1; j < e.pts.length; j++) s += dist(e.pts[j - 1], e.pts[j]); len[i] = s; });
  const touches = (id: number, cls: 'main' | null): boolean => g.edgesAt(id).some((eid) => usable(eid) && (cls === null || g.edges[eid].cls === cls));

  // the root: the usable node nearest the centre
  let root = -1, rd = Infinity;
  for (let i = 0; i < n; i++) {
    if (g.isNodeRemoved(i) || !touches(i, null)) continue;
    const d = dist(g.nodes[i], c);
    if (d < rd) { rd = d; root = i; }
  }
  if (root < 0) return [];

  // one Dijkstra from the root: every node's cheapest path in, as a parent edge
  const cost = new Float64Array(n).fill(Infinity), metres = new Float64Array(n), parent = new Int32Array(n).fill(-1);
  cost[root] = 0;
  const heap = new MinHeap();
  heap.push(0, root);
  while (heap.size) {
    const key = heap.peekKey();
    const u = heap.pop();
    if (key > cost[u]) continue;
    for (const eid of g.edgesAt(u)) {
      if (!usable(eid)) continue;
      const e = g.edges[eid];
      const v = e.a === u ? e.b : e.a;
      const nc = cost[u] + len[eid] * (e.cls === 'main' ? MAIN_COST : LOCAL_COST);
      if (nc < cost[v] || (nc === cost[v] && parent[v] >= 0 && eid < parent[v])) {
        if (nc < cost[v]) heap.push(nc, v);
        cost[v] = nc; metres[v] = metres[u] + len[eid]; parent[v] = eid;
      }
    }
  }

  const bearingOf = (q: Vec2): number => datan2(q.y - c.y, q.x - c.x) * DEG;
  const toC = (id: number): number => dist(g.nodes[id], c);
  const kk = Math.max(k, TRAM_MIN_K);
  // anchors: road nodes within INTERCHANGE_M walk of a station's entrance (an end there interchanges with it)
  const walk = wg ?? buildWalkGraph(g);
  const atStation = new Set<number>();
  for (const s of railStops) for (const v of walkFrom(walk, s.entrance, INTERCHANGE_M).keys()) atStation.add(v);
  const shopLines = p.streets.filter((s) => p.shopping.some((a) => a.streetIds.includes(s.id)) && s.line.length >= 2).map((s) => s.line);
  const anchorR = END_ANCHOR_R * k;
  const prioOf = (id: number): number => {
    if (atStation.has(id)) return 0;
    for (const line of shopLines) {
      if (projectToPolyline(line, g.nodes[id]).dist <= anchorR) return 1;
    }
    return 2;
  };
  /** Does the path in from this node close TRAM_END_CLOSE on the centre within its first TRAM_END_RUN? (no ring-road hook) */
  const radial = (id: number): boolean => {
    let v = id;
    while (v !== root) {
      const e = g.edges[parent[v]];
      const u = e.a === v ? e.b : e.a;
      if (metres[id] - metres[u] > TRAM_END_RUN * kk) break;
      v = u;
    }
    return toC(id) - toC(v) >= TRAM_END_CLOSE * kk;
  };
  const candidates = (lo: number, hi: number, inwardOnly: boolean): End[] => {
    const out: End[] = [];
    for (let i = 0; i < n; i++) {
      if (!Number.isFinite(cost[i]) || i === root || !touches(i, 'main')) continue;
      const d = toC(i);
      if (d < lo || d > hi) continue;
      if (inwardOnly && !radial(i)) continue;
      out.push({ node: i, bearing: bearingOf(g.nodes[i]), prio: prioOf(i), direct: metres[i] / d });
    }
    return out.sort((a, b) => a.prio - b.prio || a.direct - b.direct || a.node - b.node);
  };

  /** Where the paths in from a and b meet (the first node of b's path that is on a's). */
  const meet = (a: number, b: number): number => {
    const onA = new Set<number>([a]);
    for (let v = a; v !== root;) { const e = g.edges[parent[v]]; v = e.a === v ? e.b : e.a; onA.add(v); }
    let v = b;
    while (!onA.has(v)) { const e = g.edges[parent[v]]; v = e.a === v ? e.b : e.a; }
    return v;
  };

  const rng = makeRng(deriveSeed(seed, 'trams'));
  const want = k >= 1 ? 3 + rng.int(0, 1) : 1 + rng.int(0, 1);
  const need = k >= 1 ? 3 : 1;

  /**
   * Up to `want` pairs of ends from the candidates, at least TRAM_APART apart (and, if `central`, meeting within
   * TRAM_CENTRE_R m x k of the centre). The ends are spread TRAM_SPREAD apart (best first, up to PAIR_POOL). The pairing
   * is searched exactly: the most pairs, then the best-ranked ends, then the most nearly opposite pairs.
   */
  const pairsFrom = (cands: End[], central: boolean): [End, End][] => {
    const chosen: End[] = [];
    for (const e of cands) {
      if (chosen.length >= PAIR_POOL) break;
      if (chosen.some((x) => adiff(x.bearing, e.bearing) < TRAM_SPREAD)) continue;
      chosen.push(e);
    }
    const m = chosen.length;
    const ok: boolean[][] = chosen.map((a, i) => chosen.map((b, j) =>
      j > i && adiff(a.bearing, b.bearing) >= TRAM_APART && (!central || toC(meet(a.node, b.node)) <= TRAM_CENTRE_R * kk)));
    let best: [number, number][] = [], bestRank = Infinity, bestOpp = -1;
    const cur: [number, number][] = [];
    const used = new Array<boolean>(m).fill(false);
    const better = (rank: number, opp: number): boolean =>
      cur.length > best.length || (cur.length === best.length && (rank < bestRank || (rank === bestRank && opp > bestOpp)));
    const search = (i: number, rank: number, opp: number): void => {
      if (better(rank, opp)) { best = cur.slice(); bestRank = rank; bestOpp = opp; }
      if (cur.length >= want) return;
      for (let a = i; a < m; a++) {
        if (used[a]) continue;
        used[a] = true;
        for (let b = a + 1; b < m; b++) {
          if (used[b] || !ok[a][b]) continue;
          used[b] = true; cur.push([a, b]);
          search(a + 1, rank + a + b, opp + adiff(chosen[a].bearing, chosen[b].bearing));
          cur.pop(); used[b] = false;
        }
        used[a] = false;
      }
    };
    search(0, 0, 0);
    return best.map(([a, b]) => [chosen[a], chosen[b]] as [End, End]);
  };

  // the strictest rules first, relaxed in turn until enough routes fit: inward-heading ends that meet near the centre,
  // in the band then the fallback band; then ends that hook; then pairs that skirt the centre
  let pairs: [End, End][] = [];
  for (const [inwardOnly, central] of [[true, true], [false, true], [false, false]]) {
    for (const lo of [TRAM_END_MIN, TRAM_END_FALLBACK]) {
      const got = pairsFrom(candidates(lo * k, TRAM_END_MAX * k, inwardOnly), central);
      if (got.length > pairs.length) pairs = got;
      if (pairs.length >= need) break;
    }
    if (pairs.length >= need) break;
  }
  if (!pairs.length) {
    // last resort: the two most distant reachable main-road nodes at least TRAM_APART apart
    const all = candidates(0, Infinity, false).sort((a, b) => toC(b.node) - toC(a.node) || a.node - b.node);
    for (let i = 0; i < all.length && !pairs.length; i++) {
      const j = all.findIndex((x) => adiff(x.bearing, all[i].bearing) >= TRAM_APART);
      if (j >= 0) pairs = [[all[i], all[j]]];
    }
  }

  /** The path from a node in to the root: [nodes, edges]. */
  const inward = (v: number): [number[], number[]] => {
    const nodes = [v], edges: number[] = [];
    while (v !== root) {
      const eid = parent[v];
      const e = g.edges[eid];
      v = e.a === v ? e.b : e.a;
      edges.push(eid); nodes.push(v);
    }
    return [nodes, edges];
  };
  return pairs.map(([A, B]) => {
    const [an, ae] = inward(A.node), [bn, be] = inward(B.node);
    // join where the two paths in meet, so the route never runs in and out along the same street
    const onB = new Map(bn.map((v, i) => [v, i]));
    const ia = an.findIndex((v) => onB.has(v)), ib = onB.get(an[ia])!;
    return {
      nodes: [...an.slice(0, ia + 1), ...bn.slice(0, ib).reverse()],
      edges: [...ae.slice(0, ia), ...be.slice(0, ib).reverse()],
    };
  });
}

/** Route colours, distinct from the rail and underground palettes. */
export const TRAM_COLOURS = ['#c2185b', '#00897b', '#6d4c41', '#5e35b1', '#9e9d24'];
/** Stops every STOP_MIN-STOP_MAX metres along the route (real metres); none within STOP_SHARE of another route's stop. */
export const STOP_MIN = 400, STOP_MAX = 600, STOP_SHARE = 60;
/** No gap shorter than this (m): where nothing fits the window, and the last stop's gap (closer, the one before is dropped). */
const STOP_LAST_MIN = 250;

/**
 * The tram routes (T1..) and their stops (t1..): stops every STOP_MIN-STOP_MAX m along each line, shared between
 * routes, named after a station within INTERCHANGE_M walk, else the street crossing at the stop, else its own street.
 */
export function planTrams(seed: number, p: Pipeline, stations: TransitStop[]): { routes: TransitRoute[]; stops: TransitStop[] } {
  const g = p.g;
  const wg = buildWalkGraph(g);
  const lines = tramLines(seed, p, stations.filter((s) => s.railNode !== undefined), wg);
  const stationAt = new Map<number, TransitStop[]>();
  for (const s of stations) { const l = stationAt.get(s.entrance); if (l) l.push(s); else stationAt.set(s.entrance, [s]); }
  const streetName = new Map(p.streets.map((s) => [s.id, s.name]));

  const stops: TransitStop[] = [];
  const stopAtNode = new Map<number, TransitStop>();
  const taken = new Set<string>();
  const routes: TransitRoute[] = [];

  /** Within STOP_SHARE of a tram stop at another node. */
  const crowded = (node: number): boolean => {
    const q = g.nodes[node];
    return stops.some((s) => s.entrance !== node && dist(s.at, q) < STOP_SHARE);
  };
  const nameFor = (node: number, arriving: number): string => {
    // a station within INTERCHANGE_M walk: the nearest (ties by id) whose name no tram stop has yet; a second stop by
    // the same station is named by its streets instead (it still interchanges)
    const near: [number, TransitStop][] = [];
    for (const [v, m] of walkFrom(wg, node, INTERCHANGE_M)) for (const s of stationAt.get(v) ?? []) near.push([m, s]);
    near.sort((a, b) => a[0] - b[0] || (a[1].id < b[1].id ? -1 : a[1].id > b[1].id ? 1 : 0));
    const free = near.find(([, s]) => !taken.has(s.name));
    if (free) return free[1].name;
    const own = g.edges[arriving]?.streetId;
    const cross = g.edgesAt(node).map((eid) => g.edges[eid]).filter((e) => e.streetId && e.streetId !== own && e.cls !== 'motorway')
      .sort((a, b) => a.id - b.id).map((e) => streetName.get(e.streetId!)).find((x) => x);
    if (cross) return cross;
    const mine = own ? streetName.get(own) : undefined;
    if (mine) return mine;
    return p.districts.find((d) => d.id === stationDistrict(g.nodes[node], p.centre, p.districts, p.districtAt))?.name ?? 'Tram stop';
  };
  const unique = (name: string, node: number): string => {
    let out = name;
    if (taken.has(out)) {
      const dn = p.districts.find((d) => d.id === stationDistrict(g.nodes[node], p.centre, p.districts, p.districtAt))?.name;
      if (dn && dn !== name) out = `${name} (${dn})`;
      for (let i = 2; taken.has(out); i++) out = `${name} ${i}`;
    }
    taken.add(out);
    return out;
  };

  lines.forEach((line, li) => {
    const id = `T${li + 1}`;
    // the track, and each line node's vertex index and distance along it
    const track: Vec2[] = [];
    const at: number[] = [], cum: number[] = [];
    let run = 0;
    line.nodes.forEach((v, i) => {
      if (i === 0) { const q = g.nodes[v]; track.push({ x: q.x, y: q.y }); at.push(0); cum.push(0); return; }
      const e = g.edges[line.edges[i - 1]];
      const pts = e.a === v ? [...e.pts].reverse() : e.pts;
      for (let j = 1; j < pts.length; j++) { run += dist(pts[j - 1], pts[j]); track.push({ x: pts[j].x, y: pts[j].y }); }
      at.push(track.length - 1); cum.push(run);
    });
    const last = line.nodes.length - 1;
    // stop positions (line node indices)
    const picks = [0];
    let cur = 0;
    while (cum[last] - cum[cur] > STOP_MAX) {
      const win: number[] = [];
      for (let j = cur + 1; j < last && cum[j] - cum[cur] <= STOP_MAX; j++) if (cum[j] - cum[cur] >= STOP_MIN && !crowded(line.nodes[j])) win.push(j);
      let next = -1;
      if (win.length) {
        const score = (j: number): number[] => [stopAtNode.has(line.nodes[j]) ? 0 : 1, g.degree(line.nodes[j]) >= 3 ? 0 : 1, Math.abs(cum[j] - cum[cur] - (STOP_MIN + STOP_MAX) / 2)];
        next = win.sort((a, b) => { const x = score(a), y = score(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2] || a - b; })[0];
      } else {
        // nothing in the window: the allowed node whose gap is nearest the window's middle, at least STOP_LAST_MIN on
        // from this stop and short of the end (past a long road stretch with no junction, however far that is)
        let bd = Infinity;
        for (let j = cur + 1; j < last; j++) {
          const gap = cum[j] - cum[cur];
          if (gap < STOP_LAST_MIN || cum[last] - cum[j] < STOP_LAST_MIN || crowded(line.nodes[j])) continue;
          const dd = Math.abs(gap - (STOP_MIN + STOP_MAX) / 2);
          if (dd < bd) { bd = dd; next = j; }
        }
      }
      if (next < 0) break;
      picks.push(next);
      cur = next;
    }
    if (cum[last] - cum[picks[picks.length - 1]] < STOP_LAST_MIN && picks.length > 1) picks.pop();
    picks.push(last);

    const stopIds: string[] = [];
    const minutes: number[] = [];
    picks.forEach((j, n) => {
      const v = line.nodes[j];
      let s = stopAtNode.get(v);
      if (!s) {
        const q = g.nodes[v];
        s = { id: `t${stops.length + 1}`, name: unique(nameFor(v, line.edges[j > 0 ? j - 1 : 0]), v), at: { x: q.x, y: q.y }, entrance: v, routeIds: [] };
        stops.push(s);
        stopAtNode.set(v, s);
      }
      if (!s.routeIds.includes(id)) s.routeIds.push(id);
      stopIds.push(s.id);
      if (n > 0) minutes.push(minutesAt(cum[j] - cum[picks[n - 1]], TRAM_KMH));
    });
    routes.push({
      id, mode: 'tram', name: `Tram ${li + 1}`, colour: TRAM_COLOURS[li % TRAM_COLOURS.length],
      stopIds, loop: false, headway: HEADWAY.tram, track, minutes,
    });
  });
  for (const s of stops) s.routeIds.sort();
  return { routes, stops };
}
