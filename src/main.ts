import { seedFromInput } from './core/rng';
import { Camera } from './map/camera';
import { COLORS, SELECT_R_PX } from './map/style';
import { TileCache } from './map/tiles';
import { CityClient, type WorkerLike } from './worker/client';
import type { City, Plot, Street, RailNode, TransitNetwork, TransitRoute, TransitStop } from './model/types';
import { formatAddress } from './gen/addressing';
import { drawLabels } from './map/labels';
import { drawStreet } from './map/highlight';
import { entranceOf, makePicker, makeStationPicker, stationAt, stopAt } from './map/picking';
import { SearchIndex, type SearchResult } from './map/search';
import { createUI } from './map/ui';
import { plotIdOfPerson } from './map/peoplepanel';
import { drawJourney, drawRoute, makeStopPicker, nearerPick, stopInfo } from './map/transit';
import type { Journey } from './transit/planner';
import { showNotice } from './map/notice';
import { caseKey } from './map/casekey';
import type { CasePanel } from './map/casepanel';
import type { CaseState } from './game/state';
import type { DebugRing } from './game/protocol';
import type { PersonCard } from './people/query';
import type { Viewpoint } from './street/types';

declare global {
  interface Window { __cityReady?: boolean; __city?: City; __cam?: Camera; __tiles?: TileCache; __debug?: { sampleAddress(): string; pickedRoute(): string | null; pickedStreet(): string | null; stopLabels(): string[]; openPlot(id: string): void; case?: { state(): CaseState | null; ring(): Promise<DebugRing> } } }
}

const params = new URLSearchParams(location.search);
const seedText = params.get('seed') ?? '1';
const sizeParam = Number(params.get('size'));
const size = sizeParam > 0 && isFinite(sizeParam) ? sizeParam : 15000;

const canvas = document.getElementById('map') as HTMLCanvasElement;
const ctx = canvas.getContext('2d')!;
const progressEl = document.getElementById('progress')!;
const stageEl = document.getElementById('stage')!;
const fillEl = document.getElementById('fill')!;

const cam = new Camera(size);
let dpr = Math.max(1, window.devicePixelRatio || 1);
function resize() {
  dpr = Math.max(1, window.devicePixelRatio || 1);
  const w = window.innerWidth, h = window.innerHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  cam.resize(w, h);
  dirty = true;
}
let dirty = true;
let fitted = false;
let stopNames: string[] = []; // stop names drawn in the last frame
window.addEventListener('resize', resize);
resize();
cam.fit();
window.__cam = cam;

let cache: TileCache | null = null;
let city: City | null = null;
let pick: ((p: { x: number; y: number }) => Plot | null) | null = null;
let pickStation: ((p: { x: number; y: number }, mpp: number, z?: number) => RailNode | null) | null = null;
let index: SearchIndex | null = null;
let selected: Plot | null = null;
/** The street picked in the search box: highlighted until something else is picked or the map is clicked. */
let pickedStreet: Street | null = null;
let pickStop: ((p: { x: number; y: number }, mpp: number, z?: number) => TransitStop | null) | null = null;
/**
 * The selected station: an underground or tram stop, a rail node (whose stop may not have arrived yet), or a subway
 * station's entrance plot before the network has arrived.
 */
let selectedStation: { stop: TransitStop | null; node?: RailNode; plot?: Plot; at: { x: number; y: number } } | null = null;
/** The route picked from a stop's panel, drawn across the map until the panel closes. */
let pickedRoute: TransitRoute | null = null;
let drawnOnce = false;
/** The Street view button is armed: the next map click picks where to drop in. */
let armed = false;
/** The open street view, if any. */
let street: { close(): void; refresh(): void } | null = null;
/** The journey on the map, and the number of the latest plan request (older answers are dropped). */
let journey: Journey | null = null;
let planSeq = 0;
/** The journey to a plot the case panel is offering. */
let caseRoute: Journey | null = null;
/** The case panel of this city, once loaded (its code comes on first use, in its own chunk). */
let casePanel: Promise<CasePanel> | null = null;
let caseNow: CasePanel | null = null;
/** The open building panel and its box for the case. */
let casePlot: [Plot | null, HTMLElement | null] = [null, null];
let sig: number[] = [];

