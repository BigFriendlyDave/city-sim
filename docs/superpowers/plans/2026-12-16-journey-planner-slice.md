# Journey Planner and Underground (Stage 2, Slice 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a generated transit network (the existing rail lines as routes, plus 1–3 new underground routes) and a
journey planner over walking, rail and underground, with a From/To box and a legs panel on the map.

**Architecture:** A new pipeline stage `transit` runs after `units`. It reads the finished stage-1 city and returns
a `TransitNetwork` (routes, stops, interchanges) stored on `City.transit`. `generateCity` assembles the city before the
`transit` stage and hands it to an `onCity` callback. The worker posts that city at once, then posts the network as a
second message. The worker stays open to build the planner's graph and answer `plan` requests. The planner is a pure
Dijkstra over walkable road nodes plus per-route, per-direction platform states.

**Tech Stack:** TypeScript (strict), Vitest, Vite, QuickJS engine test, Node Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-16-journey-planner-slice-design.md`

## Global Constraints

- Deterministic: in `src/gen/` and `src/transit/`, trig and roots come from `src/core/dmath`, never `Math.sin/cos/atan2/hypot/sqrt` (`tests/core/forbidden-math.test.ts` enforces this). Every sort is a total order (ties broken by id).
- `GENERATOR_VERSION = 6`. Version 5 cities differ only by `transit`.
- Every stage up to `units` stays byte-identical. With `version` set to 3 and `transit` set to `null`, `hashCity` gives the existing values: 1@4000 `307040553`, 1@6000 `1338154869`, 4@6000 `3141132772`.
- `hashCity` covers `transit` when it is non-null.
- Speeds: underground `30` km/h, rail `45` km/h, walking `5` km/h. Headways: underground `4` min, mainline rail `15` min, low-level rail `30` min. The wait when boarding is half the headway.
- Interchange: a walk of at most `150` m along the road graph between two stops' entrances.
- Underground loop: 12–16 stations at full size. Station spacing about 600–900 m × k, where `k = size / 15000`.
- Small maps (size 3000–6000) get at least one underground route and never throw.
- Performance limits:
  - `transit` stage: at most 1500 ms at full size;
  - planner graph build: at most 1000 ms at full size;
  - each query: at most 300 ms at full size;
  - full generation: no more than about 12 s.
- The first map appears no later than today: the city is posted before the `transit` stage runs.
- Walking never uses `motorway` edges. It crosses water only on road edges, which reach water only as bridges.
- Commits end with the two trailer lines from the session attribution (`Co-Authored-By: …` / `Claude-Session: …`). No model IDs in commits or code.
- Full suite command: `timeout 1500 npx vitest run`. Typecheck: `npx tsc --noEmit`. e2e: `npm run build && npm run test:e2e`.

## Review Focus

1. **Points off the network.** A From/To point inside a park, in water, or on a far bank with no bridge nearby should still give the walk-only or transit answer from the nearest walkable node on the point's own land region, or `null` when nothing is reachable. It must never throw or walk across water. Tested in Task 5 (`snaps to the same bank`).
2. **From and To the same place.** This gives a journey of 0 minutes with no legs, not a ride to the next stop and back. Tested in Task 5.
3. **A route shorter than two stops after placement.** On a cramped small map the loop can lose stations to water. If fewer than 6 stations survive, the loop is replaced by a single crossing route, and no route ever has fewer than 2 stops. Tested in Task 3 (`every route has at least 2 stops, small sizes`).
4. **Planning while a new city generates.** The user types From/To and then presses New city. The old plan request must be dropped (rejected with `superseded`), not answered with the old city's journey. Tested in Task 6.
5. **Station panel before transit arrives.** Clicking a rail station in the first seconds after the map appears, before `transit` has arrived, shows today's panel with no routes section and no error. Tested in Task 7 (`stopInfo` with `transit: null`).

---

## File map

| File | Responsibility |
| --- | --- |
| `src/model/types.ts` | `TransitNetwork`, `TransitRoute`, `TransitStop`, `Interchange`, `City.transit`, version 6 |
| `src/core/hash.ts` | Hash the transit network |
| `src/gen/city.ts` | `transit` stage, `Pipeline.transit`, `generateCity` `onCity` hook |
| `src/transit/walk.ts` | Walking graph over roads (no motorways) and bounded Dijkstra, shared by generation and the planner |
| `src/gen/transit.ts` | `buildTransit`: orchestrates rail routes, underground, interchanges, minutes |
| `src/gen/transit/rail.ts` | Rail lines → routes and stops |
| `src/gen/transit/underground.ts` | Loop and crossing routes: anchors, stations, entrances, tunnel alignment, names |
| `src/transit/planner.ts` | `buildJourneyGraph`, `planJourney` (pure) |
| `src/worker/genWorker.ts`, `src/worker/client.ts` | Second `transit` message; `plan` request/response |
| `src/map/transit.ts` | Stop picker, `stopInfo`, journey overlay drawing |
| `src/map/tiles.ts`, `src/map/search.ts`, `src/map/ui.ts`, `src/main.ts` | Drawing the underground, searching stops, the From/To box, the legs panel |

---

### Task 1: Transit model, version 6, hash, and the `transit` stage with rail routes

**Files:**
- Modify: `src/model/types.ts`, `src/core/hash.ts`, `src/gen/city.ts`
- Create: `src/gen/transit.ts`, `src/gen/transit/rail.ts`
- Test: `tests/gen/transit.test.ts`, `tests/gen/city.test.ts`

**Interfaces:**
- Produces (in `src/model/types.ts`):
  ```ts
  export type TransitMode = 'rail' | 'underground';
  export interface TransitStop {
    id: string;            // rail: `r${railNodeId}`; underground: `u${n}` from 1
    name: string;
    at: Vec2;
    entrance: number;      // road node id
    routeIds: string[];    // sorted
    railNode?: number;
  }
  export interface TransitRoute {
    id: string;            // rail: the line id (L1, LL1); underground: U1 (the loop, or the first crossing route if there is no loop), U2, U3
    mode: TransitMode;
    name: string;
    colour: string;        // '#rrggbb'
    stopIds: string[];     // in order; a loop does not repeat its first stop
    loop: boolean;
    headway: number;       // minutes
    track: Vec2[];         // polyline through the stops in order (a loop's track is closed: it ends back at stop 0)
    minutes: number[];     // ride minutes stop i → i+1; length stopIds.length - 1, or stopIds.length for a loop
  }
  export interface Interchange { a: string; b: string; metres: number; minutes: number } // a < b
  export interface TransitNetwork { routes: TransitRoute[]; stops: TransitStop[]; interchanges: Interchange[] }
  // City gains: transit: TransitNetwork | null
  ```
- Produces: `GENERATOR_VERSION = 6`, `STAGES` ending in `'transit'`, `Pipeline.transit: TransitNetwork`.
- Produces: `generateCity(seed, opts: GenOptions & { onStageTime?; onCity?: (c: City) => void }): City`. `onCity` gets the city with `transit: null`, before the `transit` stage runs. The returned city has `transit` set. `stats.genMs` is the time to `onCity`.
- Produces (`src/gen/transit.ts`): `export function buildTransit(seed: number, p: Pipeline): TransitNetwork` and constants `RAIL_KMH = 45`, `UNDERGROUND_KMH = 30`, `WALK_KMH = 5`, `HEADWAY = { mainline: 15, lowlevel: 30, underground: 4 }`, `INTERCHANGE_M = 150`.
- Produces (`src/gen/transit/rail.ts`): `export function railRoutes(rail: { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[] }, transfers: Transfer[]): { routes: TransitRoute[]; stops: TransitStop[] }`.
  - Each line gives one route, with its stations in line order.
  - The track is the line's edges joined, with no repeated vertex at joins.
  - `minutes[i]` is the track length between station i and i+1, converted at `RAIL_KMH`.
  - Colour comes from a fixed palette by line index.
  - Name: `Line L1` and so on.
  - One stop per station node, with `entrance` taken from its `station_entrance` transfer.

- [ ] **Step 1: Write the failing tests**

In `tests/gen/transit.test.ts` (cache `generateCity(1, { size: 6000 })` and `generateCity(4, { size: 6000 })` in `beforeAll`):
- `rail routes mirror rail lines`:
  - `city.transit!.routes.filter(r => r.mode === 'rail').map(r => r.id)` equals `city.rail.lines.map(l => l.id)`;
  - each route's `stopIds` equals the line's station node ids, as `r${id}`, in line order;
  - `loop` is false;
  - `headway` is 15 for mainline lines and 30 for low-level lines.
- `every stop has an entrance on the road graph`: `0 <= s.entrance < city.roads.nodes.length` for every stop, and every rail stop's entrance equals its `station_entrance` transfer's `roadNode`.
- `ride minutes follow track length`: for each rail route, `sum(minutes)` equals `polylineLength(track) / 1000 / 45 * 60` (within 1e-6), and every `minutes[i] > 0`.
- `stops list their routes`: for every route r and every id in `r.stopIds`, the stop's `routeIds` includes `r.id`, and each `routeIds` array is sorted.

In `tests/gen/city.test.ts`:
- Change the version test to expect `6`.
- `stages up to units are unchanged`: for each of `[1, 4000, 307040553]`, `[1, 6000, 1338154869]`, `[4, 6000, 3141132772]`, `hashCity({ ...generateCity(seed, { size }), version: 3, transit: null })` equals the value.
- `hash covers transit`: changing one stop's `at.x` by 1 changes `hashCity`.
- `onCity comes before transit`: with `onCity: c => { seen = c.transit }`, `seen` is `null` and the returned city's `transit` is not null.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/gen/transit.test.ts tests/gen/city.test.ts`
Expected: FAIL (`transit` is undefined; version is 5).

