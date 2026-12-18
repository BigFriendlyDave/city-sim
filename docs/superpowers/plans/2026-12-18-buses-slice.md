# Buses (Stage 2, Slice 3) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add 30–60 numbered bus routes (fewer on small maps), chosen by where people live and work, joined to the
journey planner, the stop panel and search, and drawn as plain bus lines with stop markers from street zoom.

**Architecture:** A new module `src/gen/transit/bus.ts` runs inside the `transit` stage after the trams. It prunes the
road graph to bus roads (main and local, no dead-end pockets), then greedily adds the route that reaches the most
not-yet-served demand, radial or cross-town. Stop placement and naming move from `tram.ts` into a shared
`src/gen/transit/stops.ts` (trams unchanged). The map learns the bus mode as it learned trams, draws the bus roads
once however many routes share them, and lets a route be picked from a stop's panel.

**Tech Stack:** TypeScript (strict), Vitest, Vite, QuickJS engine test, Node Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-18-buses-slice-design.md`

## Global Constraints

- Deterministic: in `src/gen/` and `src/transit/`, trig from `src/core/dmath` (`Math.sqrt` allowed; never `Math.sin/cos/atan2/hypot/pow`; `tests/core/forbidden-math.test.ts` enforces). Every sort is a total order (ties by id).
- `GENERATOR_VERSION = 8`. Every stage up to `units` stays byte-identical: with `version` set to 3 and `transit` set to `null`, `hashCity` gives 1@4000 `307040553`, 1@6000 `1338154869`, 4@6000 `3141132772`.
- The rail, underground and tram routes and stops are unchanged: buses are planned after them and change only `interchanges`.
- Bus speed `14` km/h including stops; headway one of `10`, `12`, `15`, `20` min. Stops every `300–400` m in real metres (not × k).
- Routes: `30–60` at full size; below, at most `max(3, round(60·k²))` and at least `max(3, round(30·k²))` (k = size / 15000); at least 3 from size 3000; generation never throws. About two thirds radial.
- Buses use only `main` and `local` road edges, never a dead end (a branch of streets ending without a loop; a looped estate behind one road may hold a route's end, user ruling after the final review); they cross water only on bridge edges; a route never visits a road node twice.
- Route ids `B<n>` and names `Bus <n>`: radial routes n = 1–49 clockwise from north by their outer end; cross-town n = 50, 51, … clockwise by their midpoint. Stop ids `b1…`. Labels: search `<name> bus stop`; panel Type `Bus stop`.
- Coverage: at full size, at least 70% of dwellings lie within `400` m (straight line to the nearest road node + walk) of a bus stop on each tested seed; about 80% is the aim (user accepted after Task 1's measurement).
- `transit` stage ≤ 1500 ms at full size; the city is still posted before the `transit` stage runs. `planJourney` ≤ 100 ms at full size.
- Nothing bus-related is drawn or pickable below `BUS_MIN_Z = 5`.
- Commits end with the two trailer lines from the session attribution (`Co-Authored-By: …` / `Claude-Session: …`). No model IDs in commits or code.
- Full suite: `timeout 1500 npx vitest run`. Typecheck: `npx tsc --noEmit`. e2e: `npm run build && npm run test:e2e`.

## Review Focus

1. **A suburb reached by a single local road** (a pocket behind one bridge or one entrance). The pruning must not strand a whole district without buses. Tested in Task 1 (`every main edge is a bus road`) and Task 2 (`coverage at full size`).
2. **Long streets with many stops.** Names stay distinct without "Byres Road 7". Tested in Task 2 (`bus stop names are unique and rarely numbered`).
3. **A bus stop beside a station or tram stop.** It takes a station's name (one bus stop per name) and interchanges. Tested in Task 2 (`a bus stop beside a station interchanges`).
4. **Small maps (3000–4000)** where most demand sits in a few streets: at least 3 routes, none duplicating another. Tested in Task 1 (`sweep`, `no two routes mostly the same`).
5. **A click at street zoom where a bus stop marker sits beside a tram stop or station.** The nearer marker wins; below `BUS_MIN_Z` bus stops are never picked. Tested in Task 3 (`stop picker: bus stops from BUS_MIN_Z`), and slice 2's `nearerPick`.

---

## File map

| File | Responsibility |
| --- | --- |
| `src/model/types.ts` | `TransitMode` gains `'bus'`; version 8 |
| `src/gen/transit/bus.ts` | `busRoads`, `busLines` (route paths), `planBuses` (routes, stops, names, headways) |
| `src/gen/transit/stops.ts` | Stop placement and naming shared by trams and buses (moved from `tram.ts`) |
| `src/gen/transit/tram.ts` | Uses `stops.ts`; output unchanged |
| `src/gen/transit.ts` | `BUS_KMH`; `buildTransit` adds buses |
| `src/map/search.ts`, `src/map/transit.ts`, `src/map/ui.ts`, `src/map/tiles.ts`, `src/map/style.ts`, `src/main.ts` | Bus labels, panel, picker, tiles, picked route |
| `tests/gen/bus.test.ts` | Bus generation |

---

### Task 1: Bus roads and route paths

**Files:**
- Create: `src/gen/transit/bus.ts`
- Modify: `src/model/types.ts` (`TransitMode = 'rail' | 'underground' | 'tram' | 'bus'`)
- Test: `tests/gen/bus.test.ts`

**Interfaces:**
- Consumes: `Pipeline` (`p.g: RoadGraph`, `p.centre`, `p.plots`, `p.districts`), `MinHeap` from `src/transit/walk.ts`, `datan2` from `src/core/dmath`.
- Produces (`src/gen/transit/bus.ts`):
  ```ts
  export const BUS_FULL_MIN = 30, BUS_FULL_MAX = 60, BUS_FLOOR = 3;
  export const COVER_M = 400; // the coverage walk
  /** Edge ids buses may use: main and local, not removed, not on a dead-end branch (cul-de-sac or close). */
  export function busRoads(g: RoadGraph): Set<number>;
  /** A bus route's path: road node ids end to end and the edge ids joining them. radial: an outer end (nodes[0]) to the centre. */
  export interface BusLine { nodes: number[]; edges: number[]; radial: boolean; demand: number }
  /** The routes, radials first then cross-town, each group clockwise from north (radial by nodes[0], cross-town by its middle node). */
  export function busLines(seed: number, p: Pipeline): BusLine[];
  /** Route-count bounds for a map of this k. */
  export function busCount(k: number): { min: number; max: number };
  ```

- [ ] **Step 1: Write the failing tests** in `tests/gen/bus.test.ts`, on pipelines from `runPipeline(seed, { size, until: 'units' })`: full size seeds 1 and 8; small 1@4000, 4@6000, 5@3000.
  - `busCount`: `busCount(1)` is `{ min: 30, max: 60 }`; `busCount(0.2)` is `{ min: 3, max: 3 }`; `busCount(0.4)` is `{ min: 5, max: 10 }`.
  - `every main edge is a bus road; no lane, footpath or motorway`: on 1@15000, every non-removed `main` edge is in `busRoads`, and every member's `cls` is `main` or `local`.
  - `no dead ends`: in the subgraph of `busRoads`, every node with exactly one bus-road edge has that edge `main`.
  - `route count`: full size in `[30, 60]`; small sizes in `[busCount(k).min, busCount(k).max]`.
  - `mix`: at full size the radial share is in `[0.55, 0.8]`, and radials number at most 49.
  - `routes follow bus roads`: consecutive nodes are joined by the listed edge; every edge is in `busRoads`; no node appears twice.
  - `water only on bridges`: no node of a non-bridge route edge lies in water (the trams' rule: `p.w.isWater(x, y)` is false at every vertex of the edge's `pts`).
  - `radials end at the centre`: a radial's last node is within `800 · max(k, 0.5)` m of `p.centre`; its first node is at least `1500 · max(k, 0.5)` m from it.
  - `cross-town routes skirt the centre`: no node within `600 · max(k, 0.5)` m of `p.centre`.
  - `no two routes mostly the same`: for every pair, shared edges ÷ the shorter route's edge count < 0.8.
  - `order`: radials then cross-town; each group's compass bearings (clockwise from north, `datan2(dx, -dy)`) are non-decreasing.
  - `deterministic`: two calls give equal results.
  - `sweep: seeds 1–25 at 3000 and 4000`: each gives at least 3 lines and does not throw (timeout 300 s).
  - `time`: `busLines` on 1@15000 takes ≤ 700 ms (best of 3).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/gen/bus.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement**
  - **`busCount(k)`:** `max = max(3, round(60·k²))`, `min = max(3, round(30·k²))`; at k ≥ 1, `{ 30, 60 }`.
  - **`busRoads`:** take non-removed `main`/`local` edges. Find their bridges (Tarjan, iterative). Contract each 2-edge-connected component; repeatedly remove leaf components (one bridge) that hold no `main` edge, with their bridge. What remains is the set.
  - **Demand:** every plot's `dwellings + businessUnits`, at its footprint centroid, goes to the nearest bus-road node (a 200 m grid of nodes for the lookup; ties by node id).
  - **Greedy** (deterministic; `kk = max(k, 0.5)`; rng `makeRng(deriveSeed(seed, 'buses'))` only for tie-free jitter if needed):
    1. Edge cost per metre: main `1`, local `1.6`, times `1 + 0.5 × routes already on the edge`.
    2. A node is *served* when it lies within `350` m (straight line) of a node of an accepted route. Track unserved demand per node.
    3. Seed: the 250 m cell with the most unserved demand (ties by cell index); its node of most unserved demand.
    4. If the seed is at least `1500·kk` from the centre and radials are below `round(2/3 × max)` (and below 49): a **radial** from the seed to the bus-road node nearest the centre (one Dijkstra, early exit).
       Otherwise a **cross-town** route: from the seed to the district centroid's nearest bus-road node that has the most unserved demand within 350 m, at `[2000, 6000]·kk` from the seed. Nodes within `600·kk` of the centre are not entered.
    5. Accept it unless it would break `no two routes mostly the same`; its `demand` is the unserved demand it serves. If refused, block that seed cell and try the next.
    6. Stop at `max` routes, or once `min` are accepted and the best new route serves under 1% of the total demand.
  - Return radials then cross-town, each sorted clockwise from north as in `order`.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/gen/bus.test.ts && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/gen/transit/bus.ts src/model/types.ts tests/gen/bus.test.ts
git commit -m "buses: bus roads and route paths by demand"
```

