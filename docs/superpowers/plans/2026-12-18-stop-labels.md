# Stop Names on the Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Name subway and tram stops on the map from zoom 5 and bus stops from zoom 6, without bus stops ever displacing street names, and without repeating a name already shown within 150 m.

**Architecture:** A pure placement function in `src/map/labels.ts`, `placeStopLabels`, chooses which stop names fit (as `placeWaterLabels` does for water), sharing `drawLabels`'s `Placed` overlap list. `drawLabels` calls it twice: subway and tram stops right after the stations, bus stops right after the streets. A small `NameLog` records names already shown (stations and stops) for the 150 m repeat rule.

**Tech Stack:** TypeScript (strict), Vitest, Vite, Node Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-18-stop-labels-design.md`

## Global Constraints

- Subway and tram stop names from zoom 5 (`STOP_NAME_MIN_Z = 5`, the station-name zoom); bus stop names from zoom 6 (`BUS_NAME_MIN_Z = 6`). Zoom is `Camera.zoomLevel()`.
- Placement order in `drawLabels`: water, districts, stations, subway and tram stops, streets, bus stops. House numbers keep their own overlap list.
- No stop name is shown within `STOP_REPEAT_M = 150` m of the same name already shown (a station's or another stop's). Names compare by exact string.
- Rail stops (`railNode !== undefined`) are never labelled here: stations already are.
- Subway and tram: bold 11 px in `COLORS.stationText`, left edge `STATION_R_PX + 4` px right of the marker. Bus: plain 10 px in the bus routes' colour, left edge `BUS_STOP_R + BUS_STOP_RING + 3` px right of the ring.
- Within one kind, stops are tried busiest first (most `routeIds`), then by id: a total order.
- Search, panel, journeys, markers, station and street labels are unchanged.
- `src/map` may not import from `src/gen/transit` (keeps the generator out of the main bundle); take the bus colour from the routes.
- Commits end with the two trailer lines from the session attribution (`Co-Authored-By: …` / `Claude-Session: …`). No model IDs in commits or code.
- Full suite: `timeout 1500 npx vitest run` (alone: timing tests are load-sensitive). Typecheck: `npx tsc --noEmit`. e2e: `npm run build && npm run test:e2e`.

## Review Focus

1. **Bus stops crowding out street names** at zoom 6+: street labels must be exactly those drawn without any bus stops. Tested in Task 1 (`bus stops never displace a street name`).
2. **A bus stop beside the station it is named after** shows only the station's name. Tested in Task 1 (`no repeats within 150 m`, with the log filled from stations).
3. **Panning at street zoom on a full-size city** (over a thousand bus stops): placement stays cheap. Tested in Task 1 (`placement is fast at full size`).
4. **Zooming between 4, 5 and 6:** nothing appears early. Tested in Task 1 (zoom thresholds in both describe blocks).
5. **Labels near the screen edge** must not be placed off screen or half-drawn into the overlap list; only stops whose marker is in view (plus the 40 px margin `drawLabels` already uses) are tried. Tested in Task 1 (`every label's stop is in view`).

---

## File map

| File | Responsibility |
| --- | --- |
| `src/map/labels.ts` | `placeStopLabels`, `NameLog`, constants; `drawLabels` calls them and returns the stop names it drew |
| `src/main.ts` | Keeps the last frame's stop names for `__debug.stopLabels()` |
| `tests/map/labels.test.ts` | Placement tests |
| `tests/e2e/map.e2e.mjs` | Names appear at street zoom |

---

### Task 1: Place and draw stop names

**Files:**
- Modify: `src/map/labels.ts`
- Test: `tests/map/labels.test.ts`

**Interfaces:**
- Produces:
  ```ts
  // src/map/labels.ts
  export const STOP_NAME_MIN_Z = 5, BUS_NAME_MIN_Z = 6, STOP_REPEAT_M = 150;
  /** Names shown so far this frame, with their world positions. */
  export class NameLog { add(name: string, at: Vec2): void; near(name: string, at: Vec2, m: number): boolean }
  export interface StopLabel { stopId: string; text: string; x: number; y: number; box: Box; colour: string; bus: boolean }
  /**
   * Stop names that fit, in placement order. which 'rapid' = underground and tram stops (z >= STOP_NAME_MIN_Z),
   * 'bus' = bus stops (z >= BUS_NAME_MIN_Z). Each placed box is added to `placed`, each name to `log`.
   * x, y: the text's left-middle anchor in screen px. measure(text, bus) gives the width in px at that kind's font.
   */
  export function placeStopLabels(city: City, cam: Camera, z: number, which: 'rapid' | 'bus',
    measure: (text: string, bus: boolean) => number, placed: Placed, log: NameLog): StopLabel[];
  // drawLabels(ctx, city, cam) now returns string[]: the stop names it drew this frame (rapid then bus).
  ```