- [ ] **Step 3: Implement**
  - Add the types and version.
  - In `hashCity`, after transfers and before stats:
    - when `c.transit` is non-null, hash each route (id, mode, name, colour, loop, headway, stopIds, track points, minutes);
    - each stop (id, name, at, entrance, routeIds, railNode ?? -1);
    - each interchange (a, b, metres, minutes);
    - nothing when it is null.
  - Add `'transit'` as the last entry of `STAGES` and `transit: () => { p.transit = buildTransit(seed, p as Pipeline); }`.
  - In `generateCity`, set `transit: null` on the assembled city. Use `runPipeline`'s `before` hook: when the stage is `'transit'`, assemble the city from the partial pipeline and call `opts.onCity`. Then set `city.transit = p.transit` after the run.
  - `buildTransit` for now returns `railRoutes(...)` with `interchanges: []`.
  - Update the `hashCity` doc comment to list transit.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/gen/transit.test.ts tests/gen/city.test.ts`
Expected: PASS.

- [ ] **Step 5: Run the full suite and typecheck**

Run: `npx tsc --noEmit && timeout 1500 npx vitest run`
Expected: all pass. A test that pins `STAGES` or the version needs updating to the new values, and only that.

- [ ] **Step 6: Commit**

```bash
git add src/model/types.ts src/core/hash.ts src/gen/city.ts src/gen/transit.ts src/gen/transit/rail.ts tests/gen/transit.test.ts tests/gen/city.test.ts
git commit -m "transit: model, version 6, rail lines as routes"
```

---

### Task 2: Walking graph, interchanges and walk times

**Files:**
- Create: `src/transit/walk.ts`
- Modify: `src/gen/transit.ts`
- Test: `tests/transit/walk.test.ts`, `tests/gen/transit.test.ts`

**Interfaces:**
- Consumes: `Graph` (`city.roads`) and `TransitStop` from Task 1.
- Produces (`src/transit/walk.ts`):
  ```ts
  export interface WalkGraph {
    n: number;                       // road node count
    xs: Float64Array; ys: Float64Array;
    adjStart: Int32Array;            // CSR: neighbours of node i are adj[adjStart[i] .. adjStart[i+1])
    adj: Int32Array; adjLen: Float64Array; adjEdge: Int32Array; // neighbour node, metres, road edge id
  }
  export function buildWalkGraph(roads: Graph): WalkGraph;          // every edge but cls 'motorway', both ways, length = polyline length
  export function walkFrom(g: WalkGraph, src: number, maxMetres: number): Map<number, number>; // node → metres, bounded Dijkstra
  export function walkPath(g: WalkGraph, src: number, dst: number, maxMetres: number): { metres: number; nodes: number[] } | null;
  export class MinHeap { push(key: number, v: number): void; pop(): number; get size(): number } // ties by v, ascending
  ```
  - Dijkstra pops by `(metres, node id)`, so the result is the same in every engine.
- Produces in `buildTransit`:
  - every pair of stops whose entrances are within `INTERCHANGE_M` walking gives one `Interchange`, with `a < b` (string order);
  - `minutes = metres / 1000 / WALK_KMH * 60`;
  - two stops of the same rail station never pair, since each station is one stop;
  - the list is sorted by `(a, b)`.

- [ ] **Step 1: Write the failing tests**

`tests/transit/walk.test.ts`, on a hand-built `Graph`:
- A square of 4 nodes with 100 m sides, plus one motorway edge across the diagonal.
- `walkFrom(g, 0, 1000)` gives the opposite corner at 200, not 141, because motorways are excluded.
- `walkFrom(g, 0, 150)` leaves out the opposite corner.
- `walkPath` returns the node list `[0, 1, 2]` or `[0, 3, 2]`. Both are 200 m, so the tie goes to the lower node id first: `[0, 1, 2]`.

`tests/gen/transit.test.ts`:
- `interchanges are short walks on roads`: for each interchange,
  - `walkPath(buildWalkGraph(city.roads), entrance(a), entrance(b), 150)` is non-null;
  - its `metres` equals the stored metres (1e-6);
  - and the stored metres are at most 150.
- `interchange walks cross water only on bridges`: every road edge on each interchange path either has `bridge: true` or has no vertex where `isWater` (from `runPipeline(seed, { size, until: 'rail' }).w`) is true.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/transit/walk.test.ts tests/gen/transit.test.ts`
Expected: FAIL (module `src/transit/walk` not found).

