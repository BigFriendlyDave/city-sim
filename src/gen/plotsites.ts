import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { quadBox, quadCentre, segDist2 } from './plotgeom';
import type { Box } from './plotgeom';
import { ACADEMY, CHAMBERS, DENSITY, DWELLINGS_PER_SCHOOL, HOUSING, HUB, SPEC, TAU } from './plotspec';
import type { SInfo } from './plotspec';
import type { PlotWorld } from './plotworld';
import type { BuildingType, District, RoadClass } from '../model/types';

/** Inset of the hub footprint from the grid street centrelines: keeps its corners 15.5 m+ from the junctions. */
const HUB_INSET = 11.2;

function cluster(a: number[]): number[] {
  a.sort((p, q) => p - q);
  const out: { sum: number; n: number }[] = [];
  for (const v of a) {
    const last = out[out.length - 1];
    if (last && v - last.sum / last.n < 8) { last.sum += v; last.n++; } else out.push({ sum: v, n: 1 });
  }
  return out.map((o) => o.sum / o.n);
}

/**
 * The central grid block nearest the centre point becomes one merged `shopping_centre` plot, and 4-6
 * grid streets around it (its four sides plus the nearest outer lines) become shop frontage. The grid
 * blocks are read off the axis-aligned local edges in the centre district.
 */