---

### Task 2: Bus routes, stops and names in the network

**Files:**
- Create: `src/gen/transit/stops.ts`
- Modify: `src/gen/transit/tram.ts`, `src/gen/transit/bus.ts`, `src/gen/transit.ts`, `src/model/types.ts` (version 8)
- Test: `tests/gen/bus.test.ts`, `tests/gen/tram.test.ts`, `tests/gen/city.test.ts` (version 8), `tests/engines/quickjs.test.ts`, `tests/transit/planner.test.ts`

**Interfaces:**
- Consumes: `busLines` (Task 1); `minutesAt`, `findInterchanges`, `INTERCHANGE_M` from `src/gen/transit.ts`.
- Produces:
  ```ts
  // src/gen/transit.ts
  export const BUS_KMH = 14;
  // src/gen/transit/stops.ts — moved from tram.ts, used by both
  export interface StopRule { min: number; max: number; ideal: number; lastMin: number; share: number } // metres
  /** Line node indices to stop at, from 0 to the last, by the rule (the tram algorithm, parameterised). */
  export function pickStops(cum: number[], nodes: number[], rule: StopRule, isStop: (node: number) => boolean, crowded: (node: number) => boolean, degree: (node: number) => number): number[];
  // src/gen/transit/bus.ts
  export const BUS_COLOUR = '#455a64';
  export const BUS_STOPS: StopRule = { min: 300, max: 400, ideal: 350, lastMin: 200, share: 60 };
  export const BUS_HEADWAYS = [10, 12, 15, 20] as const;
  export function planBuses(seed: number, p: Pipeline, others: TransitStop[]): { routes: TransitRoute[]; stops: TransitStop[] };
  ```
  - `others` = the rail, underground and tram stops.
  - `buildTransit` returns `routes = [...rail, ...underground, ...tram, ...bus]`, stops likewise, then recomputes interchanges over all stops.