- [ ] **Step 3: Implement `src/transit/walk.ts` and the interchange pass in `buildTransit`**

Use one `walkFrom(entrance, INTERCHANGE_M)` per stop, and pair it with each later stop whose entrance is in the result.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/transit/walk.test.ts tests/gen/transit.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/transit/walk.ts src/gen/transit.ts tests/transit/walk.test.ts tests/gen/transit.test.ts
git commit -m "transit: walking graph and interchanges"
```

---

### Task 3: The underground loop

**Files:**
- Create: `src/gen/transit/underground.ts`
- Modify: `src/gen/transit.ts`, `src/gen/names.ts` (export a refactor only)
- Test: `tests/gen/underground.test.ts`

**Interfaces:**
- Consumes:
  - `routeRail(ctx, start, goal, { radius, startHeading, endHeading, gridFree: true, railFree: true, tunnel: { inside: () => true, portalOk: () => false }, maxExpand })` from `src/gen/rail/cost.ts`;
  - `CostCtx` built in transit as `{ size, k, t: p.t, water: p.w, grid: new GridFrame(p.gridPolygon), roadMask: new Mask(size), railMask: new Mask(size) }`;
  - `p.w.isWater`, `p.w.region`, `p.w.segmentWet`;
  - `p.g.nearestNode`, `p.shopping`, `p.streets`, the rail stops from Task 1, `walkFrom` from Task 2.
- Produces (`src/gen/transit/underground.ts`):
  ```ts
  export const LOOP_R = 1700;        // m × k: ring radius about the centre (10.7 km circumference at full size)
  export const UG_SPACING = 750;     // m × k: target station spacing
  export const UG_MIN_LOOP = 6;      // fewer surviving stations: no loop (Review Focus 3)
  export const UG_RAIL_CLEAR = 60;   // m × k: no underground station this close to any rail track
  export const UG_RADIUS = 250;      // m × k: tunnel curve radius
  export const ANCHOR_REACH = 450;   // m × k: how far from the ring an anchor may pull a station
  export interface UndergroundPlan { routes: TransitRoute[]; stops: TransitStop[] }
  export function planUnderground(seed: number, p: Pipeline, railStops: TransitStop[], ctx: CostCtx): UndergroundPlan;
  ```
- Produces (`src/gen/names.ts`): `export function stationDistrict(...)`. The existing private function is exported unchanged, with no change in output.

**Placement (decided here; the details of the search are the implementer's):**
- **Stations.** The ring is centred on `p.centre` with radius `LOOP_R × k`. There are `N = clamp(round(2π·R / (UG_SPACING·k)), 12, 16)` stations (14 at every size, since both terms scale by k). They sit at equal angles, starting from a seeded angle. Dropped slots (below) can leave fewer on small maps.
- **Anchors.** Each ring slot takes the best anchor in its angular sector, if one lies within `ANCHOR_REACH × k` of the ring point. Priority, in order:
  1. a rail stop that is a terminus or a low-level station;
  2. any other rail stop;
  3. the shopping `hub`;
  4. a `high_street`;
  5. a `parade`.
  - A shopping area's point is the midpoint of the longest of its streets' lines.
  - At a rail anchor, the station goes near the rail stop, `UG_RAIL_CLEAR × k` or more from any rail edge, so that its entrance walk to the rail entrance is at most `INTERCHANGE_M`. That makes the interchange.
- **Dry land.** A station point in water, or within `UG_RAIL_CLEAR × k` of rail track, slides along the ring in steps of 25 m, at most half a spacing each way. If it finds no spot, the slot is dropped.
- **Entrance.** The nearest road node within 250 m × k where:
  - `region(node) === region(station)`;
  - `!segmentWet(station, node)`;
  - the node has a non-motorway edge.
  - A slot with no such node is dropped.
- **Track.** `routeRail` runs between consecutive stations. `startHeading` is the previous piece's end heading, and the last piece closes to station 0. A piece that returns `null` drops its end station, and the router retries to the next one.
- **Clearance from the low-level tunnels.** A piece may cross a low-level tunnel at an angle of 30° or more. It may not run within 40 m × k of one for more than 100 m × k. A piece that breaks this rule counts as `null`.
- **Rail interchange.** If no station is anchored on a rail stop, the slot nearest the most central rail terminus is forced onto it.
- **Too few stations.** If fewer than `UG_MIN_LOOP` stations survive, build a crossing route instead (Task 4's `planCrossing`), and give it id `U1`.

**Naming:**
- An underground stop takes the name of `stationDistrict`'s district.
- If an earlier underground stop already has that name, it takes the name of the anchored shopping area or the nearest street instead.
- If the name is still taken, it gets the suffix ` North`, ` East`, ` South` or ` West`, by its compass bearing from the other stop.
- The route is named `Circle` and coloured `#e8731a`.