export function placeHub(w: PlotWorld): void {
  const { ctx } = w;
  const { roads, districtAt, centre } = ctx;
  const centreD = ctx.districts.find((d) => d.type === 'centre');
  if (!centreD) return;
  const hubName = `${centreD.name} Centre`;
  const nearestStreetOfPoint = (p: Vec2): string | undefined => {
    let best = Infinity, bid: string | undefined;
    w.edgesIn({ minX: p.x - 20, minY: p.y - 20, maxX: p.x + 20, maxY: p.y + 20 }, (id) => {
      const e = roads.edges[id];
      if (e.streetId === undefined) return false;
      for (let i = 1; i < e.pts.length; i++) {
        const d2 = segDist2(p.x, p.y, e.pts[i - 1].x, e.pts[i - 1].y, e.pts[i].x, e.pts[i].y);
        if (d2 < best) { best = d2; bid = e.streetId; }
      }
      return false;
    });
    return bid;
  };

  const ca = dcos(ctx.gridAngle), sa = dsin(ctx.gridAngle);
  const U = { x: ca, y: sa }, V = { x: -sa, y: ca };
  const us: number[] = [], vs: number[] = [];
  for (const e of roads.edges) {
    if (roads.isRemoved(e.id) || e.cls !== 'local') continue;
    const a = e.pts[0], b = e.pts[e.pts.length - 1];
    const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
    if (districtAt(mx, my) !== centreD.id) continue;
    const dx = b.x - a.x, dy = b.y - a.y, l = Math.sqrt(dx * dx + dy * dy);
    if (l < 20) continue;
    const cu = (dx * U.x + dy * U.y) / l, cv = (dx * V.x + dy * V.y) / l;
    const ou = (mx - centre.x) * U.x + (my - centre.y) * U.y;
    const ov = (mx - centre.x) * V.x + (my - centre.y) * V.y;
    if (Math.abs(cu) > 0.998 && Math.abs(ov) < 700) vs.push(ov);
    else if (Math.abs(cv) > 0.998 && Math.abs(ou) < 700) us.push(ou);
  }
  const cu = cluster(us), cv = cluster(vs);
  const cands: { i: number; j: number; d: number }[] = [];
  for (let i = 0; i + 1 < cu.length; i++) {
    for (let j = 0; j + 1 < cv.length; j++) {
      const du = cu[i + 1] - cu[i], dv = cv[j + 1] - cv[j];
      if (du < 80 || du > 170 || dv < 80 || dv > 170) continue;
      const mu = (cu[i] + cu[i + 1]) / 2, mv = (cv[j] + cv[j + 1]) / 2;
      cands.push({ i, j, d: mu * mu + mv * mv });
    }
  }
  cands.sort((p, q) => p.d - q.d || p.i - q.i || p.j - q.j);
  const W2 = (u: number, v: number): Vec2 => ({ x: centre.x + U.x * u + V.x * v, y: centre.y + U.y * u + V.y * v });
  const INS = HUB_INSET;
  for (const c of cands) {
    const u0 = cu[c.i] + INS, u1 = cu[c.i + 1] - INS, v0 = cv[c.j] + INS, v1 = cv[c.j + 1] - INS;
    const q = [W2(u0, v0), W2(u1, v0), W2(u1, v1), W2(u0, v1)];
    const mid = W2((u0 + u1) / 2, (v0 + v1) / 2);
    if (districtAt(mid.x, mid.y) !== centreD.id) continue;
    const box = w.fitsFree(q);
    if (!box) continue;
    // u-direction sides sit on v-lines (constant v); v-direction sides on u-lines
    const sides: { axis: 'u' | 'v'; len: number; a: Vec2; b: Vec2 }[] = [
      { axis: 'v', len: u1 - u0, a: q[0], b: q[1] },
      { axis: 'v', len: u1 - u0, a: q[3], b: q[2] },
      { axis: 'u', len: v1 - v0, a: q[0], b: q[3] },
      { axis: 'u', len: v1 - v0, a: q[1], b: q[2] },
    ];
    const ids: string[] = [];
    let primary: { id: string; a: Vec2; b: Vec2; len: number } | null = null;
    for (const sd of sides) {
      const m = { x: (sd.a.x + sd.b.x) / 2, y: (sd.a.y + sd.b.y) / 2 };
      // step from the inset side out to the road centreline, away from the block middle
      const ax = sd.axis === 'v' ? V : U;
      const sgn = (m.x - mid.x) * ax.x + (m.y - mid.y) * ax.y < 0 ? -1 : 1;
      const sid = nearestStreetOfPoint({ x: m.x + ax.x * INS * sgn, y: m.y + ax.y * INS * sgn });
      if (!sid) continue;
      if (!ids.includes(sid)) ids.push(sid);
      if (!primary || sd.len > primary.len) primary = { id: sid, a: sd.a, b: sd.b, len: sd.len };
    }
    if (ids.length < 4 || !primary) continue;
    // two extra parallel lines, nearest first
    const extra: { off: number; pt: Vec2 }[] = [
      { off: Math.abs(cu[c.i - 1] ?? 1e9), pt: W2(cu[c.i - 1] ?? 1e9, (v0 + v1) / 2) },
      { off: Math.abs(cu[c.i + 2] ?? 1e9), pt: W2(cu[c.i + 2] ?? 1e9, (v0 + v1) / 2) },
      { off: Math.abs(cv[c.j - 1] ?? 1e9), pt: W2((u0 + u1) / 2, cv[c.j - 1] ?? 1e9) },
      { off: Math.abs(cv[c.j + 2] ?? 1e9), pt: W2((u0 + u1) / 2, cv[c.j + 2] ?? 1e9) },
    ].filter((e) => e.off < 1e8).sort((p, q) => p.off - q.off);
    for (const e of extra) {
      if (ids.length >= 6) break;
      const sid = nearestStreetOfPoint(e.pt);
      if (sid && !ids.includes(sid)) ids.push(sid);
    }
    const si = w.infoById.get(primary.id);
    if (!si) continue;
    // frontage = the bay between the two cross-street centrelines (the inset quad plus INS at each end)
    const pl = dist(primary.a, primary.b) || 1;
    const ex = ((primary.b.x - primary.a.x) / pl) * INS, ey = ((primary.b.y - primary.a.y) / pl) * INS;
    const ca0 = projectToPolyline(si.st.line, { x: primary.a.x - ex, y: primary.a.y - ey });
    const cb0 = projectToPolyline(si.st.line, { x: primary.b.x + ex, y: primary.b.y + ey });
    const side = projectToPolyline(si.st.line, quadCentre(q)).side;
    w.commit(si, q, box, 'shopping_centre', side, Math.min(ca0.s, cb0.s), Math.max(ca0.s, cb0.s), centreD.id, hubName);
    w.areaMeta.set('hub', { kind: 'hub', district: centreD.id, streets: ids.slice(0, 6), name: hubName });
    w.areaPlots.set('hub', 1);
    for (const sid of ids.slice(0, 6)) {
      const s2 = w.infoById.get(sid);
      if (s2) s2.over.push({ a: 0, b: s2.line.length, profile: HUB, area: 'hub', district: centreD.id });
    }
    break;
  }
}