function draw() {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = COLORS.outside;
  ctx.fillRect(0, 0, cam.w, cam.h);
  if (!cache) return;
  const z = cam.zoomLevel(dpr);
  const n = 1 << z;
  const span = size / n;
  const a = cam.toWorld(0, 0), b = cam.toWorld(cam.w, cam.h);
  const tx0 = Math.max(0, Math.floor(a.x / span)), tx1 = Math.min(n - 1, Math.floor(b.x / span));
  const ty0 = Math.max(0, Math.floor(a.y / span)), ty1 = Math.min(n - 1, Math.floor(b.y / span));
  ctx.imageSmoothingEnabled = true;
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const dx0 = Math.floor((tx * span - cam.cx) / cam.mpp + cam.w / 2);
      const dy0 = Math.floor((ty * span - cam.cy) / cam.mpp + cam.h / 2);
      const dx1 = Math.ceil(((tx + 1) * span - cam.cx) / cam.mpp + cam.w / 2);
      const dy1 = Math.ceil(((ty + 1) * span - cam.cy) / cam.mpp + cam.h / 2);
      const img = cache.get(z, tx, ty);
      if (img) { ctx.drawImage(img, dx0, dy0, dx1 - dx0, dy1 - dy0); continue; }
      // Fall back to the nearest cached ancestor, scaled; else to cached children (zooming out).
      const T = cache.tileSize;
      let found = false;
      for (let d = 1; d <= z && !found; d++) {
        const p = cache.peek(z - d, tx >> d, ty >> d);
        if (!p) continue;
        const f = 1 << d;
        const sw = T / f;
        ctx.drawImage(p, (tx & (f - 1)) * sw, (ty & (f - 1)) * sw, sw, sw, dx0, dy0, dx1 - dx0, dy1 - dy0);
        found = true;
      }
      if (!found && z < 9) {
        const mx = (dx0 + dx1) / 2, my = (dy0 + dy1) / 2;
        for (let cy = 0; cy < 2; cy++) {
          for (let cx = 0; cx < 2; cx++) {
            const c = cache.peek(z + 1, tx * 2 + cx, ty * 2 + cy);
            if (!c) continue;
            const ax = cx ? mx : dx0, ay = cy ? my : dy0;
            ctx.drawImage(c, 0, 0, T, T, ax, ay, (cx ? dx1 : mx) - ax, (cy ? dy1 : my) - ay);
          }
        }
      }
    }
  }
  if (city && pickedStreet) drawStreet(ctx, cam, pickedStreet, city);
  if (selected) {
    ctx.beginPath();
    selected.footprint.forEach((v, i) => { const q = cam.toScreen(v.x, v.y); if (i) ctx.lineTo(q.x, q.y); else ctx.moveTo(q.x, q.y); });
    ctx.closePath();
    ctx.fillStyle = 'rgba(91,143,192,0.35)';
    ctx.strokeStyle = '#d2461e';
    ctx.lineWidth = 2;
    ctx.fill();
    ctx.stroke();
  }
  if (city && pickedRoute) drawRoute(ctx, cam, pickedRoute, city);
  if (city && journey) drawJourney(ctx, cam, journey, city);
  if (city && caseRoute) drawJourney(ctx, cam, caseRoute, city);
  if (city) stopNames = drawLabels(ctx, city, cam, selectedStation?.at);
  if (selectedStation) {
    const q = cam.toScreen(selectedStation.at.x, selectedStation.at.y);
    ctx.beginPath();
    ctx.arc(q.x, q.y, SELECT_R_PX, 0, Math.PI * 2);
    ctx.strokeStyle = '#d2461e';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
}

function frame() {
  requestAnimationFrame(frame);
  if (cam.cx !== sig[0] || cam.cy !== sig[1] || cam.mpp !== sig[2] || cam.w !== sig[3] || cam.h !== sig[4]) {
    sig = [cam.cx, cam.cy, cam.mpp, cam.w, cam.h];
    dirty = true;
    cache?.clearPending(); // the draw below re-requests what is visible now
  }
  if (dirty) {
    dirty = false;
    draw();
    if (cache && !drawnOnce) { drawnOnce = true; window.__cityReady = true; }
  }
  if (cache && cache.renderPending(6) > 0) dirty = true;
  else if (cache?.hasPending()) dirty = true;
}
requestAnimationFrame(frame);