- [ ] **Step 1: Write the failing tests**

`tests/gen/underground.test.ts`:
- Full-size city cache: seeds `1, 8, 21` at full size.
- Small city cache: `1@4000, 1@6000, 4@6000, 12@6000`, and `5@3000` for QuickJS's city.

The tests:
- `full size has a loop of 12-16 stations`: one route with `mode === 'underground' && loop`, and `12 <= stopIds.length <= 16`.
- `loop does not double back`:
  - the stations' angles about `city.centre` strictly increase (unwrapped) in one direction, with a total turn of 2π;
  - the track has no self-intersection between non-adjacent segments.
- `loop crosses the river`: on seeds 1 and 8, the track crosses `river` (and on seed 8, `river-b`). Test it with `segmentWet` on track segments, or by sides of the river frame.
- `underground stations are dry with a same-bank entrance`: for every underground stop,
  - `!isWater(at)`;
  - `region(at) === region(entrance)`;
  - `!segmentWet(at, entrance)`.
- `no underground station on rail track`: every underground stop is at least `60 × k` m from every rail edge polyline.
- `each underground route interchanges with rail`: some interchange pairs one of its stops with a rail stop.
- `anchors on the centre's rail termini`: at full size, the loop has a stop within an interchange of at least one terminus rail stop.
- `every route has at least 2 stops, small sizes`: for each small city, there is at least one underground route, every route has `stopIds.length >= 2`, and generation does not throw.
- `stage clearance from low-level tunnels`: no stretch of underground track longer than `100 × k` m runs within `40 × k` m of a low-level tunnel edge.
- `names are unique among underground stops`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/gen/underground.test.ts`
Expected: FAIL (no underground routes).

- [ ] **Step 3: Implement `planUnderground` and call it from `buildTransit` before the interchange pass**

The underground stops get ids `u1..` in route order.

- [ ] **Step 4: Run the tests to verify they pass, and check the time**

Run: `npx vitest run tests/gen/underground.test.ts tests/gen/transit.test.ts`
Expected: PASS.

Measure the `transit` stage for seeds 1, 8 and 21 at full size with `onStageTime`. Each should be 1500 ms or less. If one is over, lower `maxExpand` or the piece length before going on.

- [ ] **Step 5: Commit**

```bash
git add src/gen/transit/underground.ts src/gen/transit.ts src/gen/names.ts tests/gen/underground.test.ts
git commit -m "transit: underground loop"
```

---

### Task 4: Crossing routes, timing and engines

**Files:**
- Modify: `src/gen/transit/underground.ts`, `tests/gen/underground.test.ts`, `tests/engines/quickjs.test.ts`, `tests/gen/transit.test.ts`

**Interfaces:**
- Produces: `export function planCrossing(seed: number, p: Pipeline, railStops: TransitStop[], ctx: CostCtx, taken: TransitStop[]): { route: TransitRoute; stops: TransitStop[] } | null`.
  - It runs through the centre between two anchors on opposite sides, outside the loop, about `1.6 × LOOP_R × k` from the centre.
  - Stations are spaced at `UG_SPACING × k`, with the same dry, entrance, clearance and naming rules as the loop.
  - It shares the loop's stop where it passes within `INTERCHANGE_M` walking of a loop station's entrance. The shared stop then lists both routes.
  - Its name is `<first stop name> – <last stop name>` (with an en dash). Colours are `#2a7fd4` for U2 and `#2fa35a` for U3.