- [ ] **Step 1: Record the trams before moving their code.** Before touching `tram.ts`, add `trams unchanged by the move` to `tests/gen/tram.test.ts`: `fnv1a32(JSON.stringify({ routes, stops }))` (from `src/core/hash.ts`) of the tram routes and stops of `generateCity(1, { size: 4000 })` and of `generateCity(8, { size: 15000 })` equals the values printed now. Run it, paste the two values in, and see it pass.

- [ ] **Step 2: Write the failing tests** (`tests/gen/bus.test.ts`, on `generateCity` for 1@15000, 8@15000, 1@4000, 4@6000, 5@3000):
  - `bus routes are numbered and timed`:
    - mode `bus`, ids `B<n>` and names `Bus <n>`, radial numbers `1…` then cross-town `50…`, all distinct;
    - colour `BUS_COLOUR`, `loop` false, headway in `BUS_HEADWAYS`;
    - at full size every headway in `BUS_HEADWAYS` is used, and the route with the largest `BusLine.demand` has headway 10;
    - `minutes` from the track length between stops at 14 km/h, within 1e-6.
  - `stops lie on the track`: as the trams' test (stop at a track vertex, in order; ends at track ends; entrance is the road node; ids `b…`; `routeIds` sorted).
  - `stop spacing`: every gap ≥ 200 m; a gap over 700 m only across a road run with no node for over 400 m; each route's median gap in `[300, 400]` m.
  - `no two bus stops within 60 m`; a stop on several routes lists them all.
  - `bus stop names are unique and rarely numbered`: names unique among bus stops; at full size at most 1% end in a space and a number.
  - `a bus stop beside a station interchanges`: at 1@15000 every bus stop whose entrance is within `INTERCHANGE_M` walk of a rail, subway or tram stop's entrance has an interchange with one of them; at least one bus stop takes a station's name.
  - `coverage at full size`: for 1@15000 and 8@15000, the dwellings of plots whose centroid lies within `COVER_M` of a bus stop (straight line to the nearest road node + walk from a stop entrance, multi-source over `buildWalkGraph`) are at least 70% of all dwellings for each seed; print both shares for the report.
  - `earlier transit unchanged`: the rail, underground and tram routes and stops of 1@4000 deep-equal those built without buses (call `buildTransit`'s parts directly).
  - `stage time`: the `transit` stage on 1@15000 ≤ 1500 ms (best of 3).
  - In `tests/transit/planner.test.ts`: `plans with buses quickly`: on 1@15000, three cross-city journeys each ≤ 100 ms (best of 3), and at least one has a `ride` leg on a `B…` route.
  - In `tests/engines/quickjs.test.ts`: `a bus route exists`, seed 5 at 3000.
  - In `tests/gen/city.test.ts`: `GENERATOR_VERSION` is `8`. The version-3 hashes are unchanged.

- [ ] **Step 3: Run them to verify they fail**

Run: `npx vitest run tests/gen/bus.test.ts tests/gen/city.test.ts tests/transit/planner.test.ts`
Expected: FAIL.

- [ ] **Step 4: Implement**
  - **Move:** tram stop picking (the window, fallback and last-stop rules) into `pickStops` with `TRAM` values `{ min: 400, max: 600, ideal: 500, lastMin: 250, share: 60 }`; the station-then-street naming and `unique` into a `stopNamer(p, wg, stations, taken)` in `stops.ts`. `trams unchanged by the move` must still pass.
  - **Bus stops:** `pickStops` with `BUS_STOPS` along each line; stops shared per road node among bus stops (`stopAtNode`); ids `b1…` in creation order (routes in number order).
  - **Names:** a station (rail, subway or tram stop) within `INTERCHANGE_M` walk whose name no bus stop has yet: that name. Else `<own street> / <cross street>` at the node (own = the street of the arriving edge; cross = the lowest-id other street at the node, not a motorway). Else `<street> (<district>)`. If taken: swap to `<cross> / <own>`; then add ` (<district>)`; then a number.
  - **Routes:** `B<n>`, `Bus <n>`, colour `BUS_COLOUR`, `loop: false`; headway by `BusLine.demand` rank among the routes: top quarter `10`, next `12`, next `15`, last `20`.
  - **Wiring:** `buildTransit` adds `planBuses(seed, p, [...rail.stops, ...ug.stops, ...tram.stops])` after the trams. `GENERATOR_VERSION = 8`.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `npx tsc --noEmit && npx vitest run tests/gen/bus.test.ts tests/gen/tram.test.ts tests/gen/transit.test.ts tests/gen/city.test.ts tests/engines tests/transit`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/gen src/model tests/gen tests/engines tests/transit
git commit -m "buses: routes, stops and names in the transit network"
```

---

### Task 3: Buses on the map, in the panel, search and journeys

**Files:**
- Modify: `src/map/search.ts`, `src/map/transit.ts`, `src/map/tiles.ts`, `src/map/style.ts`, `src/map/ui.ts`
- Test: `tests/map/transit.test.ts`, `tests/map/search.test.ts`, `tests/map/tiles.test.ts`

**Interfaces:**
- Consumes: bus routes and stops (Task 2), `BUS_COLOUR`.
- Produces:
  ```ts
  // src/map/style.ts
  export const BUS_MIN_Z = 5;
  export const BUS_LINE_W = 2, BUS_STOP_R = 2.5, BUS_STOP_RING = 1.5;
  // src/map/search.ts: stopLabel gives `${name} bus stop` for a bus stop
  // src/map/transit.ts: makeStopPicker(city)(p, mpp, z?) — bus stops only when z is undefined or z >= BUS_MIN_Z
  // src/map/tiles.ts
  /** Each road segment used by any bus route, once (endpoints as in the tracks). */
  export function busSegments(routes: TransitRoute[]): [Vec2, Vec2][];
  ```
- **Panel:** Type `Bus stop` for a bus stop; one row per route as now (`Bus 12` · `every 10 min · ← prev · next →`); no Entrance row.
- **Tiles** (`setTransit` keeps bus routes too), at `z >= BUS_MIN_Z` only, drawn after the footprints and before the trams:
  - every bus segment once, a solid `BUS_COLOUR` line `BUS_LINE_W` px wide;
  - each bus stop a white circle of radius `BUS_STOP_R` with a `BUS_STOP_RING` px `BUS_COLOUR` ring.

- [ ] **Step 1: Write the failing tests**
  - `tests/map/transit.test.ts` (seed 1 at 6000):
    - `stopInfo for a bus stop`: mode `bus`, label ends ` bus stop`, routes include one with `mode: 'bus'` and `every` in `[10, 12, 15, 20]`, `entrance` null.
    - `bus labels in journey rows`: a hand-made `wait` at a bus stop gives `Wait 4 min at <name> bus stop`; a `ride` on its first route gives `Bus <n>: <a> → <b>, N stops, M min`.
    - `stop picker: bus stops from BUS_MIN_Z`: at a bus stop's position (mpp 1), z 4 gives no bus stop; z 5 gives that stop (or a nearer non-bus stop, checked by distance).
  - `tests/map/search.test.ts`: `finds bus stops after addTransit`: searching a bus stop's name finds a result with its `stopId` and label `<name> bus stop`.
  - `tests/map/tiles.test.ts` (seed 1 at 6000, with the stroke recorder):
    - `busSegments draws each shared segment once`: its length equals the number of distinct undirected segments over all bus tracks.
    - `bus lines and stops from BUS_MIN_Z`: over a bus stop, at z5 a `BUS_COLOUR` stroke of width 2 passes within 3 px and an arc of radius 2.5 is centred on it; at z4 neither appears.
    - `a road with several bus routes is drawn once`: over a segment shared by two bus routes at z6, exactly one `BUS_COLOUR` stroke segment lies within 1 px of its midpoint.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/map`
Expected: FAIL.

- [ ] **Step 3: Implement** the label (`stopLabel`, `addTransit` already takes every non-rail stop), `StopInfo.mode` for buses, the Type row `info.mode === 'bus' ? 'Bus stop' : …`, the picker's zoom rule, and the tile layer as specified.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx tsc --noEmit && npx vitest run tests/map`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/map tests/map
git commit -m "map: bus lines, stops, labels and journeys"
```

---

### Task 4: Pick a route from a stop's panel, and end-to-end

**Files:**
- Modify: `src/map/ui.ts`, `src/map/transit.ts`, `src/main.ts`, `tests/e2e/map.e2e.mjs`, `index.html`
- Test: `tests/map/transit.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: Task 3.
- Produces:
  ```ts
  // src/map/ui.ts: UIHooks gains
  pickRoute(routeId: string | null): void;
  //   showStop renders each route row as a button (class "route"); clicking it calls pickRoute(id) and marks it
  //   "picked"; clicking the picked row again calls pickRoute(null). Hiding or replacing the panel calls pickRoute(null).
  // src/map/transit.ts
  /** A picked route over the tiles, in screen space: its track in its colour, 5 px, with its stops as rings. */
  export function drawRoute(ctx: CanvasRenderingContext2D, cam: Camera, r: TransitRoute, city: City): void;
  ```
  - `main.ts` keeps `pickedRoute: TransitRoute | null`, draws it after the tiles and before the journey, and clears it on a new city, on selecting a plot, and when the panel closes. `window.__debug.pickedRoute(): string | null` returns its id.

- [ ] **Step 1: Write the failing tests**
  - `tests/map/transit.test.ts`: `drawRoute strokes the track and rings the stops`: with a recording stub context, `drawRoute` on a bus route strokes `track.length - 1` segments in `BUS_COLOUR` at width 5 and draws one arc per stop.
  - `tests/e2e/map.e2e.mjs`, after the tram journey:
    - search the first bus route's first stop by name; choose `<name> bus stop`;
    - the panel contains `Bus stop` and `every`;
    - click its first `.route` row: `__debug.pickedRoute()` is that route's id and the row has class `picked`;
    - click the row again: `pickedRoute()` is null; pick it again, then click empty water: the panel hides and `pickedRoute()` is null;
    - plan a journey from that bus stop to the sample address: the panel contains `Total`; no page errors.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/map/transit.test.ts && npm run build && npm run test:e2e`
Expected: FAIL.

- [ ] **Step 3: Implement** `pickRoute`, the route row buttons, `drawRoute`, `pickedRoute` in `main.ts`, the debug hook. In `index.html`'s `claude:search` description, add buses: "…street-running tram lines out to the suburbs, a dense network of numbered bus routes, …" and "search … subway, tram or bus stops, plan a journey on foot, by rail, subway, tram and bus".

- [ ] **Step 4: Run all the checks**

Run: `npx tsc --noEmit && timeout 1500 npx vitest run && npm run build && npm run test:e2e`
Expected: all pass; e2e prints `e2e OK`. Run the full suite on its own (the timing tests are load-sensitive).

Then open the built map on seed 1 and check by eye: no bus lines at whole-city zoom; plain bus lines and stop markers at street zoom; a picked route drawn across the city; a bus stop panel. Take screenshots for the report.

- [ ] **Step 5: Commit**

```bash
git add src/map src/main.ts tests/map tests/e2e/map.e2e.mjs index.html
git commit -m "map: pick a route from a stop; buses end to end"
```
