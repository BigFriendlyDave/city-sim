import { makeRng, deriveSeed } from '../core/rng';
import { dlog } from '../core/dmath';
import { sizeRange } from '../gen/business';
import type { City } from '../model/types';
import { OCC_NOT_WORKING, OCC_PUPIL, OCC_STUDENT, OCC_WORKER, ROLE_CHILD, ROLE_SHARER } from './types';
import type { Population } from './types';

// Jobs and schooling. Pupils go to the nearest primary (5-11) or academy (12-17); hall residents study at their
// hall's university and some young adults living at home or sharing are students too. Workers are drawn by age, the
// businesses' sizes are scaled so their staff add up to the workers exactly, and each worker takes a free place
// near a point a sampled commute away from home.

/** Centre of every plot's footprint. */
export function plotCentres(city: City): { x: Float64Array; y: Float64Array } {
  const n = city.plots.length;
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const f = city.plots[i].footprint;
    let sx = 0, sy = 0;
    for (const v of f) { sx += v.x; sy += v.y; }
    x[i] = sx / f.length; y[i] = sy / f.length;
  }
  return { x, y };
}

/** Chance of a job, by age (18-66). */
const jobChance = (a: number): number => (a < 22 ? 0.6 : a < 60 ? 0.78 : 0.58);
/** Chance that a non-hall resident aged 18-24 is at university. */
const studyChance = (a: number, role: number): number => {
  const base = a < 22 ? 0.3 : 0.12;
  return role === ROLE_CHILD || role === ROLE_SHARER ? base * 1.5 : base * 0.5;
};
/** Mean of the sampled commute (metres) and its cap. */
const COMMUTE_MEAN = 2600, COMMUTE_MAX = 16000;
const CELL = 500;

/** Nearest of a small fixed set of points; brute force. */
function nearestOf(xs: Float64Array, ys: Float64Array, ids: Int32Array, x: number, y: number): number {
  let best = -1, bd = Infinity;
  for (let k = 0; k < ids.length; k++) {
    const dx = xs[k] - x, dy = ys[k] - y, d = dx * dx + dy * dy;
    if (d < bd) { bd = d; best = ids[k]; }
  }
  return best;
}

/** Places at every primary and every academy (a school is raised to fit only when the city has no room left). */
export const PRIMARY_PLACES = 600, ACADEMY_PLACES = 1500;

/**
 * Pupils aged lo..hi to the nearest school with room, falling through to the next nearest. Homes are taken
 * farthest-from-a-school first (they have the fewest choices), ties by plot index; a home's pupils in member order.
 */
function pupilsToSchools(pop: Population, pc: { x: Float64Array; y: Float64Array }, S: { xs: Float64Array; ys: Float64Array; ids: Int32Array }, lo: number, hi: number, places: number): void {
  const ns = S.ids.length;
  if (ns === 0) return;
  // pupils grouped by plot (people are stored in plot order)
  const plots: number[] = [], start: number[] = [], who: number[] = [];
  for (let i = 0; i < pop.count; i++) {
    if (pop.occupation[i] !== OCC_PUPIL || pop.age[i] < lo || pop.age[i] > hi) continue;
    if (plots.length === 0 || plots[plots.length - 1] !== pop.plot[i]) { plots.push(pop.plot[i]); start.push(who.length); }
    who.push(i);
  }
  start.push(who.length);
  const np = plots.length;
  const near = new Float64Array(np);
  for (let k = 0; k < np; k++) {
    const x = pc.x[plots[k]], y = pc.y[plots[k]];
    let bd = Infinity;
    for (let s = 0; s < ns; s++) { const dx = S.xs[s] - x, dy = S.ys[s] - y, d = dx * dx + dy * dy; if (d < bd) bd = d; }
    near[k] = bd;
  }
  const order = Array.from({ length: np }, (_, k) => k).sort((a, b) => near[b] - near[a] || plots[a] - plots[b]);
  const cap = new Int32Array(ns).fill(places);
  const dist = new Float64Array(ns);
  for (const k of order) {
    const x = pc.x[plots[k]], y = pc.y[plots[k]];
    for (let s = 0; s < ns; s++) { const dx = S.xs[s] - x, dy = S.ys[s] - y; dist[s] = dx * dx + dy * dy; }
    let s = -1;
    for (let j = start[k]; j < start[k + 1]; j++) {
      // the nearest school with room (first index on ties); with no room anywhere, the nearest school takes one more
      if (s < 0 || cap[s] === 0) {
        let any = -1, ad = Infinity, bd = Infinity;
        s = -1;
        for (let t = 0; t < ns; t++) {
          if (dist[t] < ad) { ad = dist[t]; any = t; }
          if (cap[t] > 0 && dist[t] < bd) { bd = dist[t]; s = t; }
        }
        if (s < 0) { s = any; cap[s]++; }
      }
      pop.study[who[j]] = S.ids[s];
      cap[s]--;
    }
  }
}