- At full size (`k >= 1`), a seeded 1 or 2 crossing routes. Below full size, none, unless Task 3 needs one in place of the loop. Each must still interchange with rail; a crossing route that cannot is dropped.

- [ ] **Step 1: Write the failing tests**

`tests/gen/underground.test.ts`:
- `full size has 1-3 underground routes, one loop`: over seeds `1, 8, 21`, `1 <= count <= 3` and exactly one loop. At least one of the three seeds has a crossing route.
- `crossing routes do not double back`: the projection of the stations onto the end-to-end axis strictly increases.
- `crossing routes reach rail`: as in Task 3.

`tests/gen/transit.test.ts`:
- `transit stage time`: the best of 3 `onStageTime('transit')` for seed 1 at full size is 1500 ms or less.

`tests/engines/quickjs.test.ts`:
- The existing seed 5 / 3000 `hashCity` comparison now covers transit. Add `expect(city.transit!.routes.some(r => r.mode === 'underground')).toBe(true)` beside it.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/gen/underground.test.ts`
Expected: FAIL (no crossing routes).

- [ ] **Step 3: Implement `planCrossing` and the route count in `planUnderground`**

- [ ] **Step 4: Run the tests, the engine test and the full suite**

Run: `npx tsc --noEmit && timeout 1500 npx vitest run`
Expected: all pass, including QuickJS.

Note the full-size `generateCity` time for seed 1 in the report. It should be no more than about 12 s.

- [ ] **Step 5: Commit**

```bash
git add src/gen/transit/underground.ts tests/gen/underground.test.ts tests/gen/transit.test.ts tests/engines/quickjs.test.ts
git commit -m "transit: underground crossing routes"
```

---

### Task 5: The journey planner

**Files:**
- Create: `src/transit/planner.ts`
- Test: `tests/transit/planner.test.ts`

**Interfaces:**
- Consumes: `WalkGraph`, `buildWalkGraph`, `MinHeap` (Task 2); `City.transit` (Task 1); the speed constants (Task 1). The planner imports these constants from `src/gen/transit.ts`.
- Produces:
  ```ts
  export type Leg =
    | { kind: 'walk'; from: Vec2; to: Vec2; minutes: number; path: Vec2[] }
    | { kind: 'wait'; stopId: string; routeId: string; minutes: number }
    | { kind: 'ride'; routeId: string; board: string; alight: string; stops: number; minutes: number; path: Vec2[] };
  export interface Journey { legs: Leg[]; minutes: number }
  export interface JourneyGraph { /* opaque to callers */ }
  export function buildJourneyGraph(city: City): JourneyGraph;   // needs city.transit non-null
  export function planJourney(g: JourneyGraph, from: Vec2, to: Vec2): Journey | null;
  ```
- **Algorithm.**
  - States are:
    - road nodes `0..n-1`;
    - then one platform state per (route, direction, stop index), where a loop has 2 directions and a line also has 2.
  - Edges:
    - walking on the road graph at `WALK_KMH`;
    - entrance node → platform: `headway / 2`, which is the wait;
    - platform i → platform i+1 in the same direction: `minutes[i]`;
    - platform → its stop's entrance node: 0.
  - Each point snaps to the nearest walk-graph node:
    - the snap takes the nearest of the 8 nearest-by-distance road nodes whose straight segment to the point crosses no edge of any `city.water` body's `polygon`. The planner has no `Water` raster, so this stands in for the same-bank test;
    - the access walk is the straight line at `WALK_KMH`;
    - if no candidate lies within 500 m, return `null`.
  - Run Dijkstra from the From node. It stops when the To node is popped. Heap ties are broken by state id.
  - Build legs from the predecessor chain:
    - consecutive walk edges merge into one walk leg;
    - a wait leg comes before each ride;
    - one ride leg covers a run of the same platform direction.
  - When From and To snap to the same node, the result is `{ legs: [], minutes: <straight-line walk> }`. When the points are equal, that is 0.
  - `minutes` is the sum of the leg minutes.

- [ ] **Step 1: Write the failing tests**

`tests/transit/planner.test.ts` (use the seed 1 full-size city with transit, built once in `beforeAll`; a 600 s hook timeout):
- `walk-only for a short trip`: two road nodes about 300 m apart give a journey whose legs are all `walk`, with minutes about `300m / 5 km/h`. That is, between the graph distance and 1.5 times it.
- `never slower than walking`: for 20 seeded pairs of plot centroids,
  - `planJourney(...).minutes` is at most the pure-walk Dijkstra time between the same snapped nodes plus the access walks;
  - and at most `1e-9` beyond it.
- `uses the underground across the centre`: between two loop stations on opposite sides, the journey has a `ride` on the loop route, and `minutes` is less than walking.
- `waits are half the headway`: every `wait` leg equals `route.headway / 2`.
- `ride legs are consistent`: `stops` equals the index distance along the direction, and the minutes equal the sum of `route.minutes` over that run.
- `no ride past the destination`: for each of the 20 journeys, take each ride leg and each stop it passes before alighting. Compute the journey's minutes up to that stop, plus the walk from that stop's entrance to To (the `walkPath` metres at `WALK_KMH`, plus the access walk). The journey's `minutes` is no greater than that, within 1e-9.
- `same place is zero` (Review Focus 2): `planJourney(g, p, p)` is `{ legs: [], minutes: 0 }`.
- `snaps to the same bank` (Review Focus 1): a point in the river near one bank gives a first walk leg whose path does not cross water, by the same bridge-or-dry test as in Task 2.
- `deterministic`: two calls give deep-equal journeys.
- `fast enough`: `buildJourneyGraph` takes at most 1000 ms, and the slowest of the 20 queries takes at most 300 ms (best of 2 runs).

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/transit/planner.test.ts`
Expected: FAIL (module not found).