/**
 * One station building per surface station node (the entrances stage builds the underground ones), on the nearest
 * street frontage within 72 m when there is one. Most stations sit off the road net, so otherwise a free-standing building goes 24-70 m from
 * the node, attached to the nearest street for its address.
 */
export function placeStations(w: PlotWorld): void {
  const { ctx } = w;
  const { roads, districtAt } = ctx;
  const sp = SPEC.station;
  const sw = (sp.w[0] + sp.w[1]) / 2, sdp = (sp.d[0] + sp.d[1]) / 2;
  for (const n of ctx.rail.nodes) {
    if (!n.station || n.station.underground) continue; // underground: a street entrance only (transfers)
    const near = new Set<string>();
    w.edgesIn({ minX: n.x - 90, minY: n.y - 90, maxX: n.x + 90, maxY: n.y + 90 }, (id) => {
      const e = roads.edges[id];
      if (e.streetId !== undefined && !e.bridge) near.add(e.streetId);
      return false;
    });
    let best: { si: SInfo; q: Vec2[]; box: Box; sd: 1 | -1; s0: number; s1: number; d: number } | null = null;
    for (const sid of [...near].sort()) {
      const si = w.infoById.get(sid);
      if (!si) continue;
      const pr = projectToPolyline(si.st.line, n);
      if (pr.dist > 75) continue;
      for (let off = -48; off <= 48; off += 6) {
        for (const sd of [1, -1] as const) {
          const sm = pr.s + off;
          if (sm < 4 || sm > si.line.length - 4) continue;
          const q = w.makeQuad(si, sm, sd, sw, sdp, sp.sb[0]);
          const dn = dist(quadCentre(q), n);
          if (dn > 72 || (best && dn >= best.d)) continue;
          const box = w.fits(si, q);
          if (box) best = { si, q, box, sd, s0: sm - sw / 2, s1: sm + sw / 2, d: dn };
        }
      }
    }
    if (best) {
      const c = quadCentre(best.q);
      w.commit(best.si, best.q, best.box, 'station', best.sd, best.s0, best.s1, districtAt(c.x, c.y), n.station.name);
      continue;
    }
    let nearest: { si: SInfo; s: number; side: 1 | -1; d: number } | null = null;
    for (const si of w.infos) {
      const pr = projectToPolyline(si.st.line, n);
      if (!nearest || pr.dist < nearest.d) nearest = { si, s: pr.s, side: pr.side, d: pr.dist };
    }
    if (!nearest) continue;
    let done = false;
    for (let r = 24; r <= 70 && !done; r += 6) {
      for (let k = 0; k < 12 && !done; k++) {
        const a = (k * TAU) / 12;
        const cx = n.x + dcos(a) * r, cy = n.y + dsin(a) * r;
        const q = [{ x: cx - sw / 2, y: cy - sdp / 2 }, { x: cx + sw / 2, y: cy - sdp / 2 }, { x: cx + sw / 2, y: cy + sdp / 2 }, { x: cx - sw / 2, y: cy + sdp / 2 }];
        if (districtAt(cx, cy) < 0) continue;
        const box = w.fitsFree(q);
        if (!box) continue;
        w.commit(nearest.si, q, box, 'station', nearest.side, Math.max(0, nearest.s - sw / 2), nearest.s + sw / 2, districtAt(cx, cy), n.station.name);
        done = true;
      }
    }
  }
}

interface Dims { w: readonly [number, number]; d: readonly [number, number]; sb: readonly [number, number] }
interface PlaceOpts {
  type: BuildingType;
  name: string;
  /** Street classes to try, in order. */
  cls: RoadClass[];
  dims?: Dims;
  /** The building's centre-line point on the street must satisfy this. */
  near?: (p: Vec2) => boolean;
  tries?: number;
  /** Some footprint corner (the front) must be within this distance (m) of the street line (a big building on a bend can stand off it). */
  reach?: number;
}

