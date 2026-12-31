import { formatAddress, homeAddress } from '../gen/addressing';
import type { Vec2 } from '../core/geom';
import type { City, Plot } from '../model/types';
import { GONE_LINE } from '../game/cluedata';
import type { AnswerOf, ClueNote, GameAction, StaffAnswer, TalkAnswer, WhoAnswer } from '../game/protocol';
import {
  canAct, carsToFind, chainTo, hold, load, newState, provenTies, record, save, travel, waitUntilEvening, waitUntilMorning, wasMeant, type CaseState, type How,
} from '../game/state';
import type { Journey } from '../transit/planner';
import { caseKey } from './casekey';
import { businessesOf } from './plotinfo';
import { journeyRows } from './transit';
import type { Parked } from './parked';
import type { PlateRead } from './streetview';
import type { HomeSearch, StaffRead } from './ui';

// The case on the page: the case panel (clock, accusation, notebook) and the case's part of a building panel (going
// there, and what can be done on the spot). All it knows is the player's state and the worker's answers.

export interface CaseDeps {
  game<A extends GameAction>(action: A): Promise<AnswerOf<A>>;
  plan(from: Vec2, to: Vec2): Promise<Journey | null>;
  residents(plotId: string): Promise<{ label: string; dwelling: number; people: { id: string }[] }[]>;
  /** The business a person works at (their card, as anyone can read it), or null. */
  workplace(personId: string): Promise<string | null>;
  openPlot(plotId: string): void;
  /** Street view in front of a plot. */
  streetView(plotId: string): void;
  showPerson(id: string): void;
  showSearch(search: HomeSearch): void;
  /** The offered journey, drawn on the map (null to remove it). */
  drawRoute(j: Journey | null): void;
  /** The case has moved on, or there is none any more. */
  changed(): void;
}

export interface CasePanel {
  toggle(): void;
  renderPlot(plot: Plot | null, box: HTMLElement | null): void;
  state(): CaseState | null;
  /** A staff list asked for from the building panel: see UIHooks.caseStaff. */
  staffList(businessId: string): Promise<StaffRead>;
  /** A car's plate checked from street view. */
  checkPlate(carId: string): Promise<PlateRead>;
  /** Settles once a saved case is taken up, or cannot be. */
  ready(): Promise<void>;
  /** The time in the case being played, or null. */
  /** `minute` is that of the day. */
  clock(): { stamp: string; text: string; minute: number } | null;
  /** What stands in these parking spaces now, or null with no case being played. */
  parked(spaces: string[]): Promise<Parked | null>;
  destroy(): void;
}

const DAY = 1440;
/** Which day, counted from 07:00 to 07:00: the mood changes only from one to the next. */
const morningOf = (t: number): number => Math.floor((t - 7 * 60) / DAY);
const two = (n: number): string => String(n).padStart(2, '0');
const timeOfDay = (t: number): string => `${two(Math.floor((t % DAY) / 60))}:${two(t % 60)}`;
const dayOf = (t: number): number => Math.floor(t / DAY) + 1;
const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
/** Day 1 is a Monday. */
const weekday = (t: number): string => WEEK[(dayOf(t) - 1) % 7];

const HOW: Record<How, string> = {
  case: 'named in the case file', testimony: 'spoken of', clue: 'named by a clue', records: 'on a staff list', visit: 'seen at the address', plate: 'from a number plate', calling: 'their car was seen',
};

/** When to look for a car. */
const LOOK = { evenings: 'in the evening', weekdays: 'on a weekday between nine and five', 'most days': 'on most days' } as const;

type Child = Node | string;
function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: { id?: string; cls?: string; text?: string } = {}, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props.id) e.id = props.id;
  if (props.cls) e.className = props.cls;
  if (props.text !== undefined) e.textContent = props.text;
  e.append(...kids);
  return e;
}
function button(text: string, onClick: () => void, props: { id?: string; cls?: string; disabled?: boolean; data?: Record<string, string> } = {}): HTMLButtonElement {
  const b = el('button', { id: props.id, cls: props.cls, text });
  b.type = 'button';
  b.disabled = !!props.disabled;
  Object.assign(b.dataset, props.data ?? {});
  b.addEventListener('click', onClick);
  return b;
}
function link(text: string, cls: string, onClick: () => void): HTMLAnchorElement {
  const a = el('a', { cls, text });
  a.href = '#';
  a.addEventListener('click', (e) => { e.preventDefault(); onClick(); });
  return a;
}
const note = (text: string, cls = 'note'): HTMLParagraphElement => el('p', { cls, text });

