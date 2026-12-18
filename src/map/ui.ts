import { formatAddress } from '../gen/addressing';
import { subUnits } from '../gen/units';
import type { City, Plot } from '../model/types';
import type { SearchResult } from './search';
import { journeyRows, type StopInfo } from './transit';
import type { Journey } from '../transit/planner';

export const SUBUNIT_COLLAPSE_OVER = 6;

export interface UIHooks {
  newCity(input: string): void;
  search(q: string): SearchResult[];
  choose(r: SearchResult): void;
  /** Both ends of the Journey box are chosen. */
  plan(from: SearchResult, to: SearchResult): void;
  /** A route row in the stop panel was picked (its id), or the pick was dropped (null). */
  pickRoute(routeId: string | null): void;
}

export interface UI {
  setSeed(text: string): void;
  setStats(city: City | null): void;
  showPlot(plot: Plot | null, city: City | null): void;
  /** The station panel, for rail, underground and tram stops alike; null hides it. */
  showStop(info: StopInfo | null): void;
  /** The legs panel; with a status (loading, planning) that is shown in place of the legs. */
  showJourney(j: Journey | null, city: City, status?: string): void;
  /** Empty the From and To boxes and forget their choices (a new city: the old places mean nothing there). */
  resetJourney(): void;
  /** The network or the planner failed after the map appeared: say so beside the stats. */
  setTransitFailed(message: string): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, id?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (id) e.id = id;
  if (cls) e.className = cls;
  return e;
}

/**
 * A search dropdown under `input`: results as you type, arrow keys, Enter for the highlighted (or first) result,
 * Escape and blur close it. Returns the wrapper holding the input and its dropdown.
 */
export function attachSearch(input: HTMLInputElement, search: (q: string) => SearchResult[], onChoose: (r: SearchResult) => void, dropId?: string): HTMLDivElement {
  const wrap = el('div', undefined, 'searchwrap');
  const drop = el('div', dropId, 'results');
  drop.hidden = true;
  input.autocomplete = 'off';
  wrap.append(input, drop);
  let results: SearchResult[] = [];
  let active = -1;
  const closeDrop = (): void => { drop.hidden = true; drop.textContent = ''; results = []; active = -1; };
  const choose = (r: SearchResult): void => { closeDrop(); input.value = r.label; onChoose(r); };
  const highlight = (): void => {
    [...drop.children].forEach((c, i) => c.classList.toggle('active', i === active));
  };
  input.addEventListener('input', () => {
    results = search(input.value);
    active = -1;
    drop.textContent = '';
    drop.hidden = results.length === 0;
    results.forEach((r) => {
      const row = el('div', undefined, 'row');
      row.textContent = r.label;
      row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(r); });
      drop.append(row);
    });
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && results.length) { active = (active + 1) % results.length; highlight(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && results.length) { active = (active - 1 + results.length) % results.length; highlight(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      // fresh results: the dropdown may be stale if the index was not ready on the last keystroke
      const rs = results.length ? results : search(input.value);
      const r = rs[active >= 0 ? active : 0];
      if (r) choose(r);
    } else if (e.key === 'Escape') closeDrop();
  });
  input.addEventListener('blur', () => setTimeout(closeDrop, 100));
  return wrap;
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');

