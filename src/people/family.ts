import { makeRng, deriveSeed } from '../core/rng';
import type { City } from '../model/types';
import { REL_CHILD, REL_KINDS, REL_PARENT, REL_SIBLING, ROLE_CHILD, ROLE_HEAD, ROLE_LODGER, ROLE_PARTNER, ROLE_SHARER } from './types';
import type { Population, RelKind } from './types';
import { SURNAMES_P } from './peoplenames';

export type { RelKind } from './types';

// Family across homes. Adults living away from their parents (heads, partners, sharers and lodgers aged 20-55) are
// matched with an older household elsewhere whose head is 20-45 years older: first one with their surname in their
// own or a neighbouring district, else one of the right age there. The head becomes their parent (and the partner
// too, if 16-50 years older); the household's other adult children elsewhere and the children still at home become
// their siblings. A household takes at most three adult children elsewhere, and all of its children (at home or
// away) are within 20 years of each other, so every link holds from both ends and nobody has more than 12 relatives.

const MAX_AWAY = 3;
const NEIGHBOURS = 4;
const SCAN = 24;

/** Chance that an adult of this age has parents living in the city. */
const parentChance = (a: number): number => (a <= 35 ? 0.9 : a <= 45 ? 0.8 : 0.55);

export function linkFamilies(city: City, pop: Population, seed: number): void {
  const r = makeRng(deriveSeed(seed, 'family'));
  const n = pop.count;
  const homes = pop.homeStart.length - 1;
  const nd = city.districts.length;
  const ns = SURNAMES_P.length;

  // district index of every plot, and each district's nearest neighbours by centre
  const dIx = new Map<number, number>();
  city.districts.forEach((d, i) => dIx.set(d.id, i));
  const cx = new Float64Array(nd), cy = new Float64Array(nd);
  city.districts.forEach((d, i) => {
    let sx = 0, sy = 0;
    for (const v of d.polygon) { sx += v.x; sy += v.y; }
    cx[i] = sx / Math.max(1, d.polygon.length); cy[i] = sy / Math.max(1, d.polygon.length);
  });
  const near: Int32Array[] = [];
  for (let i = 0; i < nd; i++) {
    const others = Array.from({ length: nd }, (_, j) => j).filter((j) => j !== i);
    const dist = (j: number): number => (cx[j] - cx[i]) ** 2 + (cy[j] - cy[i]) ** 2;
    others.sort((a, b) => dist(a) - dist(b) || a - b);
    near.push(Int32Array.from([i, ...others.slice(0, NEIGHBOURS)]));
  }

  // per home: district, head; and the person -> home map
  const homeOf = new Int32Array(n);
  const hAge = new Uint8Array(homes);
  const hDist = new Int32Array(homes).fill(-1), hHead = new Int32Array(homes).fill(-1), hPartner = new Int32Array(homes).fill(-1);
  for (let pi = 0; pi < city.plots.length; pi++) {
    const p = city.plots[pi];
    const d = dIx.get(p.districtId) ?? 0;
    for (let k = pop.homeKey[pi]; k < pop.homeKey[pi + 1]; k++) {
      for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) {
        homeOf[i] = k;
        if (p.type === 'halls') continue;
        if (pop.role[i] === ROLE_HEAD) { hHead[k] = i; hDist[k] = d; hAge[k] = pop.age[i]; } else if (pop.role[i] === ROLE_PARTNER) hPartner[k] = i;
      }
    }
  }

  // buckets of possible parent homes (head 40+): by (district, surname of head or partner) and by (district, head age)
  const MAXAGE = 128;
  const snCount = new Int32Array(nd * ns + 1), agCount = new Int32Array(nd * MAXAGE + 1);
  const eligible = (k: number): boolean => hHead[k] >= 0 && pop.age[hHead[k]] >= 40;
  for (let k = 0; k < homes; k++) {
    if (!eligible(k)) continue;
    const d = hDist[k], h = hHead[k], pt = hPartner[k];
    snCount[d * ns + pop.surname[h] + 1]++;
    if (pt >= 0 && pop.surname[pt] !== pop.surname[h]) snCount[d * ns + pop.surname[pt] + 1]++;
    agCount[d * MAXAGE + pop.age[h] + 1]++;
  }
  for (let k = 1; k < snCount.length; k++) snCount[k] += snCount[k - 1];
  for (let k = 1; k < agCount.length; k++) agCount[k] += agCount[k - 1];
  const snItems = new Int32Array(snCount[snCount.length - 1]), agItems = new Int32Array(agCount[agCount.length - 1]);
  {
    const snFill = snCount.slice(0, -1), agFill = agCount.slice(0, -1);
    for (let k = 0; k < homes; k++) {
      if (!eligible(k)) continue;
      const d = hDist[k], h = hHead[k], pt = hPartner[k];
      snItems[snFill[d * ns + pop.surname[h]]++] = k;
      if (pt >= 0 && pop.surname[pt] !== pop.surname[h]) snItems[snFill[d * ns + pop.surname[pt]]++] = k;
      agItems[agFill[d * MAXAGE + pop.age[h]]++] = k;
    }
  }

  // adult children elsewhere of each home
  const away = new Int32Array(homes * MAX_AWAY).fill(-1);
  const awayN = new Uint8Array(homes);

  /** Can x (age a, home hx) be an adult child of home k? */
  const fits = (k: number, x: number, a: number, hx: number): boolean => {
    if (k === hx || awayN[k] >= MAX_AWAY) return false;
    const ha = hAge[k];
    if (ha - a < 20 || ha - a > 45) return false;
    for (let j = 0; j < awayN[k]; j++) {
      const y = away[k * MAX_AWAY + j];
      if (homeOf[y] === hx || Math.abs(pop.age[y] - a) > 20) return false;
    }
    for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++)
      if (pop.role[i] === ROLE_CHILD && Math.abs(pop.age[i] - a) > 20) return false;
    return true;
  };
  /** First fitting home in items[from, to), scanning at most SCAN entries from a random start. */
  const scan = (items: Int32Array, from: number, to: number, x: number, a: number, hx: number): number => {
    const len = to - from;
    if (len <= 0) return -1;
    const s = r.int(0, len - 1), m = Math.min(len, SCAN);
    for (let t = 0; t < m; t++) { const k = items[from + ((s + t) % len)]; if (fits(k, x, a, hx)) return k; }
    return -1;
  };

  // the adults who may have parents elsewhere, in a shuffled order
  const cand: number[] = [];
  for (let i = 0; i < n; i++) {
    const rl = pop.role[i], a = pop.age[i];
    if (a < 20 || a > 55) continue;
    if (rl !== ROLE_HEAD && rl !== ROLE_PARTNER && rl !== ROLE_SHARER && rl !== ROLE_LODGER) continue;
    if (city.plots[pop.plot[i]].type === 'halls') continue;
    cand.push(i);
  }
  const order = Int32Array.from(cand);
  for (let k = order.length - 1; k > 0; k--) { const j = r.int(0, k); const t = order[k]; order[k] = order[j]; order[j] = t; }

  // links, both directions, as flat (from, to, kind) lists
  let cap = 1 << 20, m = 0;
  let eFrom = new Uint32Array(cap), eTo = new Uint32Array(cap), eKind = new Uint8Array(cap);
  const link = (a: number, b: number, kind: number, back: number): void => {
    if (m + 2 > cap) {
      cap *= 2;
      const f = new Uint32Array(cap), t = new Uint32Array(cap), kk = new Uint8Array(cap);
      f.set(eFrom); t.set(eTo); kk.set(eKind); eFrom = f; eTo = t; eKind = kk;
    }
    eFrom[m] = a; eTo[m] = b; eKind[m] = kind; m++;
    eFrom[m] = b; eTo[m] = a; eKind[m] = back; m++;
  };

  for (let o = 0; o < order.length; o++) {
    const x = order[o], a = pop.age[x], hx = homeOf[x];
    if (!r.chance(parentChance(a))) continue;
    const dx = hDist[hx] >= 0 ? hDist[hx] : (dIx.get(city.plots[pop.plot[x]].districtId) ?? 0);
    const nb = near[dx];
    let k = -1;
    // same surname, own district then neighbours
    if (r.chance(0.85)) {
      const sn = pop.surname[x];
      for (let t = 0; t < nb.length && k < 0; t++) { const key = nb[t] * ns + sn; k = scan(snItems, snCount[key], snCount[key + 1], x, a, hx); }
    }
    // the right age, own district then neighbours
    if (k < 0) {
      const target = a + r.int(22, 38);
      for (let t = 0; t < nb.length && k < 0; t++) {
        // ages target, target+1, target-1, target+2, ...
        for (let step = 0; step <= 16 && k < 0; step++) {
          const age = target + ((step & 1) === 1 ? (step + 1) >> 1 : -(step >> 1));
          if (age - a < 20 || age - a > 45 || age >= MAXAGE) continue;
          const key = nb[t] * MAXAGE + age;
          k = scan(agItems, agCount[key], agCount[key + 1], x, a, hx);
        }
      }
    }
    if (k < 0) continue;
    const h = hHead[k], pt = hPartner[k];
    link(x, h, REL_PARENT, REL_CHILD);
    if (pt >= 0) { const g = pop.age[pt] - a; if (g >= 16 && g <= 50) link(x, pt, REL_PARENT, REL_CHILD); }
    for (let j = 0; j < awayN[k]; j++) link(x, away[k * MAX_AWAY + j], REL_SIBLING, REL_SIBLING);
    for (let i = pop.homeStart[k]; i < pop.homeStart[k + 1]; i++) if (pop.role[i] === ROLE_CHILD) link(x, i, REL_SIBLING, REL_SIBLING);
    away[k * MAX_AWAY + awayN[k]++] = x;
  }

  // CSR by person, each list sorted by (to, kind)
  const relStart = new Uint32Array(n + 1);
  for (let e = 0; e < m; e++) relStart[eFrom[e] + 1]++;
  for (let i = 0; i < n; i++) relStart[i + 1] += relStart[i];
  const fill = relStart.slice(0, n);
  const relTo = new Uint32Array(m), relKind = new Uint8Array(m);
  for (let e = 0; e < m; e++) { const at = fill[eFrom[e]]++; relTo[at] = eTo[e]; relKind[at] = eKind[e]; }
  for (let i = 0; i < n; i++) {
    for (let p = relStart[i] + 1; p < relStart[i + 1]; p++) {
      const t = relTo[p], kd = relKind[p];
      let q = p - 1;
      while (q >= relStart[i] && (relTo[q] > t || (relTo[q] === t && relKind[q] > kd))) { relTo[q + 1] = relTo[q]; relKind[q + 1] = relKind[q]; q--; }
      relTo[q + 1] = t; relKind[q + 1] = kd;
    }
  }
  pop.relStart = relStart; pop.relTo = relTo; pop.relKind = relKind;
}

/** A person's relatives in other homes. */
export function relativesOf(pop: Population, i: number): { i: number; kind: RelKind }[] {
  const out: { i: number; kind: RelKind }[] = [];
  if (i < 0 || i >= pop.count) return out;
  for (let p = pop.relStart[i]; p < pop.relStart[i + 1]; p++) out.push({ i: pop.relTo[p], kind: REL_KINDS[pop.relKind[p]] });
  return out;
}