export function assignWork(city: City, pop: Population, seed: number): void {
  const r = makeRng(deriveSeed(seed, 'work'));
  const biz = city.businesses, nb = biz.length;
  const pc = plotCentres(city);
  const plotIx = new Map<string, number>();
  city.plots.forEach((p, i) => plotIx.set(p.id, i));
  const bPlot = new Int32Array(nb);
  const bx = new Float64Array(nb), by = new Float64Array(nb);
  for (let b = 0; b < nb; b++) { const pi = plotIx.get(biz[b].plotId)!; bPlot[b] = pi; bx[b] = pc.x[pi]; by[b] = pc.y[pi]; }

  // ---- schools and universities
  const prim: number[] = [], acad: number[] = [];
  for (let b = 0; b < nb; b++) if (biz[b].kind === 'school') (biz[b].trade === 'secondary school' ? acad : prim).push(b);
  const setOf = (ids: number[]): { xs: Float64Array; ys: Float64Array; ids: Int32Array } => ({
    xs: Float64Array.from(ids, (b) => bx[b]), ys: Float64Array.from(ids, (b) => by[b]), ids: Int32Array.from(ids),
  });
  const P = setOf(prim), A = setOf(acad.length ? acad : prim);
  const mainOf = new Map<string, number>();
  for (const u of city.universities) {
    let best = -1, bd = Infinity;
    for (let b = 0; b < nb; b++) {
      const c = city.plots[bPlot[b]].campus;
      if (biz[b].kind !== 'university' || !c || c.universityId !== u.id || c.use !== 'main') continue;
      const dx = bx[b] - u.cores[0].at.x, dy = by[b] - u.cores[0].at.y, d = dx * dx + dy * dy;
      if (d < bd) { bd = d; best = b; }
    }
    if (best >= 0) mainOf.set(u.id, best);
  }
  // every core of every university with a main building, for students living at home
  const coreX: number[] = [], coreY: number[] = [], coreB: number[] = [];
  for (const u of city.universities) {
    const m = mainOf.get(u.id);
    if (m === undefined) continue;
    for (const c of u.cores) { coreX.push(c.at.x); coreY.push(c.at.y); coreB.push(m); }
  }
  const U = { xs: Float64Array.from(coreX), ys: Float64Array.from(coreY), ids: Int32Array.from(coreB) };

  const n = pop.count;
  let workers = 0;
  for (let i = 0; i < n; i++) {
    const pi = pop.plot[i], a = pop.age[i], occ = pop.occupation[i];
    const plot = city.plots[pi];
    if (plot.type === 'halls') {
      pop.occupation[i] = OCC_STUDENT;
      pop.study[i] = mainOf.get(plot.campus?.universityId ?? '') ?? -1;
      continue;
    }
    if (occ === OCC_PUPIL) continue; // schools are assigned below, with capacities
    if (occ !== OCC_WORKER) continue;
    if (a <= 24 && U.ids.length && r.chance(studyChance(a, pop.role[i]))) {
      pop.occupation[i] = OCC_STUDENT;
      // the nearest campus core most of the time, else any
      pop.study[i] = r.chance(0.7) ? nearestOf(U.xs, U.ys, U.ids, pc.x[pi], pc.y[pi]) : U.ids[r.int(0, U.ids.length - 1)];
      continue;
    }
    if (r.chance(jobChance(a))) workers++;
    else pop.occupation[i] = OCC_NOT_WORKING;
  }

  pupilsToSchools(pop, pc, P, 5, 11, PRIMARY_PLACES);
  pupilsToSchools(pop, pc, A, 12, 17, ACADEMY_PLACES);

  // ---- staff targets: lo/hi bounds per business, sizes scaled so the total is the worker count
  const lo = new Int32Array(nb), hi = new Int32Array(nb);
  let sumLo = 0, sumHi = 0;
  for (let b = 0; b < nb; b++) {
    const [mn, mx] = sizeRange(biz[b], city.plots[bPlot[b]]);
    if (biz[b].kind === 'church') { lo[b] = 1; hi[b] = mx; } else { lo[b] = Math.max(1, Math.ceil(0.5 * mn)); hi[b] = 2 * mx; }
    sumLo += lo[b]; sumHi += hi[b];
  }
  // too few or too many workers for the workplaces: move people between worker and not working (in order)
  if (workers < sumLo || workers > sumHi) {
    const want = workers < sumLo ? sumLo : sumHi;
    for (let i = 0; i < n && workers !== want; i++) {
      if (pop.age[i] < 18 || pop.age[i] > 66) continue;
      if (workers < want && pop.occupation[i] === OCC_NOT_WORKING) { pop.occupation[i] = OCC_WORKER; workers++; }
      else if (workers > want && pop.occupation[i] === OCC_WORKER) { pop.occupation[i] = OCC_NOT_WORKING; workers--; }
    }
  }
  const cap = staffTargets(biz.map((b) => b.size), lo, hi, workers);

  // ---- workplaces grouped by plot (a plot's units share one point), in a grid; only those with free places
  const wpOf = new Int32Array(nb);
  const wpPlot: number[] = [];
  {
    const seen = new Map<number, number>();
    for (let b = 0; b < nb; b++) {
      let w = seen.get(bPlot[b]);
      if (w === undefined) { w = wpPlot.length; seen.set(bPlot[b], w); wpPlot.push(bPlot[b]); }
      wpOf[b] = w;
    }
  }
  const nw = wpPlot.length;
  const wx = Float64Array.from(wpPlot, (p) => pc.x[p]), wy = Float64Array.from(wpPlot, (p) => pc.y[p]);
  // open businesses of each workplace (swap-remove when full)
  const oStart = new Int32Array(nw + 1), oCount = new Int32Array(nw);
  for (let b = 0; b < nb; b++) oStart[wpOf[b] + 1]++;
  for (let w = 0; w < nw; w++) oStart[w + 1] += oStart[w];
  const open = new Int32Array(nb);
  for (let b = 0; b < nb; b++) { const w = wpOf[b]; open[oStart[w] + oCount[w]++] = b; }

  const size = city.size;
  const g = Math.max(1, Math.ceil(size / CELL));
  const cellOf = (x: number, y: number): number => {
    let cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    cx = cx < 0 ? 0 : cx >= g ? g - 1 : cx; cy = cy < 0 ? 0 : cy >= g ? g - 1 : cy;
    return cy * g + cx;
  };
  const cStart = new Int32Array(g * g + 1), cCount = new Int32Array(g * g);
  const wCell = new Int32Array(nw);
  for (let w = 0; w < nw; w++) { wCell[w] = cellOf(wx[w], wy[w]); cCount[wCell[w]]++; }
  for (let c = 0; c < g * g; c++) cStart[c + 1] = cStart[c] + cCount[c];
  const items = new Int32Array(nw);
  cCount.fill(0);
  for (let w = 0; w < nw; w++) { const c = wCell[w]; items[cStart[c] + cCount[c]++] = w; }
  // free places per workplace and per cell
  const wFree = new Int32Array(nw), cellFree = new Int32Array(g * g);
  for (let b = 0; b < nb; b++) { wFree[wpOf[b]] += cap[b]; cellFree[wCell[wpOf[b]]] += cap[b]; }

  // workers in a shuffled order, so the last to choose are spread over the city
  const order = new Int32Array(workers);
  for (let i = 0, k = 0; i < n; i++) if (pop.occupation[i] === OCC_WORKER) order[k++] = i;
  for (let k = workers - 1; k > 0; k--) { const j = r.int(0, k); const t = order[k]; order[k] = order[j]; order[j] = t; }

  for (let k = 0; k < workers; k++) {
    const i = order[k], pi = pop.plot[i];
    const hx = pc.x[pi], hy = pc.y[pi];
    // a commute distance (exponential) in a random direction (uniform in the unit disc, no trig)
    let d = -COMMUTE_MEAN * dlog(1 - r.next());
    if (d > COMMUTE_MAX) d = COMMUTE_MAX;
    let ux = 0, uy = 0, q = 0;
    do { ux = 2 * r.next() - 1; uy = 2 * r.next() - 1; q = ux * ux + uy * uy; } while (q > 1 || q < 1e-6);
    const s = d / Math.sqrt(q);
    let tx = hx + ux * s, ty = hy + uy * s;
    tx = tx < 0 ? 0 : tx > size ? size : tx; ty = ty < 0 ? 0 : ty > size ? size : ty;
    // the first ring of cells around the target with free places; a place in it, weighted by free places
    const cx0 = Math.min(g - 1, Math.max(0, Math.floor(tx / CELL))), cy0 = Math.min(g - 1, Math.max(0, Math.floor(ty / CELL)));
    let cell = -1;
    for (let ring = 0; ring < g && cell < 0; ring++) {
      const x0 = cx0 - ring, x1 = cx0 + ring, y0 = cy0 - ring, y1 = cy0 + ring;
      let total = 0;
      for (let pass = 0; pass < 2 && cell < 0; pass++) {
        let u = pass === 0 ? 0 : r.int(0, total - 1);
        for (let cy = y0; cy <= y1 && cell < 0; cy++) {
          if (cy < 0 || cy >= g) continue;
          const step = cy === y0 || cy === y1 || x1 === x0 ? 1 : x1 - x0;
          for (let cx = x0; cx <= x1; cx += step) {
            if (cx < 0 || cx >= g) continue;
            const c = cy * g + cx, f = cellFree[c];
            if (pass === 0) total += f;
            else if (u < f) { cell = c; break; } else u -= f;
          }
        }
        if (total === 0) break;
      }
    }
    let e = cStart[cell], u = r.int(0, cellFree[cell] - 1);
    while (u >= wFree[items[e]]) { u -= wFree[items[e]]; e++; }
    const w = items[e];
    let o = oStart[w];
    u = r.int(0, wFree[w] - 1);
    while (u >= cap[open[o]]) { u -= cap[open[o]]; o++; }
    const b = open[o];
    pop.work[i] = b;
    cellFree[cell]--; wFree[w]--;
    if (--cap[b] === 0) {
      // swap-remove the full business from its workplace, and a full workplace from its cell
      const last = oStart[w] + --oCount[w];
      open[o] = open[last]; open[last] = b;
      if (oCount[w] === 0) {
        const lastC = cStart[cell] + --cCount[cell];
        items[e] = items[lastC]; items[lastC] = w;
      }
    }
  }
}