export function createUI(root: HTMLElement, hooks: UIHooks): UI {
  const bar = el('div', 'bar');
  const seed = el('input', 'seed');
  seed.type = 'text';
  seed.placeholder = 'Seed';
  seed.setAttribute('aria-label', 'Seed');
  const btn = el('button', 'newcity');
  btn.textContent = 'New city';
  const search = el('input', 'search');
  search.type = 'search';
  search.placeholder = 'Search address, street, district or station';
  search.setAttribute('aria-label', 'Search');
  const journeyBtn = el('button', 'journeybtn');
  journeyBtn.textContent = 'Journey';
  const stats = el('div', 'stats');
  const panel = el('div', 'panel');
  /** Whether a route row in the panel is picked: replacing or hiding the panel drops the pick. */
  let pickedHere = false;
  const clearPanel = (): void => {
    panel.textContent = '';
    if (pickedHere) { pickedHere = false; hooks.pickRoute(null); }
  };
  panel.hidden = true;
  const searchWrap = attachSearch(search, hooks.search, hooks.choose, 'results');
  searchWrap.id = 'searchwrap';

  // the Journey box: From and To, each a search box; both chosen -> plan
  const jbox = el('div', 'journey');
  jbox.hidden = true;
  let fromR: SearchResult | null = null;
  let toR: SearchResult | null = null;
  const tryPlan = (): void => { if (fromR && toR) hooks.plan(fromR, toR); };
  const end = (id: string, label: string, set: (r: SearchResult | null) => void): HTMLDivElement => {
    const input = el('input', id);
    input.type = 'search';
    input.placeholder = label;
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => set(null));
    return attachSearch(input, hooks.search, (r) => { set(r); tryPlan(); });
  };
  const fromWrap = end('from', 'From', (r) => { fromR = r; });
  const toWrap = end('to', 'To', (r) => { toR = r; });
  jbox.append(fromWrap, toWrap);
  journeyBtn.addEventListener('click', () => {
    jbox.hidden = !jbox.hidden;
    if (!jbox.hidden) (jbox.querySelector('#from') as HTMLInputElement).focus();
  });

  bar.append(seed, btn, searchWrap, journeyBtn);
  root.append(bar, jbox, stats, panel);

  const submitSeed = (): void => hooks.newCity(seed.value);
  btn.addEventListener('click', submitSeed);
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSeed(); });

  return {
    setSeed(text) { seed.value = text; },
    setStats(city) {
      stats.title = '';
      if (!city) { stats.textContent = 'Generating…'; return; }
      const s = city.stats;
      stats.textContent = `${Math.round(s.residents).toLocaleString('en-GB')} residents · ${s.dwellings.toLocaleString('en-GB')} dwellings · ${s.plots.toLocaleString('en-GB')} plots · generated in ${(s.genMs / 1000).toFixed(1)} s`;
    },
    setTransitFailed(message) {
      stats.textContent += ' · timetables unavailable';
      stats.title = message;
    },
    resetJourney() {
      fromR = null;
      toR = null;
      for (const w of [fromWrap, toWrap]) (w.querySelector('input') as HTMLInputElement).value = '';
    },
    showJourney(j, city, status) {
      clearPanel();
      panel.hidden = false;
      const h = el('h2');
      h.textContent = 'Journey';
      panel.append(h);
      const rows = status ? [status] : journeyRows(j, city);
      const list = el('ol', undefined, 'legs');
      for (const r of rows) { const li = el('li'); li.textContent = r; list.append(li); }
      panel.append(list);
    },
    showStop(info) {
      clearPanel();
      if (!info) { panel.hidden = true; return; }
      panel.hidden = false;
      const h = el('h2');
      h.textContent = info.label;
      panel.append(h);
      const rows: [string, string][] = [['Type', info.mode === 'tram' ? 'Tram stop' : info.mode === 'bus' ? 'Bus stop' : info.underground ? 'Underground' : 'Surface']];
      const dl = el('dl');
      const row = (k: string, v: string): void => {
        const dt = el('dt'); dt.textContent = k;
        const dd = el('dd'); dd.textContent = v;
        dl.append(dt, dd);
      };
      for (const [k, v] of rows) row(k, v);
      // one button per route: picking one draws it across the map; picking it again drops it
      const buttons: HTMLButtonElement[] = [];
      for (const r of info.routes) {
        const parts = [`every ${r.every} min`];
        if (r.prev) parts.push(`← ${r.prev}`);
        if (r.next) parts.push(`${r.next} →`);
        const b = el('button', undefined, 'route');
        b.type = 'button';
        b.dataset.route = r.id;
        b.style.borderLeftColor = r.colour;
        b.title = `Show ${r.name} on the map`;
        b.textContent = `${r.name} — ${parts.join(' · ')}`;
        b.addEventListener('click', () => {
          const on = !b.classList.contains('picked');
          for (const x of buttons) x.classList.remove('picked');
          if (on) b.classList.add('picked');
          pickedHere = on;
          hooks.pickRoute(on ? r.id : null);
        });
        buttons.push(b);
      }
      if (info.street) row('Entrance', info.street);
      panel.append(dl);
      if (buttons.length) {
        const list = el('div', undefined, 'routes');
        list.append(...buttons);
        panel.insertBefore(list, dl.nextSibling);
      }
    },
    showPlot(plot, city) {
      clearPanel();
      if (!plot || !city) { panel.hidden = true; return; }
      panel.hidden = false;
      const h = el('h2');
      h.textContent = formatAddress(plot);
      panel.append(h);
      const units = subUnits(plot);
      if (units.length > 0) {
        const lines = units.map((u) => formatAddress(plot, u));
        const list = el('ul', undefined, 'units');
        for (const l of lines) { const li = el('li'); li.textContent = l; list.append(li); }
        if (lines.length > SUBUNIT_COLLAPSE_OVER) {
          const d = el('details');
          const sum = el('summary');
          sum.textContent = `${lines.length} flats`;
          d.append(sum, list);
          panel.append(d);
        } else panel.append(list);
      }
      const d = city.districts[plot.districtId] ?? city.districts.find((x) => x.id === plot.districtId);
      const rows: [string, string][] = [
        ['Building', cap(plot.type)],
        ['District', d ? `${d.name} (${d.lean})` : 'Unknown'],
        ['Dwellings', String(plot.dwellings)],
        ['Business units', String(plot.businessUnits)],
      ];
      const dl = el('dl');
      for (const [k, v] of rows) {
        const dt = el('dt'); dt.textContent = k;
        const dd = el('dd'); dd.textContent = v;
        dl.append(dt, dd);
      }
      panel.append(dl);
    },
  };
}
