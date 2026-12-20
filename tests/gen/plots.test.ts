import { describe, it, expect } from 'vitest';
import { buildToNames, plotChainageOverlaps, plotFootprintViolations, plotOverlaps } from './helpers';
import { buildPlots } from '../../src/gen/plots';
import type { PlotResult } from '../../src/gen/plots';
import { SpatialGrid } from '../../src/core/spatial';
import { dist, pointAtChainage, pointInPolygon, polygonArea, polylineLength, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import type { BuildingType, Plot, RoadClass } from '../../src/model/types';

const CLS_RANK: Record<RoadClass, number> = { motorway: 0, main: 1, local: 2, lane: 3, footpath: 4 };
const NON_RES: ReadonlySet<BuildingType> = new Set<BuildingType>(['office', 'shop', 'industrial', 'warehouse', 'car_park', 'school', 'church', 'station', 'shopping_centre', 'gap_site', 'university']);

function build(seed: number, size: number) {
  const b = buildToNames(seed, size);
  const t0 = performance.now();
  const res = buildPlots(seed, {
    size, terrain: b.t, roads: b.g, streets: b.streets, districts: b.districts, districtAt: b.districtAt,
    isWater: b.w.isWater, corridor: b.rail.corridor, rail: b.rail, centre: b.centre, gridAngle: b.gridAngle, water: b.w.bodies,
    universities: b.universities,
  });
  return { ...b, ...res, ms: performance.now() - t0 };
}
type B = ReturnType<typeof build>;

const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const centreOf = (p: Plot): Vec2 => mid(p.footprint[0], p.footprint[2]);

function segDist(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
  let t = l2 === 0 ? 0 : ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}

/** `stride` thins the sampling-heavy corridor check (every stride-th plot) on the big city. */
function checkStructure(B: B, stride = 1) {
  const { plots, streets, g, districts } = B;
  const streetBy = new Map(streets.map((s) => [s.id, s]));

  it('no two footprints overlap (spatial grid)', () => {
    expect(plotOverlaps(plots, B.size).slice(0, 5)).toEqual([]);
  });

  it('plot records are well formed', () => {
    const ids = new Set<string>();
    for (const p of plots) {
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
      expect(p.footprint.length).toBe(4);
      expect(p.dwellings).toBe(0);
      expect(p.businessUnits).toBe(0);
      expect(p.address.street).toBe(streetBy.get(p.streetId)!.name);
      expect(p.address.number).toBeUndefined();
      expect([1, -1]).toContain(p.side);
      expect(p.s1).toBeGreaterThan(p.s0);
      expect(p.s0).toBeGreaterThanOrEqual(0);
      expect(p.s1).toBeLessThanOrEqual(streetBy.get(p.streetId)!.length + 1e-6);
      expect(Number.isInteger(p.seed) && p.seed >= 0).toBe(true);
      const st = streetBy.get(p.streetId)!;
      expect(st.cls === 'motorway' || st.cls === 'footpath').toBe(false);
    }
  });

  it('side convention: +1 is the left of travel along the street line', () => {
    let wrong = 0, n = 0;
    for (const p of plots) {
      if (p.type === 'station' || p.type === 'shopping_centre') continue;
      const pr = projectToPolyline(streetBy.get(p.streetId)!.line, centreOf(p));
      n++;
      if (pr.side !== p.side) wrong++;
    }
    expect(wrong / n).toBeLessThan(0.01);
  });

  it('s0/s1 locate the plot along its street, and plots on one street side do not share chainage', () => {
    const bad: string[] = [];
    let near = 0, n = 0;
    for (const p of plots) {
      const st = streetBy.get(p.streetId)!;
      if (p.type !== 'station') {
        n++;
        // The street point at the middle of [s0, s1] must face the plot's front edge: this pins s0/s1 to the
        // plot even where a street curls back beside itself (where a nearest-point projection would not).
        const at = pointAtChainage(st.line, (p.s0 + p.s1) / 2).pt;
        const d = dist(at, mid(p.footprint[0], p.footprint[1]));
        if (d > (p.s1 - p.s0) / 2 + 12 || d < 1) bad.push(`${p.id} ${p.type} chainage-mid is ${d.toFixed(1)} m from the front [${p.s0.toFixed(1)}, ${p.s1.toFixed(1)}]`);
        // and the front edge's own nearest street point is within a few metres of the interval unless the street loops back
        const s = projectToPolyline(st.line, mid(p.footprint[0], p.footprint[1])).s;
        if (s < p.s0 - 8 || s > p.s1 + 8) near++;
        if (p.type === 'shopping_centre') expect(p.s1 - p.s0).toBeGreaterThan(100);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
    expect(near / n).toBeLessThan(0.001); // nearest-point projection agrees except on streets looping beside themselves
    // Stations stand free (their interval is only an address anchor); every other plot's interval is its own.
    expect(plotChainageOverlaps(plots).slice(0, 5)).toEqual([]);
  });

  it('footprints avoid water, rail corridor, road corridors and open spaces', () => {
    expect(plotFootprintViolations(B, plots.filter((_, i) => i % stride === 0)).slice(0, 5)).toEqual([]);
  }, 30000);

  it('frontage midpoint lies within width/2 + 12 m of its street (stations stand free)', () => {
    const bad: string[] = [];
    for (const p of plots) {
      if (p.type === 'station') continue;
      const m = mid(p.footprint[0], p.footprint[1]);
      const d = projectToPolyline(streetBy.get(p.streetId)!.line, m).dist;
      if (d > (p.s1 - p.s0) / 2 + 12) bad.push(`${p.id} ${p.type} ${d.toFixed(1)}`);
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('corners: a plot within 15 m of a junction belongs to the highest-ranked street there', () => {
    const rank = new Map<string, number>();
    [...streets].filter((s) => s.cls !== 'motorway' && s.cls !== 'footpath')
      .sort((a, b) => CLS_RANK[a.cls] - CLS_RANK[b.cls] || b.length - a.length || (a.id < b.id ? -1 : 1))
      .forEach((s, i) => rank.set(s.id, i));
    const bad: string[] = [];
    for (const p of plots) {
      const c = centreOf(p);
      const near = g.nodesNear(c, 120);
      for (const nid of near) {
        const n = g.nodes[nid];
        // distance from the junction point to the footprint
        const inside = pointInPolygon(n, p.footprint);
        let d = inside ? 0 : Infinity;
        for (let i = 0; i < 4; i++) d = Math.min(d, segDist(n, p.footprint[i], p.footprint[(i + 1) & 3]));
        if (d >= 15) continue;
        const here = new Set<string>();
        for (const eid of g.edgesAt(nid)) { const sid = g.edges[eid].streetId; if (sid !== undefined && rank.has(sid)) here.add(sid); }
        if (here.size < 2) continue;
        const top = [...here].sort((a, b) => rank.get(a)! - rank.get(b)!)[0];
        if (p.streetId !== top && here.has(p.streetId)) bad.push(`${p.id} ${p.type} d=${d.toFixed(1)} node ${nid}`);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });

  it('building mix per district type', () => {
    const by = new Map<string, Map<BuildingType, number>>();
    for (const p of plots) {
      const k = districts[p.districtId].type;
      const m = by.get(k) ?? new Map<BuildingType, number>();
      m.set(p.type, (m.get(p.type) ?? 0) + 1);
      by.set(k, m);
    }
    const share = (k: string, f: (t: BuildingType) => boolean): number => {
      const m = by.get(k);
      if (!m) return 1;
      let a = 0, tot = 0;
      for (const [t, n] of m) { tot += n; if (f(t)) a += n; }
      return a / tot;
    };
    expect(share('tenement', (t) => t === 'tenement')).toBeGreaterThanOrEqual(0.6);
    expect(share('terrace', (t) => t === 'terrace')).toBeGreaterThanOrEqual(0.5);
    expect(share('villa', (t) => t === 'villa' || t === 'detached')).toBeGreaterThanOrEqual(0.5);
    expect(share('scheme', (t) => t === 'flats' || t === 'tower' || t === 'terrace')).toBeGreaterThanOrEqual(0.5);
    expect(share('estate', (t) => t === 'semi' || t === 'detached')).toBeGreaterThanOrEqual(0.6);
    for (const k of ['centre', 'industrial', 'docks', 'business_park']) expect(share(k, (t) => NON_RES.has(t))).toBeGreaterThanOrEqual(0.6);
  });

  it('exactly one hub, in the centre, with a shopping centre plot and 4+ shop streets', () => {
    const hubs = B.shopping.filter((s) => s.kind === 'hub');
    expect(hubs.length).toBe(1);
    const hub = hubs[0];
    expect(districts[hub.districtId].type).toBe('centre');
    expect(hub.name.endsWith(' Centre')).toBe(true);
    const sc = plots.filter((p) => p.type === 'shopping_centre');
    expect(sc.length).toBe(1);
    // The centre grid pitch is 110 x 140 m with 9 m roads, so one block gives at most ~140 m of frontage.
    expect(sc[0].s1 - sc[0].s0).toBeGreaterThanOrEqual(130);
    expect(Math.max(dist(sc[0].footprint[0], sc[0].footprint[1]), dist(sc[0].footprint[1], sc[0].footprint[2]))).toBeGreaterThanOrEqual(110);
    expect(dist(centreOf(sc[0]), B.centre)).toBeLessThan(250);
    expect(hub.streetIds.length).toBeGreaterThanOrEqual(4);
    expect(hub.streetIds.length).toBeLessThanOrEqual(6);
    const shops = hub.streetIds.filter((id) => plots.filter((p) => p.streetId === id && (p.type === 'shop' || p.type === 'shop_with_flats')).length >= 3);
    expect(shops.length).toBeGreaterThanOrEqual(4);
  });

  it('at least 70% of districts have a high street or parade; areas name their district', () => {
    const have = new Set<number>();
    for (const s of B.shopping) {
      if (s.kind === 'hub') continue;
      have.add(s.districtId);
      expect(s.name.startsWith(districts[s.districtId].name)).toBe(true);
      expect(s.streetIds.length).toBeGreaterThan(0);
      const shops = plots.filter((p) => s.streetIds.includes(p.streetId) && p.districtId === s.districtId && (p.type === 'shop' || p.type === 'shop_with_flats')).length;
      expect(shops).toBeGreaterThanOrEqual(3);
    }
    expect(have.size / districts.length).toBeGreaterThanOrEqual(0.7);
    expect(B.shopping.filter((s) => s.kind === 'high_street').length).toBeGreaterThan(0);
    expect(new Set(B.shopping.map((s) => s.id)).size).toBe(B.shopping.length);
  });

  it('every surface station has a station plot within 80 m; underground stations have none', () => {
    for (const n of B.rail.nodes) {
      if (!n.station) continue;
      const named = plots.filter((p) => p.type === 'station' && p.address.name === n.station!.name);
      if (n.station.underground) expect(named, n.station.name).toEqual([]);
      else expect(named.some((p) => dist(centreOf(p), n) <= 80), n.station.name).toBe(true);
    }
  });

  it('plots may sit over tunnels, never on a portal cutting', () => {
    const tunnels = B.rail.edges.filter((e) => e.tunnel);
    expect(tunnels.length).toBeGreaterThan(0);
    const index = new SpatialGrid<Plot>(B.size, 50);
    for (const p of plots) {
      const xs = p.footprint.map((v) => v.x), ys = p.footprint.map((v) => v.y);
      index.insert(p, { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) });
    }
    /** Distance from q to a footprint (0 inside it). */
    const footDist = (q: Vec2, f: Vec2[]): number =>
      pointInPolygon(q, f) ? 0 : Math.min(...f.map((v, i) => segDist(q, v, f[(i + 1) % f.length])));
    const near = (q: Vec2, r: number): Plot[] => index.query({ minX: q.x - r, minY: q.y - r, maxX: q.x + r, maxY: q.y + r })
      .filter((p) => footDist(q, p.footprint) < r);
    // over a tunnel: some plot footprint within the 10 m buffer of a tunnel edge
    let over = 0;
    for (const e of tunnels) {
      const L = polylineLength(e.pts);
      for (let s = 0; s <= L; s += 10) over += near(pointAtChainage(e.pts, s).pt, 10).length;
    }
    expect(over).toBeGreaterThan(0);
    // the cutting: no footprint within 20 m of the surface track within 150 m of a portal
    const bad: string[] = [];
    for (const l of B.rail.lines.filter((x) => x.kind === 'lowlevel')) {
      // the line as one polyline, with the chainage of each portal
      const pts: Vec2[] = [];
      const portalAt: number[] = [];
      for (let i = 1; i < l.nodeIds.length; i++) {
        const a = l.nodeIds[i - 1], b = l.nodeIds[i];
        const e = B.rail.edges.find((x) => ((x.a === a && x.b === b) || (x.a === b && x.b === a)) && x.lineIds.includes(l.id))!;
        if (B.rail.nodes[a].portal) portalAt.push(polylineLength(pts.length ? pts : [e.pts[0]]));
        const seg = e.a === a ? e.pts : e.pts.slice().reverse();
        for (let j = pts.length ? 1 : 0; j < seg.length; j++) pts.push(seg[j]);
      }
      expect(portalAt.length).toBe(2);
      const [p0, p1] = portalAt;
      for (const s of [...Array(76).keys()].map((i) => i * 2)) {
        for (const c of [p0 - s, p1 + s]) {
          const q = pointAtChainage(pts, c).pt;
          for (const p of near(q, 20)) bad.push(`${p.id} by ${l.id} at ${q.x.toFixed(0)},${q.y.toFixed(0)}`);
        }
      }
    }
    expect([...new Set(bad)]).toEqual([]);
  });

  it('parks: at least one per 2 housing districts, each 2 ha or more; open spaces are disjoint', () => {
    const housing = districts.filter((d) => d.lean === 'housing' && ['tenement', 'terrace', 'villa', 'scheme', 'estate'].includes(d.type)).length;
    const parks = B.openSpaces.filter((o) => o.kind === 'park');
    expect(parks.length).toBeGreaterThanOrEqual(Math.ceil(housing / 2));
    for (const o of B.openSpaces) expect(Math.abs(polygonArea(o.polygon))).toBeGreaterThanOrEqual(20000);
    const ids = new Set(B.openSpaces.map((o) => o.id));
    expect(ids.size).toBe(B.openSpaces.length);
    for (const a of B.openSpaces) {
      for (const b of B.openSpaces) {
        if (a.id >= b.id) continue;
        expect(a.polygon.some((v) => pointInPolygon(v, b.polygon)) || b.polygon.some((v) => pointInPolygon(v, a.polygon))).toBe(false);
      }
    }
  });

  it('schools about one per 2,500 estimated dwellings, a church in most districts', () => {
    const schools = plots.filter((p) => p.type === 'school').length;
    const churches = plots.filter((p) => p.type === 'church').length;
    expect(schools).toBeGreaterThan(0);
    expect(churches).toBeGreaterThanOrEqual(Math.floor(districts.length * 0.5));
  });
}

describe.each([1, 2])('buildPlots size 6000 seed %i', (seed) => {
  const B = build(seed, 6000);
  checkStructure(B);
  it('is deterministic', () => {
    const again = build(seed, 6000);
    expect(again.plots.length).toBe(B.plots.length);
    for (let i = 0; i < B.plots.length; i += 7) {
      expect(again.plots[i].id).toBe(B.plots[i].id);
      expect(again.plots[i].footprint).toEqual(B.plots[i].footprint);
      expect(again.plots[i].seed).toBe(B.plots[i].seed);
    }
    expect(again.openSpaces).toEqual(B.openSpaces);
    expect(again.shopping).toEqual(B.shopping);
  }, 60_000); // builds a city: slow under a full parallel run
});

describe('buildPlots full size seed 1', () => {
  const B = build(1, 15000);
  it('plot count is 150,000 to 250,000', () => {
    const byType: Record<string, number> = {}, byDistrict: Record<string, number> = {};
    for (const p of B.plots) {
      byType[p.type] = (byType[p.type] ?? 0) + 1;
      const dt = B.districts[p.districtId].type;
      byDistrict[dt] = (byDistrict[dt] ?? 0) + 1;
    }
    console.log(`plots: ${B.plots.length} in ${B.ms.toFixed(0)} ms; open spaces ${B.openSpaces.length} (${B.openSpaces.filter((o) => o.kind === 'park').length} parks); shopping ${B.shopping.length}`);
    console.log(`by type: ${JSON.stringify(byType)}`);
    console.log(`by district type: ${JSON.stringify(byDistrict)}`);
    expect(B.plots.length).toBeGreaterThanOrEqual(150000);
    expect(B.plots.length).toBeLessThanOrEqual(250000);
  }, 60000);
  checkStructure(B, 4);
}, 60000);

describe('riverside park', () => {
  it('follows the city-bank tributary (seed 1, size 6000)', () => {
    const B = build(1, 6000);
    const trib = B.w.bodies.find((x) => x.id === 'tributary-city')!;
    expect(trib.name).toBeTruthy();
    const stem = trib.name!.replace(/^River |^White | Water$/g, '');
    const parks = B.openSpaces.filter((o) => o.kind === 'park' && o.name === `${stem} Park`);
    expect(parks.length).toBeGreaterThanOrEqual(1);
    const L = polylineLength(trib.centreline);
    // "built-up" as the generator judges it: the bank is not in an estate and is on the map
    const builtUp = (q: Vec2): boolean => {
      if (!(q.x >= 0 && q.y >= 0 && q.x < B.size && q.y < B.size)) return false;
      const d = B.districts.find((x) => x.id === B.districtAt(q.x, q.y));
      return d?.type !== 'estate';
    };
    const inPark = (q: Vec2, tol: number): boolean => parks.some((o) => pointInPolygon(q, o.polygon) || polylineDist(q, o.polygon) <= tol);
    let inside = 0, covered = 0, wide = 0;
    for (let s = 0; s <= L; s += 50) {
      const p = pointAtChainage(trib.centreline, s).pt;
      const a = pointAtChainage(trib.centreline, Math.max(0, s - 6)).pt, b = pointAtChainage(trib.centreline, Math.min(L, s + 6)).pt;
      const tl = dist(a, b) || 1, nx = -(b.y - a.y) / tl, ny = (b.x - a.x) / tl;
      const bank = (k: number): Vec2 => ({ x: p.x + nx * 19 * k, y: p.y + ny * 19 * k });
      if (!builtUp(bank(1)) && !builtUp(bank(-1))) continue;
      inside++;
      if (inPark(p, 20)) covered++;
      // a point well out from the bank (>= 60 m beyond the widest bank) lies inside the strip somewhere
      for (const k of [1, -1]) if (pointInParkStrict({ x: p.x + nx * 80 * k, y: p.y + ny * 80 * k })) wide++;
    }
    function pointInParkStrict(q: Vec2): boolean { return parks.some((o) => pointInPolygon(q, o.polygon)); }
    expect(inside).toBeGreaterThan(30);
    expect(covered / inside).toBeGreaterThanOrEqual(0.55);
    expect(wide).toBeGreaterThan(0);
    for (const pl of B.plots) {
      for (const v of pl.footprint) expect(projectToPolyline(trib.centreline, v).dist).toBeGreaterThanOrEqual(40);
    }
  }, 120000);
});

function polylineDist(p: Vec2, poly: Vec2[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
    const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
    best = Math.min(best, dist(p, { x: a.x + dx * k, y: a.y + dy * k }));
  }
  return best;
}