/** Streets of at least 90 m by class and district (by the street's middle), and a placer that puts one named building on them. */
function makePlacer(w: PlotWorld): (d: District, o: PlaceOpts, r: Rng) => boolean {
  const { districtAt } = w.ctx;
  const byClass = new Map<RoadClass, Map<number, SInfo[]>>();
  for (const si of w.infos) {
    if (si.line.length < 90) continue;
    const mid = si.line.at(si.line.length / 2);
    const did = districtAt(mid.x, mid.y);
    let m = byClass.get(si.st.cls);
    if (!m) { m = new Map(); byClass.set(si.st.cls, m); }
    const l = m.get(did);
    if (l) l.push(si); else m.set(did, [si]);
  }
  return (d, o, r) => {
    for (const cls of o.cls) {
      const list = byClass.get(cls)?.get(d.id);
      if (!list || list.length === 0) continue;
      const sp = o.dims ?? SPEC[o.type];
      for (let k = 0; k < (o.tries ?? 80); k++) {
        const si = list[r.int(0, list.length - 1)];
        const L = si.line.length;
        let sm = r.range(30, L - 30);
        if (o.near) {
          // pick among chainages whose point is acceptable
          const ok: number[] = [];
          for (let t = 30; t <= L - 30; t += 40) if (o.near(si.line.at(t))) ok.push(t);
          if (ok.length === 0) continue;
          sm = Math.min(L - 30, Math.max(30, ok[r.int(0, ok.length - 1)] + r.range(-20, 20)));
        }
        const sd: 1 | -1 = r.chance(0.5) ? 1 : -1;
        const p = si.line.at(sm);
        if (districtAt(p.x, p.y) !== d.id) continue;
        const pw = r.range(sp.w[0], sp.w[1]), pd = r.range(sp.d[0], sp.d[1]);
        if (sm - pw / 2 < 0 || sm + pw / 2 > L) continue;
        let blocked = false;
        // corners, bridges and civic plots already on this side (whose chainage must not overlap)
        for (const f of w.forbidFor(si, sd)) if (f[0] < sm + pw / 2 && f[1] > sm - pw / 2) { blocked = true; break; }
        if (blocked) continue;
        const q = w.makeQuad(si, sm, sd, pw, pd, r.range(sp.sb[0], sp.sb[1]));
        if (o.reach !== undefined && q.every((c) => projectToPolyline(si.st.line, c).dist > o.reach!)) continue;
        const box = w.fits(si, q);
        if (!box) continue;
        w.commit(si, q, box, o.type, sd, sm - pw / 2, sm + pw / 2, d.id, o.name);
        return true;
      }
    }
    return false;
  };
}

/** Schools (about one per 2,500 estimated dwellings) and a church in every non-business district. */
export function placeCivic(w: PlotWorld): void {
  const { ctx } = w;
  const place = makePlacer(w);
  for (const d of ctx.districts) {
    if (d.type === 'industrial' || d.type === 'docks' || d.type === 'business_park') continue;
    const r = makeRng(deriveSeed(w.base, `civic${d.id}`));
    const est = (d.area / 1e6) * DENSITY[d.type];
    const nSchools = Math.floor(est / DWELLINGS_PER_SCHOOL + r.next());
    for (let k = 0; k < nSchools; k++) place(d, { type: 'school', name: `${d.name} ${k === 0 ? '' : `${k + 1} `}Primary School`.replace('  ', ' '), cls: ['local'] }, r);
    place(d, { type: 'church', name: `${d.name} Parish Church`, cls: ['local'] }, r);
  }
}

/** The front of a large employer is within this distance (m) of its street. */
const EMPLOYER_REACH = 14;
/** Rail depots stay within this distance (m) of a rail node, so within 300 m of a rail edge. */
const DEPOT_RAIL_M = 230;
/** City Chambers' street point stays within this distance (m) of the centre (the plot centre is within 1500 m). */
const CHAMBERS_M = 1200;

/**
 * Large employers: hospitals, council offices (one of them City Chambers by the centre), police and fire stations,
 * bus and rail depots, and one secondary school (an Academy) per four primaries. Counts scale with the map size; a
 * kind that finds no room in its preferred districts tries the others, so placement never throws (the count may be lower).
 */
