import { makeRng, deriveSeed } from '../core/rng';
import { dist, projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { cloneQuad, mergeIntervals } from './plotgeom';
import type { Box } from './plotgeom';
import {
  HIGH_STREET, HOUSING, MAX_GAP, MIN_GAP, PARADE, SPEC, profileFor,
} from './plotspec';
import type { Profile, SInfo } from './plotspec';
import type { PlotWorld } from './plotworld';
import type { BuildingType, DistrictType, ShoppingArea } from '../model/types';

/** Never skip more than this (m) past a plot of another street: a shallower type may still fit sooner. */
const FOREIGN_STEP_MAX = 16;

/** How far along the quad's frontage direction (from its start corner) the other footprint reaches. */
function tangentExtent(q: Vec2[], other: Vec2[]): number {
  const l = dist(q[0], q[1]) || 1;
  const tx = (q[1].x - q[0].x) / l, ty = (q[1].y - q[0].y) / l;
  let m = -Infinity;
  for (const p of other) m = Math.max(m, (p.x - q[0].x) * tx + (p.y - q[0].y) * ty);
  return m;
}

const sideIndex = (si: SInfo, sd: 1 | -1): number => si.order * 2 + (sd === 1 ? 0 : 1);

/**
 * One high street or parade per district except the centre: the 400-900 m stretch (shorter in
 * business districts) of the run of main-road frontage nearest the district centroid, falling back
 * to a local street. Its frontage then draws from the shop profile.
 */
export function planHighStreets(w: PlotWorld): void {
  const { ctx } = w;
  const { size, districtAt } = ctx;
  const W = Math.ceil(size / 50);
  interface Run { si: SInfo; a: number; b: number }
  const runs = new Map<number, Run[]>();
  for (const si of w.infos) {
    const L = si.line.length;
    let cur = -2, start = 0;
    const flush = (end: number): void => {
      if (cur >= 0 && end - start >= 120) {
        const l = runs.get(cur);
        const r: Run = { si, a: start, b: end };
        if (l) l.push(r); else runs.set(cur, [r]);
      }
    };
    for (let s = 0; s <= L; s += 10) {
      const p = si.line.at(s);
      const did = districtAt(p.x, p.y);
      if (did !== cur) { flush(s - 10 < start ? start : s - 10); cur = did; start = s; }
    }
    flush(L);
  }
  for (const d of ctx.districts) {
    if (d.type === 'centre') continue;
    const list = runs.get(d.id);
    if (!list) continue;
    let cx = 0, cy = 0;
    for (const c of d.cells) { cx += ((c % W) + 0.5) * 50; cy += (Math.floor(c / W) + 0.5) * 50; }
    const cen = { x: cx / d.cells.length, y: cy / d.cells.length };
    const business = !HOUSING.has(d.type);
    const score = (r: Run): number => {
      const m = r.si.line.at((r.a + r.b) / 2);
      const main = r.si.st.cls === 'main' ? 1 : 0;
      return dist(m, cen) - (main && !business ? 2000 : 0) - Math.min(r.b - r.a, 600) * 0.5;
    };
    // total order: score, then street id, then where the run starts
    const sorted = list.filter((r) => r.si.st.cls === 'main' || r.si.st.cls === 'local')
      .sort((p, q) => score(p) - score(q) || (p.si.st.id < q.si.st.id ? -1 : p.si.st.id > q.si.st.id ? 1 : 0) || p.a - q.a);
    const r0 = sorted[0];
    if (!r0) continue;
    const rr = makeRng(deriveSeed(w.base, `hs${d.id}`));
    const want = business ? rr.range(120, 250) : rr.range(400, 900);
    const len = Math.min(want, r0.b - r0.a);
    const pr = projectToPolyline(r0.si.st.line, cen);
    const mid = Math.min(Math.max(pr.s, r0.a + len / 2), r0.b - len / 2);
    const isHigh = r0.si.st.cls === 'main' && len >= 400 && !business;
    const key = `hs${d.id}`;
    r0.si.over.push({ a: mid - len / 2, b: mid + len / 2, profile: business ? PARADE : HIGH_STREET, area: key, district: d.id });
    w.areaMeta.set(key, {
      kind: isHigh ? 'high_street' : 'parade', district: d.id, streets: [r0.si.st.id],
      name: isHigh ? `${d.name} High Street` : `${d.name} Parade`,
    });
  }
}

/**
 * Frontage walk, streets in importance order, both sides: draw a type from the district profile
 * (hub and high-street stretches override it), place a quad of that type's size at the setback, and
 * on collision advance. A collision with a neighbouring plot on the same side steps straight past
 * that plot; other rejections advance 2 m. Returns each street side's placed [s0, s1] intervals.
 */
export function walkFrontage(w: PlotWorld): [number, number][][] {
  const { ctx, rng } = w;
  const { districtAt } = ctx;
  const placed: [number, number][][] = w.infos.map(() => []).concat(w.infos.map(() => []));
  const tmpQuad: Vec2[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  const tmpBox: Box = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const sp: Vec2 = { x: 0, y: 0 };
  for (const si of w.infos) {
    const L = si.line.length;
    const isMain = si.st.cls === 'main';
    for (const sd of [1, -1] as const) {
      const runs = placed[sideIndex(si, sd)];
      const forbid = w.forbidFor(si, sd);
      let s = 0, fi = 0, pair = 0, guard = 0;
      while (s < L - 3 && guard++ < 200000) {
        // jump forbidden ground (corners, dead ends, bridges) before drawing anything
        while (fi < forbid.length && forbid[fi][1] <= s) fi++;
        if (fi < forbid.length && forbid[fi][0] <= s) { s = forbid[fi][1]; pair = 0; continue; }
        si.line.atInto(s, sp);
        const did = districtAt(sp.x, sp.y);
        if (did < 0) { s += 4; continue; }
        const d = w.dById.get(did)!;
        let profile = profileFor(d.type, isMain);
        let area = '';
        for (const o of si.over) {
          if (s >= o.a && s <= o.b && did === o.district) { profile = o.profile; area = o.area; break; }
        }
        let type: BuildingType = pair > 0 ? 'semi' : rng.weighted(profile);
        if (type === 'tower' && s < 60) type = 'flats';
        const dm = w.dims(type, did, rng);
        if (fi < forbid.length && forbid[fi][0] < s + dm.w) { s = Math.max(s + 0.5, forbid[fi][1]); continue; }
        if (s + dm.w > L) break;
        const q = w.makeQuad(si, s + dm.w / 2, sd, dm.w, dm.d, dm.sb, tmpQuad);
        const box = w.fits(si, q, tmpBox);
        if (!box) {
          pair = 0;
          const blocker = w.lastHit >= 0 ? w.plots[w.lastHit] : null;
          if (blocker && blocker.streetId === si.st.id && blocker.side === sd) s = Math.max(s + 2, blocker.s1);
          else if (blocker) s += Math.min(FOREIGN_STEP_MAX, Math.max(2, tangentExtent(q, blocker.footprint)));
          else s += 2;
          continue;
        }
        w.commit(si, cloneQuad(q), box, type, sd, s, s + dm.w, did);
        runs.push([s, s + dm.w]);
        if (area && (type === 'shop' || type === 'shop_with_flats')) w.areaPlots.set(area, (w.areaPlots.get(area) ?? 0) + 1);
        const g = SPEC[type].gap;
        if (type === 'semi') {
          if (pair > 0) { pair = 0; s += dm.w + rng.range(2, 4); } else { pair = 1; s += dm.w; }
        } else {
          s += dm.w + (g[1] > 0 ? rng.range(g[0], g[1]) : 0);
        }
      }
    }
  }
  return placed;
}

/** Narrow plots in the 5-50 m frontage gaps the walk left (housing and centre only). */
export function infillGaps(w: PlotWorld, placed: [number, number][][]): void {
  const { ctx, rng } = w;
  const tmpQuad: Vec2[] = [{ x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 0 }];
  const tmpBox: Box = { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const sp: Vec2 = { x: 0, y: 0 };
  const { districtAt } = ctx;
  const narrow = new Map<string, Profile>();
  const narrowProfile = (dt: DistrictType, main: boolean): Profile => {
    const key = `${dt}|${main}`;
    let p = narrow.get(key);
    if (!p) {
      p = HOUSING.has(dt) || dt === 'centre' ? profileFor(dt, main).filter(([t]) => SPEC[t].w[0] <= 20 && t !== 'gap_site') : [];
      narrow.set(key, p);
    }
    return p;
  };
  for (const si of w.infos) {
    const L = si.line.length;
    const isMain = si.st.cls === 'main';
    for (const sd of [1, -1] as const) {
      const occupied = mergeIntervals(placed[sideIndex(si, sd)].map((r) => [r[0], r[1]] as [number, number])
        .concat(w.forbidFor(si, sd).map((f) => [f[0], f[1]] as [number, number])));
      let prev = 0;
      const gaps: [number, number][] = [];
      for (const o of occupied) {
        if (o[0] - prev >= MIN_GAP && o[0] - prev <= MAX_GAP) gaps.push([prev, o[0]]);
        prev = Math.max(prev, o[1]);
      }
      if (L - prev >= MIN_GAP && L - prev <= MAX_GAP) gaps.push([prev, L]);
      for (const [g0, g1] of gaps) {
        let s = g0;
        while (g1 - s >= MIN_GAP) {
          si.line.atInto(s, sp);
          const did = districtAt(sp.x, sp.y);
          const d = did >= 0 ? w.dById.get(did) : undefined;
          if (!d || si.over.some((o) => s >= o.a && s <= o.b)) { s += 2; continue; }
          const np = narrowProfile(d.type, isMain);
          if (np.length === 0) { s += 2; continue; }
          const type = rng.weighted(np);
          const dm = w.dims(type, did, rng);
          const pw = Math.min(dm.w, g1 - s);
          if (pw < SPEC[type].w[0] * 0.98) { s += 2; continue; }
          const q = w.makeQuad(si, s + pw / 2, sd, pw, dm.d, dm.sb, tmpQuad);
          const box = w.fits(si, q, tmpBox);
          if (!box) { s += w.lastHit >= 0 ? Math.min(FOREIGN_STEP_MAX, Math.max(2, tangentExtent(q, w.plots[w.lastHit].footprint))) : 2; continue; }
          w.commit(si, cloneQuad(q), box, type, sd, s, s + pw, did);
          s += pw;
        }
      }
    }
  }
}

/** The shopping areas that ended up with shops (the hub always; others need 3+ shop plots). */
export function collectShopping(w: PlotWorld): ShoppingArea[] {
  const out: ShoppingArea[] = [];
  const keys = [...w.areaMeta.keys()].sort((a, b) => (a === 'hub' ? -1 : b === 'hub' ? 1 : a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const m = w.areaMeta.get(key)!;
    if (m.kind !== 'hub' && (w.areaPlots.get(key) ?? 0) < 3) continue;
    out.push({ id: key === 'hub' ? 'hub' : `${m.kind}-${m.district}`, kind: m.kind, districtId: m.district, streetIds: m.streets, name: m.name });
  }
  return out;
}