/** What is open in the building panel's part, for one plot. */
interface PlotView {
  plotId: string;
  journey?: Journey | null | 'planning';
  homes?: { label: string; dwelling: number; people: { id: string }[] }[];
  who?: WhoAnswer;
  said?: TalkAnswer;
}

export function createCasePanel(root: HTMLElement, city: City, size: number, deps: CaseDeps): CasePanel {
  const panel = el('div', { id: 'casepanel' });
  panel.hidden = true;
  root.append(panel);
  const plots = new Map(city.plots.map((p) => [p.id, p]));
  const key = caseKey(city.seed, size);

  let s: CaseState | null = null;
  let plot: Plot | null = null;
  let box: HTMLElement | null = null;
  let view: PlotView | null = null;
  let message = '';
  /** Which panel the message belongs to: the one whose button was pressed. */
  let where: 'box' | 'panel' = 'panel';
  let busy = false;
  let dead = false;
  let abandoning = false;
  let accused = '';
  let saidOpen = false;
  /** How the ring seems to be taking it, and the day that was last asked. */
  let mood = '';
  let moodDay: number | null = null;
  /** Where the notebook's people work, by person id: null while being asked, and for those with no job. */
  const jobs = new Map<string, string | null>();
  let jobsAsked = 0;
  /** The staff lists read since the detective got here, by business id: reading one again takes no time. */
  const visit = new Map<string, StaffAnswer>();
  /** The cars whose plates were checked since then, likewise. */
  const plates = new Set<string>();
  /** The saved case's ring is not the one this city now gives: the save is dropped and only a new case is offered. */
  let stale: number | null = null;
  let staleWhy = 'This case no longer matches the city; start a new case.';
  /** A saved case is not shown until the worker has confirmed that it still matches. */
  let checking = false;
  /** Settles once the worker holds the ring of the saved case: no action goes before it. */
  let ready: Promise<unknown> = Promise.resolve();

  try {
    const text = localStorage.getItem(key);
    s = text === null ? null : load(text, city.seed, size);
    if (text !== null && !s) {
      // a save of an older game, or a damaged one
      stale = -1;
      localStorage.removeItem(key);
      const seed = (JSON.parse(text) as { file?: { caseSeed?: unknown } } | null)?.file?.caseSeed;
      if (Number.isInteger(seed)) stale = seed as number;
    }
  } catch { /* no storage: the case lasts as long as the page */ }
  if (s) {
    const saved = s.file;
    checking = true;
    ready = deps.game({ kind: 'newCase', caseSeed: saved.caseSeed }).then(async (file) => {
      const matches = file.start.id === saved.start.id;
      // without the mood the case still opens: it is asked again after the next action
      if (matches && !dead) await freshMood().catch(() => {});
      checking = false;
      if (dead) return;
      if (matches) { render(); return; }
      s = null;
      stale = saved.caseSeed;
      try { localStorage.removeItem(key); } catch { /* as above */ }
      render();
    });
    ready.catch((e) => {
      checking = false;
      if (dead || (e instanceof Error && e.message === 'superseded')) return;
      // as for a case that no longer matches, but the save is kept: a reload may yet open it
      s = null;
      stale = saved.caseSeed;
      staleWhy = 'The saved case could not be opened; start a new case.';
      ready = Promise.resolve();
      render();
    });
  }

  function fail(e: unknown): void {
    if (dead || (e instanceof Error && e.message === 'superseded')) return;
    message = `That did not work: ${e instanceof Error ? e.message : String(e)}`;
    render();
  }

  function commit(next: CaseState): void {
    s = next;
    try { localStorage.setItem(key, save(next)); } catch { /* as above */ }
    deps.changed();
  }

  /**
   * Ask for the mood if a 07:00 has passed since it was last asked. Any answer carries it; who is in costs no time, and
   * with no clues held it pins nothing.
   */
  async function freshMood(): Promise<void> {
    if (!s || moodDay === morningOf(s.t)) return;
    const { plotId, t, acts } = s;
    const answer = await deps.game({ kind: 'who', plotId, t, held: [], acts });
    mood = answer.mood;
    moodDay = morningOf(t);
  }

  /** One thing at a time: clicks while the worker is busy are dropped. */
  async function run(job: () => Promise<void>, from: 'box' | 'panel' = 'box'): Promise<void> {
    if (busy || dead) return;
    busy = true;
    abandoning = false;
    message = '';
    where = from;
    panel.dataset.busy = '';
    try {
      await ready;
      await job();
      if (!dead) await freshMood();
    } catch (e) { fail(e); }
    busy = false;
    delete panel.dataset.busy;
    if (!dead) render();
  }

  function clock(): { stamp: string; text: string; minute: number } | null {
    return !s || checking || s.over !== null ? null : { stamp: `${s.file.caseSeed}:${s.t}`, text: `Day ${dayOf(s.t)}, ${weekday(s.t)} ${timeOfDay(s.t)}`, minute: s.t % DAY };
  }

  /** May the player act now? If not, say why. */
  function allowed(): boolean {
    if (!s) return false;
    const c = canAct(s);
    if (!c.ok) message = c.reason;
    return c.ok;
  }

  /** An action of the case, unless it is refused now. */
  function act(job: (now: CaseState) => Promise<void>, from?: 'panel'): Promise<void> {
    return run(async () => {
      if (!allowed()) return;
      await job(s!);
      await refreshWho();
    }, from);
  }

  /** The open "Who's in" list, asked again once time has passed or the place changed. */
  async function refreshWho(): Promise<void> {
    if (!view?.who) return;
    if (!s || view.plotId !== s.plotId || !canAct(s).ok) { view.who = undefined; return; }
    await askWho(view);
  }

  /** Ask who is in, noting whom that shows a held clue to mean. */
  async function askWho(v: PlotView): Promise<WhoAnswer> {
    const action = { kind: 'who', plotId: v.plotId, t: s!.t, held: Object.keys(s!.clues), acts: s!.acts } as const;
    const answer = await deps.game(action);
    if (!dead) {
      commit(record(s!, action, answer));
      v.who = answer;
    }
    return answer;
  }

  function startCase(caseSeed: number): void {
    if (!busy) ready = Promise.resolve(); // a saved case that could not be taken up no longer matters
    void run(async () => {
      const file = await deps.game({ kind: 'newCase', caseSeed });
      if (dead) return;
      commit(newState(file, city.seed, size));
      visit.clear();
      plates.clear();
      moodDay = null;
      mood = '';
      stale = null;
      view = null;
      accused = '';
      deps.drawRoute(null);
      syncView();
    }, 'panel');
  }

  const centre = (p: Plot): Vec2 => ({
    x: p.footprint.reduce((a, v) => a + v.x, 0) / p.footprint.length,
    y: p.footprint.reduce((a, v) => a + v.y, 0) / p.footprint.length,
  });
  const addressOf = (plotId: string): string => { const p = plots.get(plotId); return p ? formatAddress(p) : plotId; };
  const plotLink = (plotId: string, text = addressOf(plotId)): HTMLAnchorElement => link(text, 'plotlink', () => deps.openPlot(plotId));
  /** A link to a plot standing for someone's home. */
  const homeLink = (plotId: string): HTMLAnchorElement => { const p = plots.get(plotId); return plotLink(plotId, p ? homeAddress(p) : plotId); };
  const personLink = (id: string, name: string): HTMLAnchorElement => link(name, 'caseperson', () => deps.showPerson(id));

  // ---- the building panel's part ----

  function syncView(): void {
    if (!plot) { view = null; return; }
    if (view?.plotId !== plot.id) {
      view = { plotId: plot.id };
      deps.drawRoute(null);
    }
  }

  function loadHomes(v: PlotView): void {
    if (v.homes) return;
    v.homes = [];
    deps.residents(v.plotId).then((groups) => {
      if (dead) return;
      v.homes = groups.filter((g) => g.people.length > 0);
      renderBox();
    }).catch(fail);
  }

  function goHere(v: PlotView): void {
    act(async (now) => {
      const from = now.at ?? centre(plots.get(now.plotId)!);
      v.journey = 'planning';
      renderBox();
      try {
        v.journey = await deps.plan(from, centre(plots.get(v.plotId)!));
      } catch (e) {
        v.journey = undefined;
        throw e;
      }
      if (view === v) deps.drawRoute(v.journey);
    });
  }

  function doTravel(v: PlotView, j: Journey): void {
    act(async (now) => {
      commit(travel(now, v.plotId, centre(plots.get(v.plotId)!), j.minutes));
      visit.clear();
      plates.clear();
      v.journey = undefined;
      v.said = undefined;
      deps.drawRoute(null);
      // at the address of a clue still to be settled, look who is in straight away
      const sought = Object.values(s!.clues).some((c) => !c.about && !c.target && c.address?.plotId === v.plotId);
      if (sought && canAct(s!).ok) await askWho(v);
    });
  }

  function talkTo(v: PlotView, id: string): void {
    act(async () => {
      // who first: it pins partial clues, and only those in may be spoken to
      const who = await askWho(v);
      if (![...who.homes, ...who.works].some((g) => g.people.some((p) => p.id === id))) { message = 'They have gone out.'; return; }
      const action = { kind: 'talk', personId: id, held: Object.keys(s!.clues), t: s!.t, acts: s!.acts } as const;
      const answer = await deps.game(action);
      if (dead) return;
      commit(record(s!, action, answer));
      v.said = answer;
    });
  }

  function search(v: PlotView, dwelling: number): void {
    act(async () => {
      const action = { kind: 'search', plotId: v.plotId, dwelling, identified: Object.keys(s!.people), t: s!.t, acts: s!.acts } as const;
      const answer = await deps.game(action);
      if (dead) return;
      if ('refused' in answer) { message = answer.refused; return; }
      // the time passes now; a clue is noted only when it is clicked
      commit(record(s!, action, { ...answer, clues: [] }));
      showFound({ plotId: v.plotId, dwelling, view: answer }, answer.clues);
    });
  }

  function searchPremises(v: PlotView, businessId: string): void {
    void act(async () => {
      const action = { kind: 'premises', businessId, identified: Object.keys(s!.people), t: s!.t, acts: s!.acts } as const;
      const answer = await deps.game(action);
      if (dead) return;
      if ('refused' in answer) { message = answer.refused; return; }
      commit(record(s!, action, { ...answer, clues: [] }));
      showFound({ plotId: v.plotId, dwelling: 0, premises: true, view: answer }, answer.clues);
    });
  }

  /** Open a searched place's plan, where its clues can be noted. */
  function showFound(found: Omit<HomeSearch, 'held' | 'hold'>, clues: ClueNote[]): void {
    const at = found.premises ? found.view.label : undefined;
    const caseSeed = s!.file.caseSeed;
    deps.showSearch({
      ...found,
      held: (id) => !!s!.clues[id],
      hold: (id) => {
        const c = clues.find((x) => x.id === id);
        if (dead || !c || s!.file.caseSeed !== caseSeed) return;
        commit(hold(s!, c, at));
        render();
      },
    });
  }

  /** Read a staff list on the spot. The first time since getting here takes time; after that it takes none. */
  async function readStaff(businessId: string): Promise<StaffRead> {
    let out: StaffRead = { how: 'refused', reason: '' };
    await run(async () => {
      const again = visit.has(businessId);
      if (!again && !allowed()) { out = { how: 'refused', reason: message }; return; }
      const now = s!;
      const action = { kind: 'staff', businessId, held: Object.keys(now.clues), t: now.t, acts: now.acts } as const;
      const answer = await deps.game(action);
      if (dead) return;
      const next = record(now, action, answer);
      // read before: what it settles with the clues now held is noted, and that is all
      commit(again ? { ...now, people: next.people, clues: next.clues } : next);
      visit.set(businessId, answer);
      out = { how: 'read' };
      if (!again) await refreshWho();
    });
    return out;
  }

  /** Check a car's plate from street view. The first time since getting here takes time; after that it takes none. */
  async function readPlate(carId: string): Promise<PlateRead> {
    let out: PlateRead = { how: 'refused', reason: 'One thing at a time: try again in a moment.' };
    await run(async () => {
      const again = plates.has(carId);
      if (!again && !allowed()) { out = { how: 'refused', reason: message }; return; }
      const now = s!;
      const action = { kind: 'plate', carId, plotId: now.plotId, held: Object.keys(now.clues), identified: Object.keys(now.people), t: now.t, acts: now.acts } as const;
      const answer = await deps.game(action);
      if (dead) return;
      if ('refused' in answer) { out = { how: 'refused', reason: answer.refused, ...(answer.go === undefined ? {} : { go: answer.go }) }; return; }
      const next = record(now, action, answer);
      commit(again ? { ...now, people: next.people, clues: next.clues, cars: next.cars } : next);
      plates.add(carId);
      const k = answer.keeper;
      out = {
        how: 'read', keeper: k ? `Registered to ${k.name}, ${k.label}.` : 'Nobody round here is on record for it.',
        means: answer.identified.length ? `This is the car in your clue. ${k!.name} is in your notebook.`
          : answer.calling && k ? `It is away from home, near ${answer.calling.name}’s. ${k.name} is in your notebook.`
          : wasMeant(now, answer) ? `You were told about this car. ${k!.name} is in your notebook.` : 'Nothing you know points to this car.',
        clock: `Day ${dayOf(s!.t)}, ${timeOfDay(s!.t)}`,
      };
      if (!again) await refreshWho();
    });
    return out;
  }

  /** Ask where the notebook's people work, so that a premises search is offered only where there is cause. */
  function loadJobs(ids: string[]): void {
    const missing = ids.filter((id) => !jobs.has(id));
    if (!missing.length) return;
    for (const id of missing) jobs.set(id, null);
    jobsAsked++;
    panel.dataset.jobs = '';
    const answered = (): void => { if (!--jobsAsked) delete panel.dataset.jobs; };
    Promise.all(missing.map((id) => deps.workplace(id).then((b) => { jobs.set(id, b); })))
      .then(() => { answered(); if (!dead) renderBox(); })
      .catch(() => { answered(); for (const id of missing) jobs.delete(id); }); // asked again when the panel is next drawn
  }

  function whoList(v: PlotView, who: WhoAnswer): HTMLElement {
    const list = el('div', { cls: 'wholist' });
    const group = (label: string, people: { id: string; name: string }[], usually: string[], empty: string): void => {
      list.append(el('p', { cls: 'note', text: label }));
      // word that someone has left town is a sentence of its own, not a time to call
      const times = usually.filter((l) => l !== GONE_LINE);
      if (times.length < usually.length) list.append(note(GONE_LINE));
      if (!people.length) {
        list.append(note(times.length ? `${empty} Someone is usually in ${times.join('; ')}.` : empty));
        return;
      }
      const ul = el('ul', { cls: 'who' });
      for (const p of people) ul.append(el('li', {}, personLink(p.id, p.name), ' ', button('Talk', () => talkTo(v, p.id), { cls: 'talk', data: { person: p.id } })));
      list.append(ul);
    };
    for (const h of who.homes) group(h.label, h.people, h.usuallyIn, 'Nobody is in.');
    for (const w of who.works) group(w.name, w.people, w.usuallyIn, 'Nobody is at work.');
    if (!who.homes.length && !who.works.length) list.append(note('Nobody lives or works here.'));
    return list;
  }

  function renderBox(): void {
    if (!box) return;
    // rebuilding must not move the reader: the building panel is what scrolls
    const host = box.parentElement, top = host?.scrollTop ?? 0;
    fillBox(box);
    if (host) host.scrollTop = top;
  }

  function fillBox(box: HTMLElement): void {
    box.textContent = '';
    box.classList.remove('homes');
    if (panel.hidden || checking || !s || !plot || !view) return;
    const v = view;
    box.append(el('h3', { text: 'Case' }));
    const can = canAct(s);
    if (!can.ok) box.append(note(can.reason, 'note warn'));
    if (message && where === 'box' && (can.ok || message !== can.reason)) box.append(note(message, 'note warn'));

    if (v.plotId !== s.plotId) {
      box.append(button('Go here', () => goHere(v), { cls: 'gobtn', disabled: !can.ok }));
      if (v.journey === 'planning') box.append(note('Planning…'));
      else if (v.journey !== undefined) {
        const ol = el('ol', { cls: 'legs' });
        for (const r of journeyRows(v.journey, city)) ol.append(el('li', { text: r }));
        box.append(ol);
        const j = v.journey;
        if (j) box.append(button(`Travel (${Math.ceil(j.minutes)} min)`, () => doTravel(v, j), { cls: 'travelbtn', disabled: !can.ok }));
      }
      return;
    }

    box.append(note('You are here.'));
    box.append(button('Who’s in', () => act(async () => { await askWho(v); }), { cls: 'whobtn', disabled: !can.ok }));
    if (v.said) {
      const said = el('div', { cls: 'said' }, el('p', {}, `${v.said.from.name}: ${v.said.text}`));
      if (v.said.confirms.length) said.append(note('That confirms what you hold.'));
      box.append(said);
    }
    if (v.who) box.append(whoList(v, v.who));

    loadHomes(v);
    if (v.homes?.length) {
      box.classList.add('homes'); // these rows stand in for the panel's own list of flats
      box.append(el('h3', { text: 'Homes' }));
      const known = s.people;
      const cause = v.homes.map((h) => h.people.some((p) => known[p.id]));
      if (cause.includes(false)) box.append(note('You have no cause to search a home unless someone you know of lives in it.'));
      const ul = el('ul');
      v.homes.forEach((h, i) => {
        ul.append(el('li', {}, `${h.label} `, button('Search', () => search(v, h.dwelling),
          { cls: 'search', disabled: !can.ok || !cause[i], data: { dwelling: String(h.dwelling), label: h.label } })));
      });
      box.append(ul);
    }

    const firms = businessesOf(city, v.plotId);
    if (firms.length) {
      box.append(el('h3', { text: 'Workplaces' }));
      const known = Object.keys(s.people);
      loadJobs(known);
      const worked = new Set(known.map((id) => jobs.get(id)));
      if (firms.some((b) => !worked.has(b.id))) box.append(note('You have no cause to search premises unless someone you know of works there.'));
      for (const b of firms) {
        box.append(el('p', {}, `${b.name} `,
          button('Staff list', () => void readStaff(b.id), { cls: 'staffbtn', disabled: !can.ok, data: { business: b.id } }), ' ',
          button('Search premises', () => searchPremises(v, b.id), { cls: 'premisesbtn', disabled: !can.ok || !worked.has(b.id), data: { business: b.id } })));
        const list = visit.get(b.id);
        if (!list) continue;
        const ul = el('ul', { cls: 'stafflist' });
        for (const p of list.people) ul.append(el('li', {}, personLink(p.id, p.name), ` — ${p.jobTitle}${s.people[p.id] ? ' ✓' : ''}`));
        if (!list.people.length) ul.append(el('li', { text: 'No staff.' }));
        box.append(ul);
      }
    }
  }

  // ---- the case panel ----

  /**
   * The proven ties as a graph: one person to a row, in the order they joined the notebook, their name below the dot.
   * A tie leaves its row sideways and runs down a lane beside the names, left or right, so that no line crosses one.
   */
  function graph(now: CaseState): SVGSVGElement {
    const ties = provenTies(now);
    const tied = new Set([now.file.start.id, ...ties.flatMap((t) => [t.a, t.b])]);
    const ids = Object.keys(now.people).filter((id) => tied.has(id));
    const W = 260, X = W / 2, ROW = 32;
    const y = (k: number): number => 10 + k * ROW;
    const NS = 'http://www.w3.org/2000/svg';
    const make = <K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] => {
      const e = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
      return e;
    };
    const svg = make('svg', { viewBox: `0 0 ${W} ${y(ids.length - 1) + 24}` });
    const spans = ties.map((t) => [ids.indexOf(t.a), ids.indexOf(t.b)].sort((a, b) => a - b))
      .sort(([a, b], [c, d]) => (b - a) - (d - c) || a - c);
    /** The rows each lane has taken: even lanes on the left, odd on the right, further out as they go. */
    const lanes: number[][][] = [];
    for (const [a, b] of spans) {
      let n = lanes.findIndex((l) => l.every(([c, d]) => b < c || a > d));
      if (n < 0) n = lanes.push([]) - 1;
      lanes[n].push([a, b]);
      const x = X + (n % 2 ? 1 : -1) * (66 + 9 * Math.min(6, Math.floor(n / 2)));
      svg.append(make('path', { class: 'tie', d: `M${X} ${y(a)}H${x}V${y(b)}H${X}`, fill: 'none', stroke: '#5b8fc0', 'stroke-width': 2 }));
    }
    ids.forEach((id, k) => {
      svg.append(make('circle', { cx: X, cy: y(k), r: 6, fill: id === now.file.start.id ? '#d2461e' : '#5b8fc0' }));
      const label = make('text', { x: X, y: y(k) + 16, 'text-anchor': 'middle' });
      label.textContent = now.people[id].name;
      svg.append(label);
    });
    return svg;
  }

  function clueRow(now: CaseState, c: CaseState['clues'][string]): HTMLLIElement {
    const li = el('li', {}, `“${c.what}” — ${c.at === undefined ? `${c.owner.name}’s home` : `back room at ${c.at} (${c.owner.name}’s)`}. `);
    const means = c.about?.id ?? c.target;
    if (c.about) li.append('Names ', personLink(c.about.id, c.about.name), '. ');
    else if (c.target) li.append('Means ', personLink(c.target, now.people[c.target]?.name ?? c.target), '. ');
    else if (c.firm !== null) {
      li.append(`Who? Go to ${c.firm} and read its staff list`);
      city.businesses.filter((b) => b.name === c.firm).forEach((b, i) => li.append(i ? ', ' : ': ', plotLink(b.plotId)));
      li.append('. ');
    } else if (c.car) {
      const at = (plotId: string): Child[] => [plotLink(plotId), ' · ', link('Street view', 'streetlink', () => deps.streetView(plotId))];
      const { street, near, plotId, when, other } = c.car;
      li.append(`Whose? Find the car on ${street} near ${near} ${LOOK[when]}, and check its plate: `, ...at(plotId), '. ');
      if (other) li.append(`At other times look on ${other.street} near ${other.near}: `, ...at(other.plotId), '. ');
    }
    else if (c.address) li.append('Who? Visit ', plotLink(c.address.plotId, c.address.label), ' when they are in, and check Who’s in. ');
    li.append(el('span', { cls: 'note', text: c.confirmed ? 'Confirmed.' : 'Not confirmed: talk to either of them.' }));
    if (c.confirmed && means) li.className = 'settled';
    return li;
  }

  function notebook(now: CaseState): HTMLElement {
    const nb = el('div', { id: 'notebook' }, el('h3', { text: 'Notebook' }), graph(now));
    const ties = el('ul', { cls: 'ties' });
    for (const t of provenTies(now)) {
      const a = now.people[t.a], b = now.people[t.b], at = now.clues[t.clue].at;
      ties.append(el('li', {}, personLink(t.b, b.name), ' — tied to ', personLink(t.a, a.name),
        el('span', { cls: 'note', text: ` (${HOW[b.how]}; ${at === undefined ? `clue at ${a.name}’s home` : `${a.name}’s clue — back room at ${at}`}, confirmed by testimony)` })));
    }
    nb.append(el('h3', { text: 'Proven ties' }), ties.childElementCount ? ties : note('None yet.'));

    const people = el('ul', { cls: 'people' });
    for (const [id, p] of Object.entries(now.people)) {
      people.append(el('li', {}, personLink(id, p.name), el('span', { cls: 'note', text: ` — ${HOW[p.how]}${p.near === undefined ? '' : ` near ${p.near}’s home`}; ` }), homeLink(p.plotId),
        ...(now.cars[id] ? [el('span', { cls: 'note car', text: `; car: ${now.cars[id].words}, ${now.cars[id].plate}` })] : [])));
    }
    const met = new Map(now.log.filter((l) => !now.people[l.from.id]).map((l) => [l.from.id, l.from]));
    for (const p of met.values()) people.append(el('li', {}, personLink(p.id, p.name), el('span', { cls: 'note', text: ' — spoken to; ' }), homeLink(p.plotId)));
    nb.append(el('h3', { text: 'People' }), people);

    const wanted = carsToFind(now);
    if (wanted.length) {
      const cars = el('ul', { cls: 'cars' });
      for (const { car, from } of wanted) {
        cars.append(el('li', {}, `The ${car.words}, plate ending ${car.ends}: ${car.street} near ${car.near}, ${car.when}. `, plotLink(car.plotId), ' · ',
          link('Street view', 'streetlink', () => deps.streetView(car.plotId)), el('span', { cls: 'note', text: ` — ${from.name} spoke of it` })));
      }
      nb.append(el('h3', { text: 'Cars to look out for' }), cars);
    }

    const clues = el('ul', { cls: 'clues' });
    for (const c of Object.values(now.clues)) clues.append(clueRow(now, c));
    nb.append(el('h3', { text: 'Clues' }), clues.childElementCount ? clues : note('None yet.'));

    if (now.log.length) {
      const ul = el('ul');
      for (const l of [...now.log].reverse()) ul.append(el('li', { text: `Day ${dayOf(l.t)}, ${timeOfDay(l.t)} — ${l.from.name}: ${l.text}` }));
      const d = el('details', {}, el('summary', { text: 'What people said' }), ul);
      d.open = saidOpen;
      d.addEventListener('toggle', () => { saidOpen = d.open; });
      nb.append(d);
    }
    return nb;
  }

  function accusePicker(now: CaseState): HTMLElement {
    const select = el('select', { id: 'accusesel' });
    select.setAttribute('aria-label', 'Accuse whom');
    select.append(new Option('Accuse…', ''));
    for (const [id, p] of Object.entries(now.people)) select.append(new Option(p.name, id));
    select.value = now.people[accused] ? accused : '';
    const go = button('Accuse', () => act(async (st) => {
      const id = accused, chain = chainTo(st, id);
      if (!chain) { message = `You have no proven chain to ${st.people[id].name} yet.`; return; }
      const action = {
        kind: 'accuse', personId: id, chain,
        confirmedClues: Object.values(st.clues).filter((c) => c.confirmed).map((c) => c.id), acts: st.acts,
      } as const;
      const answer = await deps.game(action);
      if (dead) return;
      commit(record(s!, action, answer));
      message = answer.won ? `Case solved. ${answer.reason}` : `Wrong. ${answer.reason} Three days are lost.`;
    }, 'panel'), { id: 'accusebtn', disabled: !select.value || !canAct(now).ok });
    select.addEventListener('change', () => { accused = select.value; go.disabled = !select.value || !canAct(s!).ok; });
    return el('div', { cls: 'row' }, select, go);
  }

  function render(): void {
    renderBox();
    const scroll = panel.scrollTop;
    panel.textContent = '';
    panel.append(el('h2', { text: 'The case' }));
    if (!s && stale !== null) {
      const next = stale + 1;
      panel.append(el('p', { id: 'casemsg', cls: 'warn', text: staleWhy }),
        button('New case', () => startCase(next), { id: 'casenew' }));
      return;
    }
    if (!s || checking) {
      panel.append(note(message || 'Opening the case file…', message ? 'note warn' : 'note'));
      return;
    }
    const left = s.over === 'lost' ? 0 : Math.max(0, dayOf(s.file.endsAt) - dayOf(s.t) + 1);
    panel.append(el('p', { id: 'casetime', text: `Day ${dayOf(s.t)}, ${weekday(s.t)} ${timeOfDay(s.t)} — ${left} ${left === 1 ? 'day' : 'days'} left` }));
    if (mood) panel.append(el('p', { id: 'casemood', text: mood }));
    panel.append(el('p', { id: 'caseplace' }, 'You are at ', plotLink(s.plotId)));
    const f = s.file.start;
    panel.append(el('p', { id: 'casefile' }, 'Case file: ', personLink(f.id, f.name), ', ', plotLink(f.plotId, f.label)));
    const can = canAct(s);
    if (!can.ok) panel.append(note(can.reason, 'note warn'));
    if (message && where === 'panel') panel.append(el('p', { id: 'casemsg', cls: 'warn', text: message }));
    const now = s;
    const wait = (on: (from: CaseState) => CaseState) => () => void run(async () => {
      if (!s) return;
      commit(on(s));
      await refreshWho();
    }, 'panel');
    const night = !can.ok && s.over === null;
    const evening = s.over === null && s.t % DAY < 18 * 60
      ? [button('Wait until evening', wait(waitUntilEvening), { id: 'caseevening' })] : [];
    panel.append(el('div', { cls: 'row' },
      button(night ? 'Wait until morning' : 'Wait until tomorrow 07:00', wait(waitUntilMorning), { id: 'casewait', disabled: s.over !== null }),
      ...evening,
      button(abandoning ? 'Abandon this case?' : 'New case', () => {
        if (!abandoning && now.over === null) { abandoning = true; render(); return; }
        startCase(now.file.caseSeed + 1);
      }, { id: 'casenew' })));
    panel.append(accusePicker(s), notebook(s));
    panel.scrollTop = scroll;
  }

  return {
    toggle() {
      panel.hidden = !panel.hidden;
      if (panel.hidden) deps.drawRoute(null);
      render();
      if (!panel.hidden && !s && stale === null) startCase(0);
    },
    renderPlot(p, b) {
      plot = p;
      box = b;
      if (p) syncView();
      else deps.drawRoute(null);
      renderBox();
    },
    state: () => s,
    async staffList(businessId) {
      await ready.catch(() => {}); // a saved case is known to stand, or not, only once the worker has its ring
      if (dead || !s || s.over !== null) return { how: 'free' };
      // from elsewhere nothing is settled and nothing is spent: a clue is settled by going there
      if (city.businesses.find((b) => b.id === businessId)?.plotId !== s.plotId) return { how: 'remote' };
      return readStaff(businessId);
    },
    async checkPlate(carId) {
      await ready.catch(() => {});
      return dead || !s || s.over !== null ? { how: 'refused', reason: 'There is no case open.' } : readPlate(carId);
    },
    ready: () => ready.then(() => {}, () => {}),
    clock,
    async parked(spaces) {
      await ready.catch(() => {});
      const c = dead ? null : clock();
      if (!c) return null;
      return { stamp: c.stamp, cars: await deps.game({ kind: 'cars', spaces, t: s!.t, acts: s!.acts }) };
    },
    destroy() {
      dead = true;
      panel.remove();
      if (box) box.textContent = '';
    },
  };
}
