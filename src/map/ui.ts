import { formatAddress, homeAddress } from '../gen/addressing';
import { subUnits } from '../gen/units';
import type { City, Plot } from '../model/types';
import { businessesOf, plotRows } from './plotinfo';
import { LIST_COLLAPSE_OVER, mergeResults, occupationLabel, staffLabel, workplaceLabel } from './peoplepanel';
import type { SearchResult } from './search';
import type { PersonCard } from '../people/query';
import type { HomeView } from '../homes/types';
import { floorSvg, furnitureLabel, roomLabels } from './floorplan';
import { journeyRows, type StopInfo } from './transit';
import { makeStatsLine, TRANSIT_FAILED_NOTE } from './stats';
import type { Journey } from '../transit/planner';

export type PeopleQuery = 'residents' | 'person' | 'staff' | 'neighbours' | 'search' | 'home';

export const SUBUNIT_COLLAPSE_OVER = 6;

export interface UIHooks {
  newCity(input: string): void;
  search(q: string): SearchResult[];
  choose(r: SearchResult): void;
  /** Both ends of the Journey box are chosen. */
  plan(from: SearchResult, to: SearchResult): void;
  /** A route row in the stop panel was picked (its id), or the pick was dropped (null). */
  pickRoute(routeId: string | null): void;
  /** A question for the people register (answered once it is built; rejected "superseded" when the city is replaced). */
  people<T>(query: PeopleQuery, arg: string): Promise<T>;
  /** People matching a search text, as search results (empty when none or when the register is not there). */
  searchPeople(q: string): Promise<SearchResult[]>;
  /** Open a plot's panel, flying the map to it when `fly`. */
  openPlot(plotId: string, fly: boolean): void;
  /** Fly the map to a plot and highlight it, leaving the panel as it is. */
  focusPlot(plotId: string): void;
  /** The toolbar's Street view button: arm or disarm the next map click; returns whether it is armed now. */
  armStreetView(): boolean;
  /** A building panel's Street view link. */
  streetViewPlot(plotId: string): void;
  /** The toolbar's Case button: open or close the case panel. */
  toggleCase(): void;
  /**
   * A building panel's staff list is about to be shown. Null when there is no case to ask. While a case is in progress,
   * whether or not its panel is open, a list read where the detective is takes time and settles clues (the case's own
   * staff list); one read from elsewhere is free and settles nothing.
   */
  caseStaff(businessId: string): Promise<StaffRead> | null;
  /** A building panel has an empty box for the case (both null when that panel is gone). */
  casePlot(plot: Plot | null, box: HTMLElement | null): void;
}

export interface UI {
  setSeed(text: string): void;
  setStats(city: City | null): void;
  showPlot(plot: Plot | null, city: City | null): void;
  /** A person's card in the panel; `back` returns to where it was opened from (no Back link when null). */
  showPerson(id: string, back: (() => void) | null): void;
  /** The station panel, for rail, underground and tram stops alike; null hides it. */
  showStop(info: StopInfo | null): void;
  /** The legs panel; with a status (loading, planning) that is shown in place of the legs. */
  showJourney(j: Journey | null, city: City, status?: string): void;
  /** Empty the From and To boxes and forget their choices (a new city: the old places mean nothing there). */
  resetJourney(): void;
  /** The network or the planner failed after the map appeared: say so beside the stats. */
  setTransitFailed(message: string): void;
  /** Show the Street view button as armed (or not). */
  setStreetArmed(on: boolean): void;
  /** A searched home's floor plan, with the clue things marked. */
  showSearch(search: HomeSearch): void;
}

/** What came of asking for a staff list during a case: 'free' when no case is in progress after all. */
export type StaffRead = { how: 'free' | 'remote' | 'read' } | { how: 'refused'; reason: string };