- `drawLabels` adds every station name it draws to the same `NameLog` (at the station node).

- [ ] **Step 1: Write the failing tests** in `tests/map/labels.test.ts`, describe `stop labels`, on `generateCity(1, { size: 6000 })` with a `Camera` sized 1280×800, `measure = (t, bus) => t.length * (bus ? 5.5 : 6.5)`. A helper `at(p, z)` flies the camera to world point `p` at the mpp whose `zoomLevel()` is `z`.
  - `subway and tram names from zoom 5`: centred on a tram stop: at z4 `placeStopLabels(..., 'rapid', ...)` is `[]`; at z5 it is non-empty, every label's `stopId` is a non-rail, non-bus stop, and the centred stop is labelled unless its name was logged within 150 m first.
  - `bus names from zoom 6`: centred on a bus stop: at z5 `'bus'` gives `[]`; at z6 it is non-empty and every `stopId` is a bus stop; `colour` equals the bus routes' colour.
  - `bus names only take free space`: with a `Placed` already holding a box covering the whole screen, `'bus'` at z6 gives `[]`.
  - `no repeats within 150 m`: log every station name at its node first; then no returned label has a name logged within 150 m of its stop, and no two returned labels share a name within 150 m.
  - `labels never overlap and are in view`: over the `'rapid'` then `'bus'` results at z6 (same `Placed`), boxes are pairwise disjoint, and every label's stop is within the view plus 40 px.
  - `busiest stop first`: when two stops' candidate boxes overlap, the one placed has at least as many routes (check on all overlapping pairs found among candidates at z6).
  - `bus stops never displace a street name`: with a recording stub context (`measureText` returning `{ width: text.length * 6 }`, `fillText` recording text), `drawLabels` at z6 centred on the busiest bus stop draws the same set of street names for the city as given and for a copy whose `transit` has the bus routes and bus stops removed.
  - `drawLabels returns the stop names drawn`: at z6 the returned list is non-empty and each entry was passed to `fillText`.
  - `placement is fast at full size`: `generateCity(1, { size: 15000 })` (timeout 120 s), centred on the city centre at z6: 20 calls of `'bus'` with fresh `Placed` and `NameLog` average ≤ 5 ms (best of 3 rounds).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/map/labels.test.ts`
Expected: FAIL (`placeStopLabels` is not exported).

- [ ] **Step 3: Implement** `NameLog`, `placeStopLabels` and the two calls in `drawLabels`, with the constants above. Stops are found through a `SpatialGrid` of non-rail stops built once per `TransitNetwork` (a `WeakMap` cache). A stop's kind is the mode of its first route (`stopMode` from `./search`). Boxes are `{ x0: x - 2, y0: y - 8, x1: x + w + 2, y1: y + 8 }` around the text. Skip a stop when its box is not free or `log.near(name, at, 150)`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx tsc --noEmit && npx vitest run tests/map`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/map/labels.ts tests/map/labels.test.ts
git commit -m "map: subway, tram and bus stop names at street zoom"
```

---

### Task 2: In the app, end to end

**Files:**
- Modify: `src/main.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: `drawLabels(...)`'s returned `string[]` (Task 1), `STOP_NAME_MIN_Z`, `BUS_NAME_MIN_Z`.
- Produces: `window.__debug.stopLabels(): string[]`, the stop names drawn in the last frame.

- [ ] **Step 1: Write the failing e2e steps** after the bus journey in `tests/e2e/map.e2e.mjs`:
  - fit the city: `__debug.stopLabels()` is `[]`;
  - fly to the first tram route's third stop at a mpp giving zoom 5, wait for a frame: `stopLabels()` includes some tram or subway stop name and no bus stop name;
  - fly to the busiest bus stop near the centre at zoom 6, wait: `stopLabels()` includes some bus stop name;
  - no page errors.

- [ ] **Step 2: Run to verify it fails**

Run: `npm run build && npm run test:e2e`
Expected: FAIL (`stopLabels` is not a function).

- [ ] **Step 3: Implement**: `main.ts` keeps `drawLabels`'s result in a module variable and exposes it as `__debug.stopLabels`.

- [ ] **Step 4: Run all the checks**

Run: `npx tsc --noEmit && timeout 1500 npx vitest run && npm run build && npm run test:e2e`
Expected: all pass; e2e prints `e2e OK`.

Then open the built map on seed 1 and check by eye: no stop names at whole-city zoom; subway and tram names at zoom 5; bus stop names at zoom 6 only between street names; no name shown twice side by side. Take screenshots for the report.

- [ ] **Step 5: Commit**

```bash
git add src/main.ts tests/e2e/map.e2e.mjs
git commit -m "map: stop names end to end"
```
