# Trams (Stage 2, Slice 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 2–5 street-running tram routes from the outer suburbs through the centre, joined to the journey planner,
the map, the stop panel and search.

**Architecture:** A new module `src/gen/transit/tram.ts` runs inside the existing `transit` stage after the rail and
underground. It finds each route as the cheapest path over the finished road graph (main roads cheap, local roads
dearer), between outer ends paired across the centre, then places stops along it. The map and UI learn a stop's mode
from its routes, so tram stops get their own labels, panel type and drawing.

**Tech Stack:** TypeScript (strict), Vitest, Vite, QuickJS engine test, Node Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-17-trams-slice-design.md`

## Global Constraints

- Deterministic: in `src/gen/` and `src/transit/`, trig from `src/core/dmath` (`Math.sqrt` allowed; never `Math.sin/cos/atan2/hypot/pow`; `tests/core/forbidden-math.test.ts` enforces). Every sort is a total order (ties by id).
- `GENERATOR_VERSION = 7`. Every stage up to `units` stays byte-identical: with `version` set to 3 and `transit` set to `null`, `hashCity` gives 1@4000 `307040553`, 1@6000 `1338154869`, 4@6000 `3141132772`.
- The rail routes and the underground plan are unchanged: trams are planned after them and change only `interchanges`.
- Tram speed `18` km/h including stops; headway `8` min. Stops every `400–600` m in real metres (not × k). Route ends `5000–6500` m × k from the centre (k = size / 15000). The two ends of a route are at least `90°` apart in bearing from the centre.
- Trams use only `main` and `local` road edges (never `motorway`, `lane`, `footpath`); they cross water only on bridge edges.
- Routes: 3–4 at full size (seeded); 1–2 below full size; at least one on every map from size 3000; generation never throws.
- Route ids `T1…`, names `Tram 1…`, stop ids `t1…`. Labels: search `<name> tram stop`; panel Type `Tram stop`.
- `transit` stage ≤ 1500 ms at full size; the city is still posted before the `transit` stage runs.
- Commits end with the two trailer lines from the session attribution (`Co-Authored-By: …` / `Claude-Session: …`). No model IDs in commits or code.
- Full suite: `timeout 1500 npx vitest run`. Typecheck: `npx tsc --noEmit`. e2e: `npm run build && npm run test:e2e`.

## Review Focus

1. **A map where few main roads reach the end band** (small or river-split maps). It still gets at least one tram route and never throws. Tested in Task 1 (`sweep: seeds 1–25 at 3000 and 4000`).
2. **A route that crosses the river.** It crosses only on road bridges, never through water. Tested in Task 1 (`water only on bridges`).
3. **Two routes sharing the centre's streets.** They share stops rather than placing two stops side by side, and both lines stay visible on the map. Tested in Task 2 (`no two tram stops within 60 m`) and Task 3 (`shared streets draw both routes side by side`).
4. **A tram stop beside a rail or subway station.** It takes the station's name and links to it as an interchange. Tested in Task 2 (`a stop beside a station takes its name and interchanges`).
5. **Tram stops in the UI, where slice 1 assumed "not rail" means subway.** Search, panel, journey rows and the stop picker label and pick tram stops as trams. Tested in Task 3 (`tram labels`, `stopInfo for a tram stop`).

---

## File map

| File | Responsibility |
| --- | --- |
| `src/model/types.ts` | `TransitMode` gains `'tram'`; version 7 |
| `src/gen/transit.ts` | `TRAM_KMH`, `HEADWAY.tram`; `buildTransit` adds trams |
| `src/gen/transit/tram.ts` | `tramLines` (route paths) and `planTrams` (routes, stops, names) |
| `src/map/search.ts` | `stopMode`, `stopLabel`; `addTransit` adds every non-rail stop |
| `src/map/transit.ts` | `StopInfo.mode`; labels via `stopLabel`; stop picker zoom rule |
| `src/map/tiles.ts` | Tram lines and stop markers |
| `src/map/ui.ts`, `src/main.ts` | Panel Type row; picker zoom |
| `tests/gen/tram.test.ts` | Tram generation |

---

### Task 1: Tram route paths

**Files:**
- Create: `src/gen/transit/tram.ts`
- Modify: `src/model/types.ts` (`TransitMode = 'rail' | 'underground' | 'tram'`)
- Test: `tests/gen/tram.test.ts`

**Interfaces:**
- Consumes: `Pipeline` (`p.g` road graph, `p.centre`, `p.w` water, `p.shopping`, `p.streets`), rail stops (`TransitStop` with `railNode`) from `railRoutes`.
- Produces (`src/gen/transit/tram.ts`):
  ```ts
  export const TRAM_END_MIN = 5000, TRAM_END_MAX = 6500; // m x k from the centre
  export const TRAM_APART = 90;   // degrees between a route's two ends
  export const TRAM_SPREAD = 35;  // degrees between ends of different routes (full size)
  /** A tram route's path over the road graph: road node ids from end A to end B, and the edge ids joining them. */
  export interface TramLine { nodes: number[]; edges: number[] }
  export function tramLines(seed: number, p: Pipeline, railStops: TransitStop[]): TramLine[];
  ```

- [ ] **Step 1: Write the failing tests** in `tests/gen/tram.test.ts`, on pipelines from `runPipeline(seed, { size, until: 'units' })` with rail stops from `railRoutes(p.rail, p.transfers)`: full size seeds 1 and 8; small 1@4000, 4@6000, 5@3000.
  - `full size has 3–4 lines; small sizes 1–2`.
  - `ends lie 5–6.5 km x k from the centre`: full size strictly; small sizes within `[3000k, 6500k]` (the fallback band, Step 3).
  - `a line's ends are at least 90 deg apart`: bearings from `p.centre`, using `datan2`.
  - `ends of different lines at least 35 deg apart` (full size).
  - `lines follow main and local roads`: consecutive nodes joined by the listed edge; every edge `cls` is `main` or `local`; no node appears twice.
  - `water only on bridges`: every listed edge whose `pts` polyline is wet by `p.w.segmentWet` is a `bridge` edge.
  - `deterministic`: two calls give equal results.
  - `sweep: seeds 1–25 at 3000 and 4000`: each gives at least one line and does not throw (timeout 300 s).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/gen/tram.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `tramLines`**

  - **Graph:** `main` and `local` edges only. Cost per metre: main `1`, local `3`. One Dijkstra from the road node nearest `p.centre` gives every node's cost and a parent edge toward the centre (ties by node id).
  - **Candidate ends:** reached nodes touching a `main` edge, straight-line distance from the centre in `[5000k, 6500k]`. Score, best first:
    - a rail stop's entrance or a shopping area's street within `300` m × k (rail before shopping);
    - then the path's directness (path metres ÷ straight-line metres, lower first);
    - then node id.
  - **Count:** at full size (k ≥ 1) `3 + rng.int(0, 1)` routes; below, `1 + rng.int(0, 1)`. Use `makeRng(deriveSeed(seed, 'trams'))`.
  - **Choosing ends:** greedily take the best candidate, then block candidates within `TRAM_SPREAD` deg of it, until `2 × count` ends or none left.
  - **Pairing:** pair each end with the unpaired end nearest the opposite bearing, at least `TRAM_APART` apart. Lower-scored ends are paired first.
  - **Path:** end A's path to the centre, then end B's path back out. Join at the first node of A's path that also lies on B's path, so the route never runs in and out along the same street.
  - **Fallback** (no pair found):
    - Widen the band to `[3000k, 6500k]` and try again.
    - If there is still no pair, take the two most distant reachable main-road nodes at least 90° apart.
    - Return `[]` only if even that finds nothing; the sweep test shows it does not happen from size 3000.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/gen/tram.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/gen/transit/tram.ts src/model/types.ts tests/gen/tram.test.ts