// ---- input ----
const pointers = new Map<number, { x: number; y: number }>();
let pinch = 0;
let down: { x: number; y: number; moved: number; multi: boolean } | null = null;
canvas.addEventListener('pointerdown', (e) => {
  if (pointers.size === 0) down = { x: e.clientX, y: e.clientY, moved: 0, multi: false };
  else if (down) down.multi = true;
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  canvas.classList.add('drag');
  if (pointers.size === 2) { const [p, q] = [...pointers.values()]; pinch = Math.hypot(p.x - q.x, p.y - q.y); }
});
canvas.addEventListener('pointermove', (e) => {
  const p = pointers.get(e.pointerId);
  if (!p) return;
  const nx = e.clientX, ny = e.clientY;
  if (down) down.moved = Math.max(down.moved, Math.hypot(nx - down.x, ny - down.y));
  if (pointers.size === 1) {
    cam.panBy(nx - p.x, ny - p.y);
  } else if (pointers.size === 2) {
    const before = [...pointers.values()];
    const cx0 = (before[0].x + before[1].x) / 2, cy0 = (before[0].y + before[1].y) / 2;
    p.x = nx; p.y = ny;
    const [u, v] = [...pointers.values()];
    const d = Math.hypot(u.x - v.x, u.y - v.y);
    const cx1 = (u.x + v.x) / 2, cy1 = (u.y + v.y) / 2;
    if (pinch > 0 && d > 0) cam.zoomAt(d / pinch, cx1, cy1);
    cam.panBy(cx1 - cx0, cy1 - cy0);
    pinch = d;
    dirty = true;
    return;
  }
  p.x = nx; p.y = ny;
  dirty = true;
});
function select(p: Plot | null) {
  pickedStreet = null;
  selected = p;
  selectedStation = null;
  ui.showPlot(p, city);
  dirty = true;
}
function selectStation(n: RailNode) {
  pickedStreet = null;
  selected = null;
  selectedStation = { stop: null, node: n, at: city ? stationAt(city, n) : { x: n.x, y: n.y } };
  ui.showStop(city ? stopInfo(city, null, n) : null);
  dirty = true;
}
function selectStop(s: TransitStop) {
  pickedStreet = null;
  selected = null;
  selectedStation = { stop: s, at: city ? stopAt(city, s) : s.at };
  ui.showStop(city ? stopInfo(city, s) : null);
  dirty = true;
}
/** The station panel for an entrance building. */
function selectEntrance(p: Plot) {
  if (!city || !p.entrance) return;
  const id = p.entrance.stop;
  const n = p.entrance.line === 'rail' ? city.rail.nodes.find((q) => `r${q.id}` === id) : undefined;
  if (n) { selectStation(n); return; }
  const s = city.transit?.stops.find((q) => q.id === id);
  if (s) { selectStop(s); return; }
  pickedStreet = null;
  selected = null;
  selectedStation = { stop: null, plot: p, at: p.entrance.door };
  ui.showStop(stopInfo(city, null, undefined, p));
  dirty = true;
}
const endPointer = (e: PointerEvent) => {
  if (e.type === 'pointerup' && down && !down.multi && down.moved < 4 && pointers.size === 1 && pick) {
    const w = cam.toWorld(e.clientX, e.clientY);
    if (armed) { disarm(); enterStreet((m) => m.viewpointAt(city!, w)); pointers.delete(e.pointerId); down = null; return; }
    // a station or stop marker sits over whatever plot is underneath, so it wins; between the two, the nearer
    const z = cam.zoomLevel(dpr);
    const hit = nearerPick(w, pickStop?.(w, cam.mpp, z) ?? null, pickStation?.(w, cam.mpp, z) ?? null, city ?? undefined);
    if (hit && 'routeIds' in hit) selectStop(hit);
    else if (hit) selectStation(hit);
    else {
      // a station's own building stands for the station
      const p = pick(w);
      if (p?.type === 'underground_entrance' && p.entrance) selectEntrance(p); else select(p);
    }
  }
  if (pointers.size <= 1) down = null;
  pointers.delete(e.pointerId);
  pinch = 0;
  if (pointers.size === 0) canvas.classList.remove('drag');
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
  cam.zoomAt(Math.exp(-dy * 0.0015), e.clientX, e.clientY);
  dirty = true;
}, { passive: false });