- [ ] **Step 3: Implement `src/transit/planner.ts`**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/transit/planner.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/transit/planner.ts tests/transit/planner.test.ts
git commit -m "transit: journey planner"
```

---

### Task 6: Worker protocol: transit message and plan requests

**Files:**
- Modify: `src/worker/genWorker.ts`, `src/worker/client.ts`
- Test: `tests/worker/client.test.ts`

**Interfaces:**
- Messages:
  ```ts
  export type GenRequest =
    | { type: 'generate'; seed: number; size: number; jobId: number }
    | { type: 'plan'; jobId: number; reqId: number; from: Vec2; to: Vec2 };
  export type GenResponse =
    | { type: 'progress'; jobId: number; stage: string; frac: number }
    | { type: 'city'; jobId: number; city: City }                 // transit: null
    | { type: 'transit'; jobId: number; transit: TransitNetwork }
    | { type: 'journey'; jobId: number; reqId: number; journey: Journey | null };
  ```
- The worker:
  - calls `generateCity` with `onCity: c => post({ type: 'city', ... })`;
  - posts `transit`;
  - then builds the `JourneyGraph` and keeps it, along with the city with transit;
  - answers `plan` with `planJourney`.
  - A `plan` that arrives before the graph is ready is queued until the graph exists.
- `CityClient`:
  - `generate(seed, size, onProgress?, onTransit?: (t: TransitNetwork) => void): Promise<City>` resolves on `city` and keeps the worker open.
  - `onTransit` is called on `transit`.
  - `plan(from: Vec2, to: Vec2): Promise<Journey | null>` rejects with `Error('no city')` when there is no current job.
  - A new `generate` terminates the old worker and rejects the old job's pending plans with `Error('superseded')` (Review Focus 4).

- [ ] **Step 1: Write the failing tests**

`tests/worker/client.test.ts`, using the existing fake worker:
- `keeps the worker open after the city`: after `city`, `terminate` has not been called. After `transit`, `onTransit` received the network.
- `plan round-trips`: `client.plan(a, b)` posts a `plan` with the job's id. Emitting `journey` with that `reqId` resolves with it.
- `new city supersedes pending plans`: a pending `plan` rejects with `superseded` when `generate` runs again, and the old worker was terminated.
- Keep the existing two tests, adjusted so the first worker is terminated by the second `generate`.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/worker/client.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement the worker and client changes**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npx vitest run tests/worker/client.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/worker/genWorker.ts src/worker/client.ts tests/worker/client.test.ts
git commit -m "worker: post transit after the city; answer plan requests"
```