export function placeEmployers(w: PlotWorld): void {
  const { ctx } = w;
  const k = ctx.size / 15000;
  const r = makeRng(deriveSeed(w.base, 'employers'));
  const placeAt = makePlacer(w);
  const place = (d: District, o: PlaceOpts, rr: Rng): boolean => placeAt(d, { reach: EMPLOYER_REACH, ...o }, rr);
  const all = ctx.districts;
  const homes = all.filter((d) => HOUSING.has(d.type) || d.type === 'centre');
  const works = all.filter((d) => d.type === 'industrial' || d.type === 'docks' || d.type === 'business_park');
  const used = new Map<string, number>();
  /** Try the preferred districts (least used for this kind first, ties shuffled), then the rest. */
  const placeKind = (kind: string, prefer: District[], make: (d: District, n: number) => PlaceOpts): boolean => {
    const rest = all.filter((d) => !prefer.includes(d));
    for (const group of [prefer, rest]) {
      const order = group.map((d) => ({ d, n: used.get(`${kind}${d.id}`) ?? 0, t: r.next() }));
      order.sort((a, b) => a.n - b.n || a.t - b.t || a.d.id - b.d.id);
      for (const o of order) {
        if (place(o.d, make(o.d, o.n), r)) { used.set(`${kind}${o.d.id}`, o.n + 1); return true; }
      }
    }
    return false;
  };
  const withN = (d: District, n: number, suffix: string): string => `${d.name} ${n === 0 ? '' : `${n + 1} `}${suffix}`.replace('  ', ' ');

  // City Chambers: by the centre
  const centre = ctx.centre;
  const nearCentre = (p: Vec2): boolean => dist(p, centre) <= CHAMBERS_M;
  const centreD = all.filter((d) => d.type === 'centre');
  const chambers = (d: District): PlaceOpts => ({ type: 'council', name: 'City Chambers', cls: ['local', 'main'], dims: CHAMBERS, near: nearCentre, tries: 200 });
  placeKind('chambers', centreD.length ? centreD : homes, chambers);

  const nHospitals = k * k >= 0.5 ? 2 : 1;
  for (let i = 0; i < nHospitals; i++) {
    placeKind('hospital', homes, (d, n) => ({
      type: 'hospital', cls: ['local', 'main'],
      name: i === 0 && k >= 1 && ctx.cityName ? `${ctx.cityName} Royal Infirmary` : withN(d, n, 'Hospital'),
    }));
  }
  const nCouncil = Math.max(0, Math.round(all.length / 8));
  for (let i = 0; i < nCouncil; i++) placeKind('council', homes, (d, n) => ({ type: 'council', cls: ['local', 'main'], name: withN(d, n, 'Council Office') }));
  const nPolice = Math.max(1, Math.round(all.length / 5));
  for (let i = 0; i < nPolice; i++) placeKind('police', homes, (d, n) => ({ type: 'police', cls: ['local', 'main'], name: withN(d, n, 'Police Station') }));
  const nFire = Math.max(1, Math.round(2.5 * k));
  for (let i = 0; i < nFire; i++) placeKind('fire', homes, (d, n) => ({ type: 'fire_station', cls: ['main'], name: withN(d, n, 'Fire Station') }));
  const nBus = Math.max(1, Math.round(2 * k));
  for (let i = 0; i < nBus; i++) placeKind('bus', works, (d, n) => ({ type: 'bus_depot', cls: ['main'], name: withN(d, n, 'Bus Depot') }));
  const nearRail = (p: Vec2): boolean => {
    for (const n of ctx.rail.nodes) if (dist(p, n) <= DEPOT_RAIL_M) return true;
    return false;
  };
  const nRail = Math.max(1, Math.round(1.5 * k));
  for (let i = 0; i < nRail; i++) {
    placeKind('rail', works, (d, n) => ({ type: 'rail_depot', cls: ['local', 'main'], name: withN(d, n, 'Rail Depot'), near: nearRail, tries: 120 }));
  }

  let primaries = 0;
  for (const p of w.plots) if (p.type === 'school') primaries++;
  const nAcademies = Math.max(1, Math.round(primaries / 4));
  for (let i = 0; i < nAcademies; i++) {
    placeKind('academy', homes, (d, n) => ({ type: 'school', cls: ['local'], dims: ACADEMY, name: withN(d, n, 'Academy') }));
  }
}