git commit -m "trams: route paths from the outer suburbs through the centre"
```

---

### Task 2: Tram routes, stops and names in the network

**Files:**
- Modify: `src/gen/transit/tram.ts`, `src/gen/transit.ts`, `src/model/types.ts` (version 7)
- Test: `tests/gen/tram.test.ts`, `tests/gen/city.test.ts` (version 7), `tests/engines/quickjs.test.ts`

**Interfaces:**
- Consumes: `tramLines` (Task 1); `minutesAt`, `findInterchanges`, `INTERCHANGE_M` from `src/gen/transit.ts`; `walkFrom` from `src/transit/walk.ts`.
- Produces:
  ```ts
  // src/gen/transit.ts
  export const TRAM_KMH = 18;
  export const HEADWAY = { mainline: 15, lowlevel: 30, underground: 4, tram: 8 } as const;
  // src/gen/transit/tram.ts
  export const TRAM_COLOURS = ['#c2185b', '#00897b', '#6d4c41', '#5e35b1', '#9e9d24'];
  export const STOP_MIN = 400, STOP_MAX = 600, STOP_SHARE = 60; // metres
  export function planTrams(seed: number, p: Pipeline, stations: TransitStop[]): { routes: TransitRoute[]; stops: TransitStop[] };
  ```
  - `stations` = the rail and underground stops.
  - `buildTransit` returns `routes = [...rail, ...underground, ...tram]` and `stops` likewise, then recomputes interchanges over all stops.

- [ ] **Step 1: Write the failing tests** (`tests/gen/tram.test.ts`, on `generateCity` for the same cases as Task 1):
  - `tram routes are numbered and timed`:
    - mode `tram`, ids `T1…`, names `Tram 1…`, headway `8`, `loop` false;
    - colours from `TRAM_COLOURS`, distinct between routes;
    - `minutes.length === stopIds.length - 1`;
    - each minutes entry equals the track length between the two stops at 18 km/h, within 1e-6.
  - `stops lie on the track`:
    - every stop's `at` equals a track vertex, in order;
    - the first and last stops are at the track's ends;
    - a stop's `entrance` is the road node at `at`;
    - stop ids `t…`, and `routeIds` sorted.
  - `stop spacing`: every gap along the track is in `[250, 900]` m, and each route's median gap is in `[400, 600]` m.
  - `no two tram stops within 60 m`; a stop on two routes lists both in `routeIds`.
  - `names are unique among tram stops`.
  - `a stop beside a station takes its name and interchanges`. At full size seed 1, take any tram stop whose entrance is within `INTERCHANGE_M` walk of a rail or underground stop's entrance:
    - its name equals that station stop's name, by the nearest walk, ties by stop id;
    - `interchanges` contain the pair.
    - Also assert at least one such stop exists at full size.
  - In `tests/engines/quickjs.test.ts`: `a tram route exists`, seed 5 at 3000.
  - In `tests/gen/city.test.ts`: `GENERATOR_VERSION` is `7`. The version-3 hashes of the stages up to `units` are unchanged.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/gen/tram.test.ts tests/gen/city.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `planTrams`, and wire it into `buildTransit`**
  - **Stops:**
    - Walk each line from end A. The first stop is at A.
    - The next stop is the node whose distance along the track from the last stop is in `[STOP_MIN, STOP_MAX]`. Prefer, in order: an existing tram stop's node; a junction (road degree ≥ 3); then the node nearest 500 m.
    - With no node in the window (a long edge), take the first node past it.
    - The last stop is at B. If its gap to the previous stop is under 250 m, drop the previous stop instead.
    - A candidate within `STOP_SHARE` of an existing tram stop that is not on this line is skipped.
  - **Names:**
    - A stop whose entrance is within `INTERCHANGE_M` walk of a station stop's entrance takes the nearest one's name.
    - Otherwise it takes the name of a street crossing at its node that is not the street the line arrives on.
    - Otherwise it takes its own street's name.
    - Duplicates take the district name in brackets, e.g. `Byres Road (Partick)`, then a number.
  - **Routes:**
    - The track is the line's edge polylines joined.
    - Minutes come from `minutesAt(metres, TRAM_KMH)`.
    - Ids follow the order of `tramLines`.
  - Bump `GENERATOR_VERSION` to 7.

- [ ] **Step 4: Run the tests, then the transit and engine tests**

Run: `npx vitest run tests/gen/tram.test.ts tests/gen/transit.test.ts tests/gen/city.test.ts tests/engines tests/transit && npx tsc --noEmit`
Expected: PASS. This includes the stage time ≤ 1500 ms at full size and the planner tests.

- [ ] **Step 5: Commit**

```bash
git add src/gen src/model tests/gen tests/engines
git commit -m "trams: routes, stops and names in the transit network"
```

---

### Task 3: Trams on the map, in the panel, search and journeys

**Files:**
- Modify: `src/map/search.ts`, `src/map/transit.ts`, `src/map/tiles.ts`, `src/map/ui.ts`, `src/main.ts`, `tests/e2e/map.e2e.mjs`
- Test: `tests/map/transit.test.ts`, `tests/map/search.test.ts`, `tests/map/tiles.test.ts`

**Interfaces:**
- Consumes: tram routes and stops (Task 2).
- Produces:
  ```ts
  // src/map/search.ts
  export function stopMode(t: TransitNetwork, s: TransitStop): TransitMode; // the mode of the stop's first route
  export function stopLabel(t: TransitNetwork, s: TransitStop): string;     // rail: stationLabel(name); underground: `${name} Subway`; tram: `${name} tram stop`
  // src/map/transit.ts
  //   StopInfo gains mode: TransitMode ('rail' for a rail node before transit arrives); label comes from stopLabel
  //   makeStopPicker(city): (p: Vec2, mpp: number, z?: number) => TransitStop | null
  //     underground stops at every zoom; tram stops only when z is undefined or z >= TRAM_STOP_MIN_Z
  // src/map/style.ts
  export const TRAM_STOP_MIN_Z = 3;
  ```
- **Panel:** the Type row reads `Tram stop` for a tram stop, `Underground` for a subway stop or an underground rail station, and `Surface` otherwise. A tram stop has no Entrance row.
- **Tiles** (`setTransit` keeps tram routes too). Trams are drawn after the footprints and before the underground:
  - each tram route is a solid line in its colour, 3 px at any zoom;
  - where routes share a road segment, they are drawn side by side, offset perpendicular by 4 px steps, centred on the road, ordered by route id;
  - at `z >= TRAM_STOP_MIN_Z`, each tram stop is a white 6 px square with a 1.5 px `#333333` border.

