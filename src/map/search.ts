import { pointAtChainage, polylineLength } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { formatAddress } from '../gen/addressing';
import { normaliseStreetName } from '../gen/names';
import { subUnits } from '../gen/units';
import type { City, Plot, TransitMode, TransitNetwork, TransitStop } from '../model/types';
import { districtCentroid } from './labels';
import { entranceOf, stationAt } from './picking';

export interface SearchResult { label: string; at: Vec2; personId?: string; plotId?: string; streetId?: string; districtId?: number; stationId?: number; stopId?: string }

interface Entry { key: string; label: string; at: Vec2; plot?: Plot; streetId?: string; districtId?: number; stationId?: number; stopId?: string; universityId?: string; hostOf?: string }

const SCAN_CAP = 5000;
const cmpEntry = (a: Entry, b: Entry): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : a.label < b.label ? -1 : a.label > b.label ? 1 : 0);

const plotCentre = (p: Plot): Vec2 => {
  let x = 0, y = 0;
  for (const v of p.footprint) { x += v.x; y += v.y; }
  return { x: x / p.footprint.length, y: y / p.footprint.length };
};

/** Normalises like street names, but keeps nothing except letters, digits and spaces. */
const norm = normaliseStreetName;

interface Parsed { unit?: string; text: string }

/** "12-14 mill brae" (hyphen or en dash) searches by its first number. */
function rest(t: string): string {
  const m = /^(\d+)\s*[-–]\s*\d+\s+(.+)$/.exec(t);
  return m ? norm(`${m[1]} ${m[2]}`) : norm(t);
}

/** Splits an optional leading flat ("2/1," or "flat 3,") from the rest of the query. */
function parse(q: string): Parsed {
  const t = q.toLowerCase().trim();
  let m = /^(\d+)\s*\/\s*(\d+)[\s,]+(.+)$/.exec(t);
  if (m) return { unit: `${m[1]}/${m[2]}`, text: rest(m[3].trim()) };
  m = /^flat\s*(\d+)[\s,]+(.+)$/.exec(t);
  if (m) return { unit: `Flat ${m[1]}`, text: rest(m[2].trim()) };
  return { text: rest(t) };
}

/** Station names usually end in "Station" or "Central" already; otherwise "Station" is appended. */
/** An underground stop's label. */
export const subwayLabel = (name: string): string => `${name} Subway`;

export const stationLabel = (name: string): string => (/\s(Station|Central)$/.test(name) ? name : `${name} Station`);

/** An entrance building's station name without its "subway station" or "Station". */
export const stationBase = (name: string): string => name.replace(/\s(subway station|Station)$/, '');

/** A stop's mode: that of its first route (a stop serves one mode); a stop with no known route is rail or underground. */
export function stopMode(t: TransitNetwork, s: TransitStop): TransitMode {
  const r = s.routeIds.length ? t.routes.find((x) => x.id === s.routeIds[0]) : undefined;
  return r?.mode ?? (s.railNode !== undefined ? 'rail' : 'underground');
}

/** How a stop is named in search, the panel heading and journey rows. */
export function stopLabel(t: TransitNetwork, s: TransitStop): string {
  const m = stopMode(t, s);
  return m === 'rail' ? stationLabel(s.name) : m === 'tram' ? `${s.name} tram stop` : m === 'bus' ? `${s.name} bus stop` : subwayLabel(s.name);
}

export class SearchIndex {
  private entries: Entry[] | null = null;

  private extra: Entry[] = [];

  constructor(private readonly city: City) {}

  /**
   * Adds the network's underground, tram and bus stops, keyed by name. Rail stops are already here as stations, and so
   * are subway stations, from their entrance buildings.
   */
  addTransit(t: TransitNetwork): void {
    this.extra = [];
    for (const st of t.stops) {
      if (st.railNode !== undefined || entranceOf(this.city, st.id)) continue;
      const k = norm(st.name);
      if (k) this.extra.push({ key: k, label: stopLabel(t, st), at: { x: st.at.x, y: st.at.y }, stopId: st.id });
    }
    this.entries = null;
  }