// ---- street view (its code and three.js load on first use, in their own chunks) ----
function disarm() {
  armed = false;
  canvas.classList.remove('armed');
  ui.setStreetArmed(false);
}
async function enterStreet(find: (walk: typeof import('./street/walk')) => Viewpoint | null) {
  const c = city;
  if (!c) return;
  const walk = await import('./street/walk');
  if (city !== c) return;
  const vp = find(walk);
  if (!vp) { showNotice('No street near here'); return; }
  const mod = await import('./map/streetview');
  if (city !== c) return;
  street?.close();
  document.getElementById('notice')?.setAttribute('hidden', '');
  street = mod.openStreetView(c, vp, (at) => {
    street = null;
    if (city !== c) return; // a new city came: nothing to centre
    cam.cx = at.x; cam.cy = at.y;
    if (cam.mpp > 1) cam.mpp = 0.5;
    dirty = true;
  }, {
    open: () => (caseNow ? caseNow.state()?.over === null : hasSavedCase()),
    ready: async () => { await (await loadCase()?.catch(() => null))?.ready(); },
    clock: () => caseNow?.clock() ?? null,
    parked: async (spaces) => (await loadCase())?.parked(spaces) ?? null,
    check: async (id) => (await loadCase())?.checkPlate(id) ?? { how: 'refused', reason: 'There is no case open.' },
    go: (id) => goToPlot(id, true, true),
  });
}
window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && armed) disarm(); });