---

### Task 7: The underground and stops on the map

**Files:**
- Create: `src/map/transit.ts`
- Modify: `src/map/tiles.ts`, `src/map/search.ts`, `src/map/ui.ts`, `src/main.ts`
- Test: `tests/map/transit.test.ts`, `tests/map/search.test.ts`, `tests/map/tiles.test.ts`

**Interfaces:**
- Produces (`src/map/transit.ts`):
  ```ts
  export interface StopRouteInfo { id: string; name: string; colour: string; mode: TransitMode; every: number /* headway minutes */; prev: string | null; next: string | null /* neighbouring stop names; a loop wraps */ }
  export interface StopInfo { name: string; underground: boolean; routes: StopRouteInfo[] /* empty while transit is null */; entrance: Vec2 | null; street: string | null }
  export function stopForRailNode(city: City, nodeId: number): TransitStop | null;
  export function stopInfo(city: City, stop: TransitStop | null, node?: RailNode): StopInfo;
  export function makeStopPicker(city: City): (p: Vec2, mpp: number) => TransitStop | null; // underground stops only, at every zoom
  ```
- **`TileCache.setTransit(t: TransitNetwork)`** clears the cached tiles. Tiles then draw each underground route's track in its colour:
  - dashed `[6, 4]` px;
  - line width 3 px at any zoom;
  - drawn above the plots and under the labels;
  - a white-filled circle of 4 px radius with a 2 px route-colour ring at each underground stop.
  - Rail routes keep today's drawing.
- **`SearchIndex.addTransit(t: TransitNetwork)`** adds every underground stop as an entry with label `${name} Subway` and `stopId`. `SearchResult` gains `stopId?: string`.
- **`UI.showStop(info: StopInfo | null)`** replaces `showStation`. The rows are:
  - `Type`;
  - one row per route: the key is the route name, and the value is `every N min · ← prev · next →`, with the missing side left out;
  - `Entrance`.
  - The same panel serves rail and underground stops.
- **`main.ts`:**
  - On `onTransit`, set `city.transit`, call `cache.setTransit` and `index.addTransit`.
  - A click tries the stop picker before the rail station picker.

- [ ] **Step 1: Write the failing tests**

`tests/map/transit.test.ts`, on the seed 1 / 6000 city:
- `stopInfo lists routes with frequency and neighbours`:
  - for a rail stop on L1, `routes` contains `{ id: 'L1', every: 15 }`;
  - `next` is the name of the stop after it, or null at the line's end;
  - for a loop stop, both `prev` and `next` are non-null.