  private build(): Entry[] {
    const city = this.city;
    const out: Entry[] = [];
    for (const d of city.districts) {
      const k = norm(d.name);
      if (k) out.push({ key: k, label: d.name, at: districtCentroid(d), districtId: d.id });
    }
    for (const wb of city.water) {
      const k = wb.name ? norm(wb.name) : '';
      if (!k || wb.centreline.length < 2) continue;
      const L = polylineLength(wb.centreline);
      // a Pittsburgh-like river named differently above the confluence: each name at the middle of its own reach
      const split = wb.nameUpstream && wb.splitS !== undefined && wb.splitS > 0 && wb.splitS < L ? wb.splitS : -1;
      out.push({ key: k, label: wb.name!, at: pointAtChainage(wb.centreline, split >= 0 ? (split + L) / 2 : L / 2).pt });
      if (split >= 0) out.push({ key: norm(wb.nameUpstream!), label: wb.nameUpstream!, at: pointAtChainage(wb.centreline, split / 2).pt });
    }
    const stationLabels = new Set<string>();
    for (const n of city.rail.nodes) {
      const k = n.station ? norm(n.station.name) : '';
      if (!k) continue;
      const label = stationLabel(n.station!.name);
      stationLabels.add(label);
      const at = stationAt(city, n);
      out.push({ key: k, label, at, stationId: n.id });
      const plot = entranceOf(city, `r${n.id}`)?.plot;
      const full = norm(plot?.address.name ?? '');
      if (full && full !== k) out.push({ key: full, label, at, stationId: n.id });
      // an own building's address is the station's
      if (plot?.type === 'underground_entrance') out.push({ key: norm(formatAddress(plot)), label, at, stationId: n.id });
    }
    // a subway station is known from its entrance building, before the network arrives
    for (const p of city.plots) {
      const e = p.entrance;
      if (e?.line !== 'subway') continue;
      const base = stationBase(p.address.name!);
      const keys = [norm(base), norm(p.address.name!)];
      if (p.type === 'underground_entrance') keys.push(norm(formatAddress(p)));
      for (const k of keys) out.push({ key: k, label: subwayLabel(base), at: { x: e.door.x, y: e.door.y }, stopId: e.stop });
    }
    for (const s of city.streets) {
      const k = norm(s.name);
      if (!k || s.line.length === 0) continue;
      const mid = s.line[Math.floor(s.line.length / 2)];
      out.push({ key: k, label: s.name, at: { x: mid.x, y: mid.y }, streetId: s.id });
    }
    // a university at its main building (the one nearest its main core), else at that core; keyed on its name and on
    // its name without a leading "University of"; each subject at every building that houses it
    const uniName = new Map<string, string>();
    for (const u of city.universities) {
      uniName.set(u.id, u.name);
      if (!u.cores.length) continue;
      const core = u.cores[0].at;
      let main: Plot | undefined, mainAt: Vec2 | undefined, best = Infinity;
      for (const p of city.plots) {
        if (p.campus?.use !== 'main' || p.campus.universityId !== u.id) continue;
        const c = plotCentre(p), d = Math.hypot(c.x - core.x, c.y - core.y);
        if (d < best) { best = d; main = p; mainAt = c; }
      }
      const at = mainAt ?? { x: core.x, y: core.y };
      const keys = new Set([norm(u.name), norm(u.name.replace(/^University of\s+/i, ''))]);
      for (const k of keys) if (k) out.push({ key: k, label: u.name, at, plot: main, universityId: u.id });
    }
    for (const p of city.plots) {
      if (!p.campus) continue;
      const at = plotCentre(p);
      for (const subject of p.campus.departments) {
        const k = norm(subject);
        if (k) out.push({ key: k, label: `${subject}, ${p.address.name ?? formatAddress(p)}, ${uniName.get(p.campus.universityId) ?? ''}`, at, plot: p });
      }
    }
    for (const p of city.plots) {
      const a = p.address;
      const street = norm(a.street);
      const label = formatAddress(p);
      // a station plot shares its text with the station itself: one result, the station
      if (p.type === 'station' && stationLabels.has(label)) continue;
      // nor is a station's own entrance building a second result
      if (p.type === 'underground_entrance' && p.entrance) continue;
      const at = plotCentre(p);
      const name = p.entrance ? undefined : a.name;
      // a host's name is the station's: its name keys answer only a query that goes on past the name
      if (p.entrance && a.name) {
        const hostOf = norm(a.name);
        const keys = new Set([norm(label), norm(`${a.name} ${a.street}`)]);
        if (a.number !== undefined) keys.add(norm(`${a.name} ${a.number} ${a.street}`));
        for (const key of keys) out.push({ key, label, at, plot: p, hostOf });
      }
      if (name) out.push({ key: norm(name), label, at, plot: p });
      if (a.number === undefined) {
        if (name) out.push({ key: norm(`${name} ${a.street}`), label, at, plot: p });
        continue;
      }
      out.push({ key: `${a.number} ${street}`, label, at, plot: p });
      if (name) out.push({ key: norm(`${name} ${a.number} ${a.street}`), label, at, plot: p });
      if (a.numberTo !== undefined) out.push({ key: `${a.numberTo} ${street}`, label, at, plot: p });
    }
    // each business by its name, at its building (a building's own name is already indexed above)
    const plotById = new Map<string, Plot>();
    for (const p of city.plots) plotById.set(p.id, p);
    for (const b of city.businesses) {
      const p = plotById.get(b.plotId);
      const k = norm(b.name);
      if (!p || !k || b.name === p.address.name || p.type === 'station') continue;
      out.push({ key: k, label: `${b.name} (${b.trade}), ${formatAddress(p)}`, at: plotCentre(p), plot: p });
    }
    out.push(...this.extra);
    out.sort(cmpEntry);
    return out;
  }