- [ ] **Step 1: Write the failing tests**
  - `tests/map/transit.test.ts` (seed 1 at 6000):
    - `stopInfo for a tram stop`: mode `tram`, label ends ` tram stop`, routes include `{ mode: 'tram', every: 8 }`, `entrance` null.
    - `tram labels in journey rows`: a hand-made journey `wait` at a tram stop gives `Wait 4 min at <name> tram stop`. A `ride` on T1 gives `Tram 1: <a> → <b>, N stops, M min`.
    - `stop picker skips tram stops below TRAM_STOP_MIN_Z`: at the stop's position, z 2 gives null; z 3 gives that stop.
  - `tests/map/search.test.ts`: `finds tram stops after addTransit`. A result has the stop's `stopId` and the label `<name> tram stop`.
  - `tests/map/tiles.test.ts`, with the stroke recorder:
    - `draws tram routes in colour`: at z4, over a tram stop, a stroke in the route colour of width 3 with no dash passes within 4 px of the stop.
    - `shared streets draw both routes side by side`: find a road segment on two tram routes. At z6 over its midpoint, there are strokes in both colours within 6 px of the midpoint, and their nearest segments are at least 2 px apart.
    - `tram stop markers from TRAM_STOP_MIN_Z`: a `#333333` stroke near the stop at z5, none at z2.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/map`
Expected: FAIL.

- [ ] **Step 3: Implement**
  - `stopMode` and `stopLabel`.
  - Use `stopLabel` in `stopInfo`, in `journeyRows` and in `SearchIndex.addTransit`, which adds every stop without a `railNode`.
  - `StopInfo.mode`, the Type row, and the picker's `z`. `main.ts` passes `cam.zoomLevel(dpr)` to the stop picker.
  - The tile layer as specified.

- [ ] **Step 4: Run all the checks**

Run: `npx tsc --noEmit && timeout 1500 npx vitest run && npm run build && npm run test:e2e`
Expected: all pass. e2e prints `e2e OK`.

Add to `tests/e2e/map.e2e.mjs`, after the seed 7 journey:
- search the first tram stop's name, choose `<name> tram stop`;
- assert the panel text contains `Tram stop` and `every 8 min`;
- plan a journey from that stop to the sample address;
- assert the panel contains `Total`, and that no page errors occurred.

Then open the built map on seed 1 and check by eye:
- the tram routes are visible in colour at whole-city zoom;
- shared streets show the routes side by side;
- a tram stop click shows its routes.

Take a screenshot for the report.

- [ ] **Step 5: Commit**

```bash
git add src/map src/main.ts tests/map tests/e2e/map.e2e.mjs
git commit -m "map: tram routes, stops, labels and journeys"
```
