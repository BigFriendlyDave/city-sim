import { makeRng, deriveSeed } from '../core/rng';
import type { Rng } from '../core/rng';
import { dcos, dsin } from '../core/dmath';
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { quadBox, quadCentre, segDist2 } from './plotgeom';
import type { Box } from './plotgeom';
import { DENSITY, DWELLINGS_PER_SCHOOL, HUB, SPEC, TAU } from './plotspec';
import type { SInfo } from './plotspec';
import type { PlotWorld } from './plotworld';
import type { District } from '../model/types';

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
 * One station building per surface station node (underground stations have none), on the nearest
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

/** Schools (about one per 2,500 estimated dwellings) and a church in every non-business district. */
export function placeCivic(w: PlotWorld): void {
  const { ctx } = w;
  const { districtAt } = ctx;
  const byDistrict = new Map<number, SInfo[]>();
  for (const si of w.infos) {
    if (si.st.cls !== 'local' || si.line.length < 90) continue;
    const mid = si.line.at(si.line.length / 2);
    const did = districtAt(mid.x, mid.y);
    const l = byDistrict.get(did);
    if (l) l.push(si); else byDistrict.set(did, [si]);
  }
  const placeSpecial = (d: District, type: 'school' | 'church', name: string, r: Rng): boolean => {
    const list = byDistrict.get(d.id);
    if (!list || list.length === 0) return false;
    for (let k = 0; k < 80; k++) {
      const si = list[r.int(0, list.length - 1)];
      const L = si.line.length;
      const sm = r.range(30, L - 30);
      const sd: 1 | -1 = r.chance(0.5) ? 1 : -1;
      const p = si.line.at(sm);
      if (districtAt(p.x, p.y) !== d.id) continue;
      const sp = SPEC[type];
      const pw = r.range(sp.w[0], sp.w[1]), pd = r.range(sp.d[0], sp.d[1]);
      if (sm - pw / 2 < 0 || sm + pw / 2 > L) continue;
      let blocked = false;
      // corners, bridges and civic plots already on this side (whose chainage must not overlap)
      for (const f of w.forbidFor(si, sd)) if (f[0] < sm + pw / 2 && f[1] > sm - pw / 2) { blocked = true; break; }
      if (blocked) continue;
      const q = w.makeQuad(si, sm, sd, pw, pd, r.range(sp.sb[0], sp.sb[1]));
      const box = w.fits(si, q);
      if (!box) continue;
      w.commit(si, q, box, type, sd, sm - pw / 2, sm + pw / 2, d.id, name);
      return true;
    }
    return false;
  };
  for (const d of ctx.districts) {
    if (d.type === 'industrial' || d.type === 'docks' || d.type === 'business_park') continue;
    const r = makeRng(deriveSeed(w.base, `civic${d.id}`));
    const est = (d.area / 1e6) * DENSITY[d.type];
    const nSchools = Math.floor(est / DWELLINGS_PER_SCHOOL + r.next());
    for (let k = 0; k < nSchools; k++) placeSpecial(d, 'school', `${d.name} ${k === 0 ? '' : `${k + 1} `}Primary School`.replace('  ', ' '), r);
    placeSpecial(d, 'church', `${d.name} Parish Church`, r);
  }
}