- `stopInfo before transit` (Review Focus 5): with `{ ...city, transit: null }` and a rail station node, `routes` is `[]`, the name is the station's, and nothing throws.
- `stop picker finds underground stops at any mpp`.

`tests/map/search.test.ts`:
- `finds underground stops after addTransit`: searching for a loop stop's name returns a result with its `stopId` and the label ending ` Subway`.

`tests/map/tiles.test.ts`, following its existing style:
- `draws underground routes in colour`: after `setTransit`, a tile over a loop station has a pixel within 6 px of the station whose colour is within 30 of the route colour per channel.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/map`
Expected: FAIL.

- [ ] **Step 3: Implement `src/map/transit.ts`, the tile layer, the search entries, `showStop`, and the main wiring**

- [ ] **Step 4: Run the tests, then build**

Run: `npx vitest run tests/map && npx tsc --noEmit`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/map/transit.ts src/map/tiles.ts src/map/search.ts src/map/ui.ts src/main.ts tests/map
git commit -m "map: underground routes, stop search and the station panel's routes"
```

---

### Task 8: From/To box, journey overlay and legs panel

**Files:**
- Modify: `src/map/ui.ts`, `src/map/transit.ts`, `src/main.ts`, `tests/e2e/map.e2e.mjs`
- Test: `tests/map/transit.test.ts`

**Interfaces:**
- Consumes: `CityClient.plan` (Task 6); `SearchResult` (Task 7); `Journey` and `Leg` (Task 5).
- Produces:
  - `UIHooks.plan(from: SearchResult, to: SearchResult): void`;
  - `UI.showJourney(j: Journey | null, city: City, status?: string): void`.
- **The From/To box.**
  - A `Journey` button in the bar opens two inputs, `From` and `To`. Each has the same dropdown behaviour as the search box: factor the search box's dropdown code into a helper `attachSearch(input, hooks.search, onChoose)` and use it three times.
  - When both fields are chosen, `hooks.plan` is called.
  - `main.ts` calls `client.plan(from.at, to.at)`. The answer goes to `ui.showJourney` and to `drawJourney`. A `superseded` rejection is ignored.
  - Before transit arrives, the status reads `Timetables loading…`. The request is still sent, because the worker queues it.
- **`journeyRows(j: Journey, city: City): string[]`** in `src/map/transit.ts`. One row per leg:
  - `Walk 6 min`;
  - `Wait 2 min at Partick Subway`;
  - `Circle: Partick → Buchanan, 4 stops, 9 min`.
  - Then `Total 23 min`.
  - Minutes are rounded up to whole minutes. Each row uses its own leg's rounding, and the total is rounded on its own.
  - A null journey reads `No route found`.
- **`drawJourney(ctx, cam, j)`** draws on top of the tiles each frame:
  - walk legs dotted `[2, 4]` dark grey, 3 px;
  - ride legs solid in the route colour, 5 px;
  - a dot at From and at To.

- [ ] **Step 1: Write the failing tests**

`tests/map/transit.test.ts`:
- `journey rows`: a hand-made journey of walk 5.2, wait 2, ride 8.1 (3 stops), and walk 1.0 gives:
  ```
  ['Walk 6 min', 'Wait 2 min at <stop> Subway', 'Circle: <a> → <b>, 3 stops, 9 min', 'Walk 1 min', 'Total 17 min']
  ```
  The raw minutes sum to 16.3, which rounds up to 17.
- `no journey`: `journeyRows(null, city)` equals `['No route found']`.

`tests/e2e/map.e2e.mjs`, after the existing checks on seed 7:
- Wait for `window.__city.transit`.
- Open Journey.
- Type the first loop stop's name in From and choose the first result.
- Type the sample address (`__debug.sampleAddress()`) in To and choose it.
- Wait for `.panel` text to contain `Total`.
- Assert that no page errors occurred.

- [ ] **Step 2: Run them to verify they fail**

Run: `npx vitest run tests/map/transit.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement `attachSearch`, the Journey box, `journeyRows`, `drawJourney`, and the main wiring**

- [ ] **Step 4: Run all the checks**

Run: `npx tsc --noEmit && timeout 1500 npx vitest run && npm run build && npm run test:e2e`
Expected: all pass. e2e prints `e2e OK`.

Then open the built map in the browser (same as the e2e server) on seed 1 and check by eye:
- the loop is visible in colour at the whole-city zoom;
- a station click shows the routes;
- a journey draws.

Take a screenshot for the report.

- [ ] **Step 5: Commit**

```bash
git add src/map/ui.ts src/map/transit.ts src/main.ts tests/map/transit.test.ts tests/e2e/map.e2e.mjs
git commit -m "map: From/To journey box, overlay and legs panel"
```