export interface HomeSearch {
  plotId: string;
  dwelling: number;
  /** A business's back room, not anyone's home. */
  premises?: boolean;
  view: Omit<HomeView, 'things'> & { things: (HomeView['things'][number] & { clue?: string; taken?: true })[] };
  held(clue: string): boolean;
  hold(clue: string): void;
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
export function attachSearch(input: HTMLInputElement, search: (q: string) => SearchResult[], onChoose: (r: SearchResult) => void, dropId?: string, more?: (q: string) => Promise<SearchResult[]>): HTMLDivElement {
  const wrap = el('div', undefined, 'searchwrap');
  const drop = el('div', dropId, 'results');
  drop.hidden = true;
  input.autocomplete = 'off';
  wrap.append(input, drop);
  let results: SearchResult[] = [];
  let active = -1;
  /** Counts keystrokes and closes: a late answer for an older text is dropped. */
  let gen = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const closeDrop = (): void => { gen++; clearTimeout(timer); drop.hidden = true; drop.textContent = ''; results = []; active = -1; };
  const choose = (r: SearchResult): void => { closeDrop(); input.value = r.label; onChoose(r); };
  const highlight = (): void => {
    [...drop.children].forEach((c, i) => c.classList.toggle('active', i === active));
  };
  const render = (): void => {
    drop.textContent = '';
    drop.hidden = results.length === 0;
    results.forEach((r) => {
      const row = el('div', undefined, r.personId !== undefined ? 'row person' : 'row');
      row.textContent = r.label;
      row.addEventListener('mousedown', (e) => { e.preventDefault(); choose(r); });
      drop.append(row);
    });
    highlight();
  };
  input.addEventListener('input', () => {
    const mine = ++gen;
    clearTimeout(timer);
    results = search(input.value);
    active = -1;
    render();
    const q = input.value;
    // people come from the worker: after the places, without holding them back
    if (more && q.trim().length >= 2) {
      timer = setTimeout(() => {
        more(q).then((extra) => {
          if (mine !== gen || extra.length === 0) return;
          results = mergeResults(results, extra);
          render();
        }, () => {});
      }, 150);
    }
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
  // unless it is being used again by then
  input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input) closeDrop(); }, 100));
  return wrap;
}