  /** Index of the first entry with key >= k. */
  private lower(k: string): number {
    const e = this.entries!;
    let lo = 0, hi = e.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (e[mid].key < k) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  search(q: string, limit = 8): SearchResult[] {
    if (typeof q !== 'string' || limit <= 0) return [];
    const { unit, text } = parse(q);
    if (text.length === 0) return [];
    if (!this.entries) this.entries = this.build();
    const e = this.entries;
    const out: SearchResult[] = [];
    const seen = new Set<string>();
    const emit = (en: Entry): void => {
      if (unit) {
        if (!en.plot || !subUnits(en.plot).includes(unit)) return;
        const label = formatAddress(en.plot, unit);
        if (seen.has(label)) return;
        seen.add(label);
        out.push({ label, at: en.at, plotId: en.plot.id });
        return;
      }
      const id = en.plot ? `p${en.plot.id}` : en.streetId !== undefined ? `s${en.streetId}` : en.stationId !== undefined ? `t${en.stationId}` : en.stopId !== undefined ? `u${en.stopId}` : en.universityId !== undefined ? `v${en.universityId}` : `d${en.districtId}`;
      // a query that goes no further than a host's station name is answered by the station, not by its building
      if (en.hostOf?.startsWith(text)) return;
      // a station listed under two names is still one result
      const once = en.stationId !== undefined || en.stopId !== undefined ? id : id + en.key;
      if (seen.has(once)) return;
      seen.add(once);
      const r: SearchResult = { label: en.label, at: en.at };
      if (en.plot) r.plotId = en.plot.id;
      if (en.streetId !== undefined) r.streetId = en.streetId;
      if (en.districtId !== undefined) r.districtId = en.districtId;
      if (en.stationId !== undefined) r.stationId = en.stationId;
      if (en.stopId !== undefined) r.stopId = en.stopId;
      out.push(r);
    };
    // exact matches first, then prefix matches in key order
    let i = this.lower(text);
    for (; i < e.length && e[i].key === text && out.length < limit; i++) emit(e[i]);
    let scanned = 0;
    for (; i < e.length && out.length < limit && scanned < SCAN_CAP && e[i].key.startsWith(text); i++, scanned++) emit(e[i]);
    // a unit query that matches no flat falls back to the building itself
    if (unit && out.length === 0) {
      const base = text;
      for (let j = this.lower(base), n = 0; j < e.length && out.length < limit && n < SCAN_CAP && e[j].key.startsWith(base); j++, n++) {
        const en = e[j];
        if (!en.plot) continue;
        const label = formatAddress(en.plot);
        if (seen.has(label)) continue;
        seen.add(label);
        out.push({ label, at: en.at, plotId: en.plot.id });
      }
    }
    return out;
  }
}