// ---- generation ----
const client = new CityClient(() => new Worker(new URL('./worker/genWorker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike);

const plotCentre = (p: Plot): { x: number; y: number } => ({
  x: p.footprint.reduce((a, v) => a + v.x, 0) / p.footprint.length,
  y: p.footprint.reduce((a, v) => a + v.y, 0) / p.footprint.length,
});

/** Plots by id, built once per city (a city has ~150k plots: no linear scans per lookup). */
const plotMaps = new WeakMap<City, Map<string, Plot>>();
function plotById(c: City, id: string): Plot | undefined {
  let m = plotMaps.get(c);
  if (!m) { m = new Map(c.plots.map((p) => [p.id, p])); plotMaps.set(c, m); }
  return m.get(id);
}

/** Fly to a plot; `show` opens its panel too, otherwise the plot is only highlighted (a person card stays open). */
function goToPlot(plotId: string, fly: boolean, show: boolean) {
  if (!city) return;
  const p = plotById(city, plotId);
  if (!p) return;
  if (fly) cam.flyTo(plotCentre(p), 0.3);
  if (show) select(p);
  else { pickedStreet = null; selected = p; selectedStation = null; dirty = true; }
}

function flyToResult(r: SearchResult) {
  if (!city) return;
  if (r.personId !== undefined) {
    const plotId = r.plotId ?? plotIdOfPerson(r.personId);
    goToPlot(plotId, true, false);
    ui.showPerson(r.personId, () => goToPlot(plotId, false, true));
    return;
  }
  if (r.stopId !== undefined) {
    const s = city.transit?.stops.find((q) => q.id === r.stopId);
    const e = entranceOf(city, r.stopId);
    cam.flyTo(r.at, 0.3);
    if (s) selectStop(s); else if (e) selectEntrance(e.plot); else dirty = true;
    return;
  }
  if (r.stationId !== undefined) {
    const n = city.rail.nodes.find((q) => q.id === r.stationId);
    cam.flyTo(r.at, 0.3);
    if (n) selectStation(n); else dirty = true;
    return;
  }
  if (r.plotId !== undefined) {
    const p = plotById(city, r.plotId) ?? null;
    cam.flyTo(r.at, 0.3);
    select(p);
    return;
  }
  const found = r.streetId === undefined ? undefined : city.streets.find((s) => s.id === r.streetId);
  // the building or station picked before gives way to it
  select(null);
  pickedStreet = found ?? null;
  const line = found ? found.line : city.districts.find((d) => d.id === r.districtId)?.polygon;
  if (!line || line.length === 0) { cam.flyTo(r.at, cam.mpp); dirty = true; return; }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const v of line) { x0 = Math.min(x0, v.x); y0 = Math.min(y0, v.y); x1 = Math.max(x1, v.x); y1 = Math.max(y1, v.y); }
  const mpp = Math.max((x1 - x0) / (cam.w * 0.7), (y1 - y0) / (cam.h * 0.7), 0.3);
  cam.flyTo({ x: (x0 + x1) / 2, y: (y0 + y1) / 2 }, mpp);
  dirty = true;
}

const ui = createUI(document.getElementById('app')!, {
  newCity: (input) => start(input, true),
  search: (q) => index?.search(q) ?? [],
  choose: flyToResult,
  plan: planJourney,
  people: <T>(query: 'residents' | 'person' | 'staff' | 'neighbours' | 'search' | 'home', arg: string) => client.people<T>(query, arg),
  searchPeople: async (q) => {
    const c = city;
    if (!c) return [];
    try {
      const found = await client.people<{ id: string; label: string; plotId: string }[]>('search', q);
      if (city !== c) return []; // a new city came while the worker was looking
      const out: SearchResult[] = [];
      for (const f of found.slice(0, 8)) {
        const p = plotById(c, f.plotId);
        if (p) out.push({ label: f.label, at: plotCentre(p), plotId: f.plotId, personId: f.id });
      }
      return out;
    } catch { return []; } // superseded, or the register failed: places alone
  },
  openPlot: (id, fly) => goToPlot(id, fly, true),
  focusPlot: (id) => goToPlot(id, true, false),
  armStreetView: () => {
    if (street) return false; // already in street view: nothing to arm
    armed = !armed;
    canvas.classList.toggle('armed', armed);
    if (armed) { void import('./map/streetview'); void import('./street/walk'); } // warm the chunks
    return armed;
  },
  // a saved case counts before its panel has been opened, or even loaded
  caseStaff: (id) => (casePanel ?? (hasSavedCase() ? loadCase() : null))?.then((p) => p.staffList(id)) ?? null,
  toggleCase: () => {
    if (!city) { showNotice('The city is still being made'); return; }
    if (caseNow) caseNow.toggle();
    else void loadCase()?.then((p) => p.toggle(), () => showNotice('The case could not be opened'));
  },
  casePlot: (plot, box) => {
    casePlot = [plot, box];
    caseNow?.renderPlot(plot, box);
  },
  streetViewPlot: streetAt,
  pickRoute: (id) => {
    pickedRoute = (id && city?.transit?.routes.find((r) => r.id === id)) || null;
    dirty = true;
  },
});

function streetAt(plotId: string) {
  const p = city && plotById(city, plotId);
  if (p) void enterStreet((w) => w.viewpointFacing(city!, p));
}

function loadCase(): Promise<CasePanel> | null {
  const c = city;
  if (!c) return null;
  casePanel ??= import('./map/casepanel').then(({ createCasePanel }) => {
    if (city !== c) throw new Error('superseded');
    const p = createCasePanel(document.getElementById('app')!, c, size, {
      game: (a) => client.game(a),
      plan: (from, to) => client.plan(from, to),
      residents: (id) => client.people('residents', id),
      workplace: (id) => client.people<PersonCard | null>('person', id).then((card) => card?.work?.businessId ?? null),
      openPlot: (id) => goToPlot(id, true, true),
      showPerson: (id) => { goToPlot(plotIdOfPerson(id), true, false); ui.showPerson(id, () => goToPlot(plotIdOfPerson(id), false, true)); },
      streetView: streetAt,
      showSearch: (s) => ui.showSearch(s),
      drawRoute: (j) => { if (j !== caseRoute) { caseRoute = j; dirty = true; } },
      changed: () => street?.refresh(),
    });
    caseNow = p;
    p.renderPlot(...casePlot);
    return p;
  }).catch((e) => {
    if (city === c) casePanel = null; // try again on the next click
    throw e;
  });
  return casePanel;
}

function hasSavedCase(): boolean {
  try { return !!city && localStorage.getItem(caseKey(city.seed, size)) !== null; } catch { return false; /* no storage */ }
}

/** A saved case is taken up again as soon as its city is back. */
function resumeCase(c: City) {
  if (hasSavedCase()) void loadCase()?.catch(() => {});
}

function planJourney(from: SearchResult, to: SearchResult) {
  if (!city) return;
  const c = city;
  const seq = ++planSeq;
  journey = null;
  // the journey takes the panel: a station selected before no longer owns it (nor is it refreshed when transit arrives)
  pickedStreet = null;
  selected = null;
  selectedStation = null;
  // before the network arrives the worker queues the request and answers once it is built
  ui.showJourney(null, c, c.transit ? 'Planning…' : 'Timetables loading…');
  dirty = true;
  client.plan(from.at, to.at).then((j) => {
    if (seq !== planSeq || city !== c) return;
    journey = j;
    ui.showJourney(j, c);
    dirty = true;
  }, (err) => {
    if (err instanceof Error && err.message === 'superseded') return;
    if (seq !== planSeq || city !== c) return;
    ui.showJourney(null, c, `Planning failed: ${err?.message ?? err}`);
  });
}

/** The network arrives after the map: draw it, search it, and refresh an open station panel. */
function onTransit(t: TransitNetwork) {
  if (!city || !cache || !index) return;
  city.transit = t;
  cache.setTransit(t);
  index.addTransit(t);
  const warm = index;
  setTimeout(() => warm.search('a', 1), 300); // rebuild the index with the stops off the next keystroke
  pickStop = makeStopPicker(city);
  if (selectedStation?.node) selectStation(selectedStation.node);
  else if (selectedStation?.plot) selectEntrance(selectedStation.plot);
  dirty = true;
}

function start(input: string, refit: boolean) {
  const text = input.trim() === '' ? '1' : input.trim();
  const u = new URL(location.href);
  u.searchParams.set('seed', text);
  history.replaceState(null, '', u);
  ui.setSeed(text);
  ui.setStats(null);
  ui.resetJourney();
  select(null);
  caseNow?.destroy();
  casePanel = null; caseNow = null; caseRoute = null;
  progressEl.style.display = '';
  stageEl.textContent = 'Generating city…';
  fillEl.style.width = '0';
  window.__cityReady = false;
  drawnOnce = false;
  const open = street; street = null; disarm();
  cache = null; city = null; pick = null; pickStation = null; pickStop = null; index = null; journey = null; planSeq++; selected = null; selectedStation = null; pickedRoute = null; stopNames = [];
  open?.close(); // after city is null: its onClose finds the old city gone
  dirty = true;
  client.generate(seedFromInput(text), size, (stage, frac) => {
    stageEl.textContent = `Generating city: ${stage}`;
    fillEl.style.width = `${Math.round(frac * 100)}%`;
  }, onTransit, (msg) => {
    console.warn('timetables unavailable:', msg);
    ui.setTransitFailed(msg);
  }, () => { if (city) ui.setStats(city); }).then((c) => {
    progressEl.style.display = 'none';
    city = c;
    window.__city = c;
    cache = new TileCache(c);
    window.__tiles = cache;
    pick = makePicker(c);
    pickStation = makeStationPicker(c);
    index = new SearchIndex(c);
    const warm = index;
    setTimeout(() => warm.search('a', 1), 300); // build the index off the first keystroke
    ui.setStats(c);
    if (refit || !fitted) { fitted = true; cam.fit(); }
    dirty = true;
    resumeCase(c);
  }, (err) => {
    if (err instanceof Error && err.message === 'superseded') return;
    stageEl.textContent = `Generation failed: ${err?.message ?? err}`;
  });
}

window.__debug = {
  stopLabels: () => stopNames.slice(),
  pickedStreet: () => pickedStreet?.id ?? null,
  pickedRoute: () => pickedRoute?.id ?? null,
  openPlot: (id) => goToPlot(id, true, true),
  sampleAddress() {
    if (!city) return '';
    const mid = Math.floor(city.plots.length / 2);
    for (let k = 0; k < city.plots.length; k++) {
      const p = city.plots[(mid + k) % city.plots.length];
      if (p.address.number !== undefined && p.address.numberTo === undefined && !p.address.name) return formatAddress(p);
    }
    return '';
  },
};

// the ring can be read only in development and by tests on this machine: never on the live page
if (import.meta.env.DEV || (params.has('e2e') && ['127.0.0.1', 'localhost'].includes(location.hostname))) {
  window.__debug.case = { state: () => caseNow?.state() ?? null, ring: () => client.game({ kind: 'debugRing' }) };
}

start(seedText, false);