/**
 * Staff per business: sizes scaled by one factor, each clamped to [lo, hi], then rounded by largest remainder
 * (ties by index) so the total is exactly `total`, clamped to [sum lo, sum hi].
 */
export function staffTargets(size: number[], lo: Int32Array, hi: Int32Array, total: number): Int32Array {
  const nb = size.length;
  let sLo = 0, sHi = 0;
  for (let b = 0; b < nb; b++) { sLo += lo[b]; sHi += hi[b]; }
  total = total < sLo ? sLo : total > sHi ? sHi : total;
  const at = (f: number, b: number): number => { const v = size[b] * f; return v < lo[b] ? lo[b] : v > hi[b] ? hi[b] : v; };
  const sumAt = (f: number): number => { let s = 0; for (let b = 0; b < nb; b++) s += at(f, b); return s; };
  let fLo = 0, fHi = 1;
  while (sumAt(fHi) < total && fHi < 1e6) fHi *= 2;
  for (let it = 0; it < 60; it++) { const m = (fLo + fHi) / 2; if (sumAt(m) < total) fLo = m; else fHi = m; }
  const out = new Int32Array(nb);
  const frac = new Float64Array(nb);
  let sum = 0;
  for (let b = 0; b < nb; b++) { const v = at(fHi, b); out[b] = Math.floor(v); frac[b] = v - out[b]; sum += out[b]; }
  if (sum !== total) {
    const ids = Array.from({ length: nb }, (_, b) => b);
    if (sum < total) {
      ids.sort((a, b) => frac[b] - frac[a] || a - b);
      for (let k = 0; sum < total; k = (k + 1) % nb) if (out[ids[k]] < hi[ids[k]]) { out[ids[k]]++; sum++; }
    } else {
      ids.sort((a, b) => frac[a] - frac[b] || a - b);
      for (let k = 0; sum > total; k = (k + 1) % nb) if (out[ids[k]] > lo[ids[k]]) { out[ids[k]]--; sum--; }
    }
  }
  return out;
}

/** The people who work at a business, by person index. */
export function staffOf(pop: Population, businessIndex: number): number[] {
  const out: number[] = [];
  if (businessIndex < 0) return out;
  for (let i = 0; i < pop.count; i++) if (pop.work[i] === businessIndex) out.push(i);
  return out;
}
