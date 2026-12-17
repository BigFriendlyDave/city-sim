import { formatAddress } from '../gen/addressing';
import { subUnits } from '../gen/units';
import type { City, Plot } from '../model/types';
import type { SearchResult } from './search';
import type { StopInfo } from './transit';

export const SUBUNIT_COLLAPSE_OVER = 6;

export interface UIHooks {
  newCity(input: string): void;
  search(q: string): SearchResult[];
  choose(r: SearchResult): void;
}

export interface UI {
  setSeed(text: string): void;
  setStats(city: City | null): void;
  showPlot(plot: Plot | null, city: City | null): void;
  /** The station panel, for rail and underground stops alike; null hides it. */
  showStop(info: StopInfo | null): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, id?: string, cls?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (id) e.id = id;
  if (cls) e.className = cls;
  return e;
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
  search.autocomplete = 'off';
  search.setAttribute('aria-label', 'Search');
  const drop = el('div', 'results');
  drop.hidden = true;
  const stats = el('div', 'stats');
  const panel = el('div', 'panel');
  panel.hidden = true;
  const searchWrap = el('div', 'searchwrap');
  searchWrap.append(search, drop);
  bar.append(seed, btn, searchWrap);
  root.append(bar, stats, panel);

  const submitSeed = (): void => hooks.newCity(seed.value);
  btn.addEventListener('click', submitSeed);
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSeed(); });

  let results: SearchResult[] = [];
  let active = -1;
  const closeDrop = (): void => { drop.hidden = true; drop.textContent = ''; results = []; active = -1; };
  const choose = (r: SearchResult): void => { closeDrop(); search.value = r.label; hooks.choose(r); };
  const highlight = (): void => {
    [...drop.children].forEach((c, i) => c.classList.toggle('active', i === active));
  };
  search.addEventListener('input', () => {
    results = hooks.search(search.value);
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
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && results.length) { active = (active + 1) % results.length; highlight(); e.preventDefault(); }
    else if (e.key === 'ArrowUp' && results.length) { active = (active - 1 + results.length) % results.length; highlight(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      // fresh results: the dropdown may be stale if the index was not ready on the last keystroke
      const rs = results.length ? results : hooks.search(search.value);
      const r = rs[active >= 0 ? active : 0];
      if (r) choose(r);
    } else if (e.key === 'Escape') closeDrop();
  });
  search.addEventListener('blur', () => setTimeout(closeDrop, 100));

  return {
    setSeed(text) { seed.value = text; },
    setStats(city) {
      if (!city) { stats.textContent = 'Generating…'; return; }
      const s = city.stats;
      stats.textContent = `${Math.round(s.residents).toLocaleString('en-GB')} residents · ${s.dwellings.toLocaleString('en-GB')} dwellings · ${s.plots.toLocaleString('en-GB')} plots · generated in ${(s.genMs / 1000).toFixed(1)} s`;
    },
    showStop(info) {
      panel.textContent = '';
      if (!info) { panel.hidden = true; return; }
      panel.hidden = false;
      const h = el('h2');
      h.textContent = info.label;
      panel.append(h);
      const rows: [string, string][] = [['Type', info.underground ? 'Underground' : 'Surface']];
      for (const r of info.routes) {
        const parts = [`every ${r.every} min`];
        if (r.prev) parts.push(`← ${r.prev}`);
        if (r.next) parts.push(`${r.next} →`);
        rows.push([r.name, parts.join(' · ')]);
      }
      if (info.street) rows.push(['Entrance', info.street]);
      const dl = el('dl');
      for (const [k, v] of rows) {
        const dt = el('dt'); dt.textContent = k;
        const dd = el('dd'); dd.textContent = v;
        dl.append(dt, dd);
      }
      panel.append(dl);
    },
    showPlot(plot, city) {
      panel.textContent = '';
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