export function createUI(root: HTMLElement, hooks: UIHooks): UI {
  const bar = el('div', 'bar');
  const seed = el('input', 'seed');
  seed.type = 'text';
  seed.placeholder = 'Seed';
  seed.setAttribute('aria-label', 'Seed');
  const cityName = el('span', 'cityname');
  const btn = el('button', 'newcity');
  btn.textContent = 'New city';
  const search = el('input', 'search');
  search.type = 'search';
  search.placeholder = 'Search address, street, district or station';
  search.setAttribute('aria-label', 'Search');
  const journeyBtn = el('button', 'journeybtn');
  journeyBtn.textContent = 'Journey';
  const streetBtn = el('button', 'streetbtn');
  streetBtn.textContent = 'Street view';
  streetBtn.title = 'Then click a street on the map';
  streetBtn.addEventListener('click', () => { streetBtn.classList.toggle('armed', hooks.armStreetView()); });
  const stats = el('div', 'stats');
  const statsLine = makeStatsLine();
  const panel = el('div', 'panel');
  /** Whether a route row in the panel is picked: replacing or hiding the panel drops the pick. */
  let pickedHere = false;
  /** Counts panel renders: an answer for a panel that has since been replaced (or a city that is gone) is dropped. */
  let panelSeq = 0;
  /** The floor plan overlay (over the map, not inside the narrow panel); `closeHome` hides it and drops any pending answer. */
  const overlay = el('div', 'floorplan');
  overlay.hidden = true;
  let homeSeq = 0;
  function closeHome(): void { homeSeq++; overlay.hidden = true; overlay.textContent = ''; }
  const clearPanel = (): void => {
    panelSeq++;
    closeHome();
    hooks.casePlot(null, null);
    panel.textContent = '';
    if (pickedHere) { pickedHere = false; hooks.pickRoute(null); }
  };
  panel.hidden = true;
  const searchWrap = attachSearch(search, hooks.search, hooks.choose, 'results', hooks.searchPeople);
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

  const caseBtn = el('button', 'casebtn');
  caseBtn.textContent = 'Case';
  caseBtn.addEventListener('click', () => hooks.toggleCase());

  bar.append(seed, cityName, btn, searchWrap, journeyBtn, streetBtn, caseBtn);
  root.append(bar, jbox, stats, panel, overlay);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.hidden) closeHome(); });
  // a click on the backdrop (outside the plan's box) closes it too
  overlay.addEventListener('click', (e) => { if (e.target === overlay) closeHome(); });

  const submitSeed = (): void => hooks.newCity(seed.value);
  btn.addEventListener('click', submitSeed);
  seed.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitSeed(); });

  const isSuperseded = (e: unknown): boolean => e instanceof Error && e.message === 'superseded';
  const link = (text: string, cls: string, onClick: () => void, data?: Record<string, string>): HTMLAnchorElement => {
    const a = el('a', undefined, cls);
    a.href = '#';
    a.textContent = text;
    if (data) Object.assign(a.dataset, data);
    a.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
    return a;
  };
  const personLink = (id: string, text: string, open: () => void): HTMLAnchorElement => link(text, 'person', open, { person: id });
  const note = (text: string, cls = 'note'): HTMLParagraphElement => { const p = el('p', undefined, cls); p.textContent = text; return p; };

  /** A home's floor plan in the overlay: floor tabs for a house, the rooms, and the belongings of the room picked. */
  const openHome = (plotId: string, dwelling: number, search?: HomeSearch): void => {
    closeHome();
    const seq = homeSeq;
    overlay.hidden = false;
    const box = el('div', undefined, 'fpbox');
    const head = el('div', undefined, 'fphead');
    const title = el('h2');
    title.textContent = 'Floor plan';
    const x = el('button', undefined, 'fpclose');
    x.type = 'button'; x.textContent = '✕'; x.title = 'Close'; x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', closeHome);
    head.append(title, x);
    box.append(head, note('Loading…'));
    overlay.append(box);
    const found: Promise<HomeSearch['view'] | null> = search ? Promise.resolve(search.view) : hooks.people<HomeView | null>('home', `${plotId}|${dwelling}`);
    found.then((view) => {
      if (seq !== homeSeq) return;
      box.textContent = '';
      box.append(head);
      if (!view) { box.append(note('This home is not available.')); return; }
      title.textContent = view.label;
      let floor = view.floors[0], room: string | undefined;
      const clues = search ? search.view.things.filter((t) => t.clue !== undefined) : [];
      /** The signs that someone's things are gone. */
      const taken = search ? search.view.things.filter((t) => t.taken) : [];
      if (clues.length || taken.length) {
        room = (clues[0] ?? taken[0]).room;
        floor = view.rooms.find((r) => r.id === room)?.floor ?? floor;
      }
      /** A clue thing: its tag, and a button to note it. */
      const clueItem = (t: HomeSearch['view']['things'][number]): Node[] => {
        const id = t.clue!;
        const tag = el('span', undefined, 'cluetag');
        tag.textContent = 'clue';
        const b = el('button', undefined, 'cluebtn');
        b.type = 'button';
        b.dataset.clue = id;
        b.textContent = t.what;
        if (search!.held(id)) b.classList.add('held');
        b.title = search!.held(id) ? 'In your notebook' : 'Note this clue';
        b.addEventListener('click', () => { search!.hold(id); draw(); });
        return [tag, document.createTextNode(' '), b];
      };
      const tabs = el('div', undefined, 'fptabs');
      const body = el('div', undefined, 'fpbody');
      const plan = el('div', undefined, 'fpplan');
      const side = el('div', undefined, 'fpside');
      body.append(plan, side);
      box.append(tabs, body);
      const back = (): void => openHome(plotId, dwelling, search);
      if (search?.premises) room = view.rooms[0].id;
      const labels = search?.premises ? { [view.rooms[0].id]: 'Back room' } : roomLabels(view);
      const roomName = (id: string): string => labels[id] ?? id;
      const draw = (): void => {
        plan.innerHTML = floorSvg(view, floor, { selectedRoom: room, labels });
        tabs.textContent = '';
        if (view.floors.length > 1) {
          for (const f of view.floors) {
            const b = el('button', undefined, f === floor ? 'fptab on' : 'fptab');
            b.type = 'button'; b.dataset.floor = String(f);
            b.textContent = f === 0 ? 'Ground floor' : `Floor ${f}`;
            b.addEventListener('click', () => { floor = f; room = undefined; draw(); });
            tabs.append(b);
          }
        }
        side.textContent = '';
        if (search) {
          const hc = el('h3'); hc.textContent = 'Clues';
          side.append(hc);
          for (const t of taken) {
            const owner = view.people.find((p) => p.index === t.owner)!;
            side.append(note(`Something has been taken away (from ${owner.name}’s things)`, 'note takenline'));
          }
          if (!clues.length) { if (!taken.length) side.append(note('Nothing here that points anywhere.')); }
          else {
            side.append(note('Click a clue to note it.'));
            const ul = el('ul', undefined, 'plain cluelist');
            for (const t of clues) { const li = el('li'); li.append(...clueItem(t)); if (search.held(t.clue!)) li.append(' ✓'); ul.append(li); }
            side.append(ul);
          }
        }
        const hp = el('h3'); hp.textContent = search?.premises ? 'Whose things' : 'Residents';
        const ul = el('ul', undefined, 'plain residentlist');
        for (const p of view.people) {
          const li = el('li');
          li.append(personLink(p.id, p.name, () => { closeHome(); hooks.focusPlot(plotId); showPerson(p.id, back); }), ` (${p.age})`);
          const sl = view.rooms.find((r) => r.sleeps.includes(p.index));
          if (sl) li.append(` — sleeps in the ${roomName(sl.id).toLowerCase()}`);
          ul.append(li);
        }
        if (view.people.length || !search?.premises) side.append(hp, ul);
        const hr = el('h3');
        hr.textContent = room ? roomName(room) : 'Rooms';
        side.append(hr);
        if (!room) { side.append(note('Click a room to see what is in it.')); return; }
        const items = view.things.filter((t) => t.room === room);
        const furn = view.furniture.filter((f) => f.room === room).map((f) => furnitureLabel(f.kind));
        if (furn.length) side.append(note(`Furniture: ${furn.join(', ')}`));
        const list = el('ul', undefined, 'plain belongings');
        for (const t of items) {
          const li = el('li');
          const clue = search ? (t as HomeSearch['view']['things'][number]).clue : undefined;
          const m = t.mentions && view.mentionLabels[`${t.mentions.kind}:${t.mentions.index}`];
          const at = m ? t.what.indexOf(m.label) : -1;
          const go = (): void => {
            if (!m) return;
            closeHome();
            if (m.id && m.plotId) { hooks.focusPlot(m.plotId); showPerson(m.id, back); } else if (m.plotId) hooks.openPlot(m.plotId, true);
          };
          if (clue !== undefined) li.append(...clueItem(t));
          else if (m && at >= 0) li.append(t.what.slice(0, at), link(m.label, m.id ? 'mention person' : 'mention business', go), t.what.slice(at + m.label.length));
          else { li.append(t.what); if (m) li.append(' — ', link(m.label, m.id ? 'mention person' : 'mention business', go)); }
          const owner = t.owner === undefined ? undefined : view.people.find((p) => p.index === t.owner);
          if (owner) li.append(` (${owner.name})`);
          list.append(li);
        }
        if (!items.length) list.append(note('Nothing in particular.'));
        side.append(list);
      };
      plan.addEventListener('click', (e) => {
        const r = (e.target as Element).closest('[data-room]') as SVGElement | null;
        if (!r) return;
        room = r.dataset.room;
        draw();
      });
      draw();
    }).catch((e) => {
      if (seq !== homeSeq || isSuperseded(e)) return;
      box.textContent = '';
      box.append(head, note('This home is not available.'));
    });
  };

  /** A person's card; `back` goes to the view it was opened from. */
  const showPerson = (id: string, back: (() => void) | null): void => {
    clearPanel();
    panel.hidden = false;
    const seq = panelSeq;
    const top = (): void => { if (back) panel.append(link('← Back', 'back', back)); };
    top();
    panel.append(note('Loading…'));
    const fail = (e: unknown): void => {
      if (seq !== panelSeq || isSuperseded(e)) return;
      panel.textContent = '';
      top();
      panel.append(note('This person is not available.'));
    };
    hooks.people<PersonCard | null>('person', id).then((card) => {
      if (seq !== panelSeq) return; // another panel, or a new city, has taken over
      if (!card) { fail(new Error('none')); return; }
      panel.textContent = '';
      top();
      const again = (): void => showPerson(card.id, back);
      const open = (pid: string, plotId: string): void => { hooks.focusPlot(plotId); showPerson(pid, again); };
      const h = el('h2');
      h.textContent = card.name;
      h.dataset.person = card.id;
      const card_ = el('div', undefined, 'card');
      const dl = el('dl');
      const row = (k: string, v: string | Node): void => {
        const dt = el('dt'); dt.textContent = k;
        const dd = el('dd'); dd.append(v);
        dl.append(dt, dd);
      };
      row('Age', `${card.age}`);
      row('Occupation', occupationLabel(card.occupation));
      const homeCell = el('span');
      homeCell.append(link(card.home.label, 'home', () => hooks.openPlot(card.home.plotId, true), { plot: card.home.plotId }), ' · ',
        link('Floor plan', 'floorlink', () => openHome(card.home.plotId, card.home.dwelling), { plot: card.home.plotId, dwelling: String(card.home.dwelling) }));
      row('Home', homeCell);
      if (card.work) {
        const w = card.work;
        const dd = el('span');
        dd.append(link(workplaceLabel(w), 'workplace', () => hooks.openPlot(w.plotId, true), { plot: w.plotId }), ` — ${w.jobTitle}`);
        row('Works at', dd);
        row('Colleagues', String(card.workmates));
      }
      if (card.study) {
        const st = card.study;
        row('Studies at', st.plotId ? link(st.name, 'workplace', () => hooks.openPlot(st.plotId!, true), { plot: st.plotId }) : st.name);
      }
      card_.append(h, dl);
      const section = (title: string): HTMLUListElement => {
        const hh = el('h3'); hh.textContent = title;
        const ul = el('ul', undefined, 'plain');
        card_.append(hh, ul);
        return ul;
      };
      if (card.household.length) {
        const ul = section('Household');
        for (const m of card.household) {
          const li = el('li');
          li.append(link(m.name, 'member person', () => showPerson(m.id, again), { person: m.id }), ` (${m.role}, ${m.age})`);
          ul.append(li);
        }
      } else card_.append(note('Lives alone', 'note household'));
      if (card.relatives.length) {
        const ul = section('Relatives');
        for (const r of card.relatives) {
          const li = el('li');
          li.append(link(r.name, 'relative person', () => open(r.id, r.plotId), { person: r.id, plot: r.plotId }), ` — ${r.kind}, ${r.label}`);
          ul.append(li);
        }
      }
      panel.append(card_);
    }, fail);
  };

  /** The residents of a plot, per flat (collapsed over LIST_COLLAPSE_OVER homes), filled in when the register answers. */
  const addResidents = (plot: Plot): void => {
    const seq = panelSeq;
    const box = el('div', undefined, 'residents');
    const h = el('h3'); h.textContent = 'Residents';
    box.append(h, note('Residents loading…'));
    panel.append(box);
    const back = (): void => hooks.openPlot(plot.id, false);
    hooks.people<{ label: string; dwelling: number; people: { id: string; name: string; age: number }[] }[]>('residents', plot.id).then((groups) => {
      if (seq !== panelSeq) return;
      box.textContent = '';
      const homes = groups.filter((g) => g.people.length > 0);
      if (homes.length === 0) { box.remove(); return; }
      box.append(h);
      const body = el('div');
      for (const g of homes) {
        const t = el('div', undefined, 'flat');
        if (homes.length > 1 || g.label !== homeAddress(plot)) t.append(`${g.label} · `);
        t.append(link('Floor plan', 'floorlink', () => openHome(plot.id, g.dwelling), { plot: plot.id, dwelling: String(g.dwelling) }));
        body.append(t);
        const ul = el('ul', undefined, 'plain');
        for (const p of g.people) {
          const li = el('li');
          li.append(personLink(p.id, p.name, () => showPerson(p.id, back)), ` (${p.age})`);
          ul.append(li);
        }
        body.append(ul);
      }
      if (homes.length > LIST_COLLAPSE_OVER) {
        const d = el('details');
        const sum = el('summary'); sum.textContent = `${homes.length} homes`;
        d.append(sum, body);
        box.append(d);
      } else box.append(body);
    }, (e) => {
      if (seq !== panelSeq || isSuperseded(e)) return;
      box.textContent = '';
      box.append(h, note('Residents unavailable'));
    });
  };

  /** The businesses of a plot with their staff counts (looked up when shown; collapsed over LIST_COLLAPSE_OVER). */
  const addBusinesses = (plot: Plot, city: City): void => {
    const biz = businessesOf(city, plot.id);
    if (biz.length === 0) return;
    const seq = panelSeq;
    const back = (): void => hooks.openPlot(plot.id, false);
    const ul = el('ul', undefined, 'plain bizlist');
    const loaders: (() => void)[] = [];
    for (const b of biz) {
      const li = el('li', undefined, 'biz');
      const name = el('span'); name.textContent = `${b.name} (${b.trade})`;
      const count = el('span', undefined, 'count');
      li.append(name, ' — ', count);
      count.textContent = '…';
      const staff = el('ul', undefined, 'plain stafflist');
      staff.hidden = true;
      let started = false;
      loaders.push(() => {
        if (started) return;
        started = true;
        hooks.people<{ total: number; people: { id: string; name: string; jobTitle: string }[] }>('staff', b.id).then((a) => {
          if (seq !== panelSeq) return;
          if (a.total === 0) { count.textContent = 'no staff'; return; }
          count.textContent = '';
          const toggle = link(staffLabel(a.total), 'staff', () => {
            const asked = staff.hidden ? hooks.caseStaff(b.id) : null;
            if (!asked) { staff.hidden = !staff.hidden; said.hidden = true; return; }
            void asked.then((r) => {
              if (seq !== panelSeq) return;
              said.textContent = r.how === 'remote' ? 'Go there to read it properly — only a list read on the spot settles a clue.'
                : r.how === 'refused' ? r.reason : '';
              said.hidden = !said.textContent;
              staff.hidden = r.how === 'refused';
            });
          });
          toggle.title = 'During a case, a list read on the spot takes 30 minutes';
          count.append(toggle);
          for (const p of a.people) {
            const s = el('li');
            s.append(personLink(p.id, p.name, () => showPerson(p.id, back)), ` — ${p.jobTitle}`);
            staff.append(s);
          }
          if (a.total > a.people.length) { const more = el('li'); more.textContent = `and ${(a.total - a.people.length).toLocaleString('en-GB')} more`; staff.append(more); }
        }, (e) => {
          if (seq !== panelSeq || isSuperseded(e)) return;
          count.textContent = 'staff unavailable';
        });
      });
      const said = el('p', undefined, 'note staffsaid');
      said.hidden = true;
      li.append(said, staff);
      ul.append(li);
    }
    const h = el('h3'); h.textContent = 'Businesses';
    panel.append(h);
    if (biz.length > LIST_COLLAPSE_OVER) {
      const d = el('details');
      const sum = el('summary'); sum.textContent = `${biz.length} businesses`;
      d.append(sum, ul);
      d.addEventListener('toggle', () => { if (d.open) for (const l of loaders) l(); });
      panel.append(d);
    } else {
      panel.append(ul);
      for (const l of loaders) l();
    }
  };

  return {
    showPerson,
    showSearch(search) { openHome(search.plotId, search.dwelling, search); },
    setSeed(text) { seed.value = text; },
    setStats(city) {
      cityName.textContent = city ? city.name : '';
      if (!city) { statsLine.reset(); stats.title = ''; stats.textContent = 'Generating…'; return; }
      stats.textContent = statsLine.text(city.stats);
      stats.title = statsLine.title();
    },
    setStreetArmed(on) { streetBtn.classList.toggle('armed', on); },
    setTransitFailed(message) {
      if (!statsLine.failed()) stats.textContent += TRANSIT_FAILED_NOTE;
      statsLine.fail(message);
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
      if (info.doorLine) row('Entrance', info.doorLine);
      panel.append(dl);
      const door = info.plotId;
      if (door) {
        const links = el('p', undefined, 'svrow');
        links.append(link('Street view', 'streetlink', () => hooks.streetViewPlot(door)), ' · ',
          link('Building and staff', 'buildinglink', () => hooks.openPlot(door, false)));
        panel.append(links);
      }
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
      const sv = el('p', undefined, 'svrow');
      sv.append(link('Street view', 'streetlink', () => hooks.streetViewPlot(plot.id)));
      const caseBox = el('div', 'caseplot');
      panel.append(sv, caseBox);
      hooks.casePlot(plot, caseBox);
      const units = subUnits(plot);
      if (units.length > 0) {
        const lines = units.map((u) => formatAddress(plot, u));
        const list = el('ul', undefined, 'units');
        for (const l of lines) { const li = el('li'); li.textContent = l; list.append(li); }
        if (lines.length > SUBUNIT_COLLAPSE_OVER) {
          const d = el('details', undefined, 'units');
          const sum = el('summary');
          sum.textContent = `${lines.length} flats`;
          d.append(sum, list);
          panel.append(d);
        } else panel.append(list);
      }
      const dl = el('dl');
      for (const [k, v] of plotRows(plot, city)) {
        if (k === 'Business') continue; // listed below, with their staff
        const dt = el('dt'); dt.textContent = k;
        const dd = el('dd'); dd.textContent = v;
        dl.append(dt, dd);
      }
      panel.append(dl);
      addBusinesses(plot, city);
      if (plot.dwellings > 0 || plot.type === 'halls') addResidents(plot);
    },
  };
}
