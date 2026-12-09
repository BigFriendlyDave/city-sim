# Rivers That Follow the Land — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rivers enter and leave the 15 km square on any sides (≥90° apart round the middle), follow carved valleys, meander where flat, and come as Glasgow-like (main + Kelvin/Cart tributaries) or Pittsburgh-like (two rivers meeting at the city) systems. Everything built around them follows the local river direction.

**Architecture:** A new seeded course layout (`src/gen/courses.ts`) runs first and decides every river's course, the city anchor and the city bank. Terrain carves valleys along those courses. Water routes each river along its valley floor, with meander strength scaled by flatness. The bank/region raster generalises to 2 or 3 land regions. Compass-based rules in centre, water, rail, motorways and main roads become rules in the local river frame (downstream tangent, normal towards the city bank).

**Tech Stack:** TypeScript (strict), Vite, Vitest, QuickJS cross-engine hash test, Playwright (preinstalled; never `playwright install`).

**Spec:** `docs/superpowers/specs/2026-12-09-river-any-angle-design.md`

## Global Constraints

- **Determinism:**
  - Seeded RNG via `deriveSeed`.
  - Only `src/core/dmath` in `src/core` and `src/gen`: no `Math.sin/cos/tan/atan2/exp/log/pow/hypot`, hyperbolics, `log1p`, `expm1`, non-integer `**` or `Date`.
  - Every sort is a total order.
  - QuickJS and V8 hashes stay equal.
- **Entry and exit:** on different sides of the map, ≥90° apart as seen from the map middle, and ≥15% × size from a corner.
- **Course near the middle:** the main course passes within 15% × size of the map middle.
- **Edges:** no river within 300 m × k of a map edge, except within 1 km × k of where it enters or leaves.
- **City types:** Pittsburgh-like is about 1 in 4 cities. The city bank is 50/50.
- **Valley floors:**
  - The main floor falls 15–25 m across the map (seeded), monotonically downstream.
  - Main floor half-width is about 950 m × k.
  - Tributary valley half-width is 250–400 m × k.
  - Tributaries meet the main floor at the confluence height.
- **River widths:**
  - Pittsburgh-like upstream rivers are each about 70% of the main width, and the joined river is full width.
  - Width follows the stage-1 profile, as a fraction of river length.
- **Centre:**
  - 780–980 m × k from the nearest river reach, on the city bank, with the grid dry.
  - Grid angle is the local river bearing ± 5°.
  - Pittsburgh-like cities put the centre on the point between the two upstream rivers. If it doesn't fit, retry the layout a bounded number of times, then fall back to Glasgow-like.
- **Canal:**
  - Required at full size in every city type.
  - Leaves the main river 1.5–3 km × k downstream of the centre, climbs by locks to a contour pound across the city region, and ends within the map.
  - May be dropped at small sizes (as now) or when infeasible; this is logged.
- **Tributaries:**
  - Glasgow-like cities have a Kelvin-like one on the city bank, joining downstream of the grid (stage-1 distance rules measured along river chainage), and a Cart-like one on the far bank.
  - Pittsburgh-like cities have at most one small tributary (seeded 50%).
  - Small-size thresholds (`TRIB_SMALL_SIZE`, `CANAL_MIN_STEP` and the rest) are kept as they are.
- **Stage-1 rules all stand:**
  - rail radii 400/200 m and 50–80 stations at full size;
  - rail connected, and ≥1 low-level line at size ≥6000;
  - motorway radius 300 m, 3–4 spurs ≥60° apart and ≥30° from the inner motorway's ends;
  - bridges square-on;
  - every `Ruling:` in the stage-1 PR description.
- **Calibration:**
  - Full-size seeds 1–6 keep plots ≥150k and residents 650k–800k.
  - Only global constants may be retuned, never individual seeds.
  - Spur bearings across seeds 1–6 cover ≥6 of 8 sectors.
- **Time:** at most +0.5 s per seed. Measure the median of 3 for full-size seeds 1–3, interleaved against `feature/water-and-transport` on the same machine.
- **Small sizes (3000/4000/6000):** never throw, using the existing small-size fallbacks.
- **Version:** `GENERATOR_VERSION = 3`.

## Review Focus

1. **River entering or leaving through the top edge (y = 0).** The old side raster flood-filled from the top edge. The new region fill must seed from the centre. Test entries on every side at sizes 4000 and 15000.
2. **Course bends hard near the centre** (adjacent-side river). Rules that used `riverAxis` or "west of the grid" must read chainage along the river, not x. A tributary or canal must not end up upstream of where its rule says.
3. **Pittsburgh-like narrow wedge at small sizes.** The grid doesn't fit, so the code falls back to Glasgow-like. Generation must never throw, and the fallback must be tested.
4. **Mirror-image cities** (city bank on the river's left looking downstream). Every "turn towards the bank" rule must use the frame's normal, not a fixed rotation sense. Cover both handednesses in tests.
5. **Diagonal rivers about 1.4× longer.** Time and the station/plot calibration shift. Measure per seed and keep the budget.

---

## File Structure

| File | Responsibility |
|---|---|
| `src/gen/courses.ts` (new) | Seeded layout: kind, entry/exit, course polylines, confluence, anchor, city bank, tributary courses, floor fall. Pure geometry; no terrain. |
| `src/gen/riverframe.ts` (new) | Local river frame from a polyline: `chainageOf(p)`, `tangentAt(s)`, `normalAt(s)` (pointing to the city bank), `pointAt(s)`. Shared by water, centre, rail, motorways. |
| `src/gen/terrain.ts` | Carves valleys along courses (replaces `riverLineY`); drumlins kept clear of all valleys. |
| `src/gen/riverside.ts` | Region raster: flood fill seeded from the anchor, barriers are the main river bodies; `region(p)`, `side(p)`, `dist(p)`. |
| `src/gen/water.ts` (+ split) | Routes rivers on valley floors with flatness-scaled meanders; water level per vertex; tributaries, canal and docks in river-relative terms. `water.ts` is 733 lines: move tributary building to `src/gen/water/tributaries.ts` and canal/docks to `src/gen/water/canal.ts`. |
| `src/gen/centre.ts` | River-relative centre search; `riverYAt` removed. |
| `src/gen/rail/network.ts`, `rail/lowlevel.ts`, `rail/cost.ts` | Termini, trunk 1 and the connector become river- and region-relative. |
| `src/gen/motorways.ts`, `src/gen/mainroads.ts` | Edge and bank logic generalised to any river course and regions. |
| `src/gen/names.ts`, `src/gen/plotspec.ts`, `src/gen/plotworld.ts`, `src/map/labels.ts`, `src/map/search.ts` | New body ids and Pittsburgh naming. |
| `src/model/types.ts` | `WaterBody.level?`, `Terrain.courses`, `riverLineY` removed, `GENERATOR_VERSION = 3`. |

Body ids:
- `'river'` is the main river from its source to its exit. In Pittsburgh-like cities this is upstream river A plus the joined river.
- `'river-b'` is Pittsburgh-like upstream river B, kind `'river'`.
- `'tributary-city'` and `'tributary-far'` replace `'tributary-nw'` and `'tributary-s'`.

---

### Task 1: Course layout

**Files:**
- Create: `src/gen/courses.ts`, `tests/gen/courses.test.ts`

**Interfaces:**
- Produces:
```ts
export type Edge = 0 | 1 | 2 | 3; // 0 top (y=0), 1 right, 2 bottom, 3 left
export type CourseKind = 'glasgow' | 'pittsburgh';
export interface Course {
  id: 'river' | 'river-b' | 'tributary-city' | 'tributary-far';
  pts: Vec2[];          // upstream -> downstream, ~50 m spacing, smooth
  halfWidth: number;    // valley floor half-width (m)
  widthScale: number;   // river width multiplier: 1 main, ~0.7 Pittsburgh upstream B and A-above-confluence
  joinS?: number;       // chainage on 'river' where this course joins it
}
export interface Courses {
  kind: CourseKind;
  size: number;
  courses: Course[];            // 'river' first
  entry: { p: Vec2; edge: Edge }[]; // one per upstream river
  exit: { p: Vec2; edge: Edge };
  confluence?: Vec2;            // Pittsburgh-like only
  anchor: Vec2;                 // nominal centre point on the city bank
  cityNormalSign: 1 | -1;       // +1: city bank on the left of the downstream tangent (screen y-down: left = rotate tangent -90°)
  fall: number;                 // total floor fall along 'river', 15–25 m
  attempts: number;             // layout tries used (Pittsburgh wedge retry)
}
export function layoutCourses(seed: number, size: number): Courses;
```
  Tributary courses are laid out relative to the anchor and the 'river' course:
  - **City-bank tributary (Kelvin-like):** joins 'river' downstream of the anchor at stage-1 distances measured along chainage, and runs back up the city bank away from the river.
  - **Far-bank tributary (Cart-like):** joins 'river' downstream on the far bank.
  - **Small sizes:** below `TRIB_SMALL_SIZE`, the same omissions as stage 1 apply.

- [ ] **Step 1: Write failing tests** (`tests/gen/courses.test.ts`):
  - `'entry and exit on different edges, ≥90° apart round the middle, ≥15% size from corners'`: run sizes 15000, 6000 and 4000, seeds 1–48.
  - `'main course passes within 15% size of the middle; no point within 300 m×k of an edge beyond 1 km×k of its ends'`.
  - `'coverage over seeds 1–48 at 15000'`:
    - every edge is used as an entry and as an exit;
    - both adjacent-edge and opposite-edge rivers occur;
    - the Pittsburgh-like share is in [0.12, 0.40];
    - `cityNormalSign` takes both values.
  - `'Pittsburgh-like'`: three reaches with entry/exit edges pairwise distinct, `confluence` within 15% size of the middle, and the anchor on the point between the upstream rivers. The anchor's distance to the nearest course is between 780 and 980 m × k.
  - `'fallback'`: find a seed (scan seeds 1–200, sizes 4000/15000) where a Pittsburgh draw falls back, and assert `kind === 'glasgow'` with `attempts > 1`. If none is found, assert that the forced-narrow hook (`layoutCourses(seed, size, { forcePittsburgh: true, wedgeMinDeg: 170 })`) falls back.
  - `'deterministic'`: two calls give equal JSON.
- [ ] **Step 2: Run** `npx vitest run tests/gen/courses.test.ts`. Expected: FAIL, because the module is missing.
- [ ] **Step 3: Implement** `layoutCourses`.
  - **Algorithm:**
    1. Draw the kind.
    2. Draw the edges and positions so the angle rule holds; resample on failure, with bounded tries.
    3. Build the courses as Catmull-Rom or cubic splines through entry, a via point (or confluence) and exit. The via point is within 15% × size of the middle.
    4. Push the anchor 880 m × k along the local normal onto the city bank.
  - **Pittsburgh-like:** check that the grid footprint (the stage-1 `gridDims` box, about 1540 m × k with a 30 m margin) fits on the point between the two upstream courses. If it doesn't, retry up to 6 times, then fall back to Glasgow-like.
  - An optional third parameter `opts?: { forcePittsburgh?: boolean; wedgeMinDeg?: number }` is for tests only.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: seeded river course layout (any edges, Pittsburgh-like confluences)`.

### Task 2: River frame and valley terrain

**Files:**
- Create: `src/gen/riverframe.ts`, `tests/gen/riverframe.test.ts`
- Modify:
  - `src/gen/terrain.ts`
  - `src/model/types.ts`: `Terrain.courses: Courses`; remove `riverLineY`.
  - `tests/gen/terrain.test.ts`
  - every reader of `riverLineY`: run `grep -rn riverLineY src tests` and replace each with course-based logic.

**Interfaces:**
- Consumes: Task 1 `Courses`.
- Produces:
```ts
export interface RiverFrame {
  length: number;
  pointAt(s: number): Vec2;
  tangentAt(s: number): Vec2;              // unit, downstream
  normalAt(s: number): Vec2;               // unit, towards the city bank (uses cityNormalSign)
  project(p: Vec2): { s: number; d: number }; // chainage of nearest point; d signed, + on the city side
}
export function makeRiverFrame(pts: Vec2[], cityNormalSign: 1 | -1): RiverFrame;
export function floorLevelAt(t: Terrain, courseId: Course['id'], s: number): number; // carved valley floor height
```
  `generateTerrain(seed, size)` calls `layoutCourses` itself and stores the result on `Terrain.courses`.

- [ ] **Step 1: Write failing tests.**
  - `riverframe.test.ts`:
    - project/pointAt round-trip within 1 m on a curved polyline;
    - `normalAt` flips with `cityNormalSign`;
    - `project(p).d` has the sign of the side p is on.
  - `terrain.test.ts`, for full-size seeds 1–6 and size 4000 seeds 1–4:
    - `'floor falls monotonically along each course'`: `floorLevelAt` is non-increasing in s.
    - `'total main fall in [15, 25] m'`.
    - `'terrain within halfWidth of a course is within 1 m of floorLevelAt'`, sampled every 100 m along each course at offsets 0, ±0.5 and ±0.9 of halfWidth.
    - `'sides rise'`: at halfWidth plus 1500 m × k (inside the map), height is at least the floor plus 15 m on at least 80% of samples.
    - `'tributary floor meets main floor at the join'`, within 0.5 m.
    - `'no drumlin centre within valley halfWidth + 400 m of any course'`.
- [ ] **Step 2: Run** `npx vitest run tests/gen/riverframe.test.ts tests/gen/terrain.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - **Distance field:** a 25 m raster of each cell's nearest course and chainage. Build it by stamping each course's capsules, the same way `riverside.ts` buckets segments.
  - **Height:**
    - the floor height is the course level at that chainage;
    - beyond the floor, blend with smoothstep over `FLOOR_RAMP` (1650 m × k) into the existing base relief and rolling fbm;
    - drumlins come last, kept clear of valleys.
  - **Level along a course:**
    - main: `top - fall · s / length`, with `top` = 20 + fall;
    - tributaries: start at the main floor height at their join and rise gently upstream (0.5–1.5 m per km), so they meet the main floor exactly at the join.
  - Remove `riverLineY` and update its readers to the courses.
- [ ] **Step 4: Run** the two test files plus `npx tsc --noEmit`. Expected: PASS. Downstream stages may be broken until Task 4, so don't run the full suite yet.
- [ ] **Step 5: Commit** `feat: valleys carved along river courses; river frame`.

### Task 3: Land regions

**Files:**
- Modify: `src/gen/riverside.ts`, `tests/gen/riverside.test.ts`

**Interfaces:**
- Consumes: the `WaterBody` polygons of kind `'river'` (`'river'` and, in Pittsburgh-like cities, `'river-b'`); `Courses.anchor`.
- Produces:
```ts
export interface RiverSide {
  region(p: Vec2): number;  // 0 = the anchor's region, 1.. others in order of first seed cell index
  side(p: Vec2): 1 | -1;    // 1 iff region(p) === 0
  dist(p: Vec2): number;    // distance to the nearest 'river'-kind centreline
}
export function buildRiverSide(size: number, rivers: WaterBody[], anchor: Vec2): RiverSide;
```

- [ ] **Step 1: Write failing tests.**
  - Synthetic bodies:
    - **River entering through the top edge:** a polygon from (7500, 0) to (15000, 7500). The anchor side gets 1; a point across gets −1.
    - **Three-way Pittsburgh layout:** `region` returns 3 distinct ids, and `region(anchor) === 0`.
    - **Wet cells:** take the side of the nearest dry cell, with ties going to region 0.
  - Real cities: for seeds 1–12 at 15000 and 4000, `side(anchor) === 1` and `region` takes exactly 2 values (Glasgow-like) or 3 values (Pittsburgh-like) over a 250 m lattice of dry points.
  - Keep the existing exact-`dist` tests, now covering multiple bodies.
- [ ] **Step 2: Run** `npx vitest run tests/gen/riverside.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Fill the barrier from every river-kind polygon.
  - Flood-fill dry cells, starting from the anchor's cell for region 0, then from the remaining dry cells in index order for regions 1, 2 and so on.
  - Drop land regions smaller than 1 km² × k² by merging each into its largest neighbour.
  - `dist` keeps the per-bucket candidate lists, covering all river-kind bodies.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: land regions from any river layout`.

### Task 4: Rivers on the valley floor

**Files:**
- Modify:
  - `src/gen/water.ts`: main rivers, water graph, the `Water` interface.
  - `src/gen/meander.ts`: flatness input.
  - `src/model/types.ts`: `WaterBody.level?: number[]` (per centreline vertex).
  - `src/core/hash.ts`: hash `level`.
  - `tests/gen/water.test.ts`, `tests/gen/meander.test.ts`.
- Create: `src/gen/water/` folder for this task's moved helpers only if `water.ts` passes 800 lines.

**Interfaces:**
- Consumes: Task 1 `Courses` via `t.courses`; Task 2 `makeRiverFrame` and `floorLevelAt`; Task 3 `buildRiverSide(size, rivers, anchor)`.
- Produces: `Water` gains `region(p)` and `frame: RiverFrame` (the frame of the `'river'` body's actual centreline). `riverAxis` is removed.
  - `meanderLine(axis, widthAt, rng, opts)` takes a new option `flatness?: (s: number) => number`. It returns a value in [0, 1], where 1 is flat. That value scales the bend amplitude, from 0.35× at flatness 0 up to 1× at flatness 1.

- [ ] **Step 1: Write failing tests** (`water.test.ts`), for full-size seeds 1–6, size 6000 seeds 1–4 and size 4000 seeds 1–4:
  - `'each river body has level[]; level non-increasing downstream'`.
  - `'river stays on its valley floor'`: every centreline point is within the course's `halfWidth − 50 m × k` of its course, by frame projection.
  - `'meanders are stronger where the floor is flat'`: at full size, seeds 1–6, compare the sinuosity of 1 km windows over the flattest third of `'river'` with the steepest third. The flattest third has the higher median.
  - `'Pittsburgh-like: river-b joins river at the confluence; widths ~0.7 upstream'`: width ratio in [0.6, 0.8].
  - `'edge keep-out'`: per Global Constraints.
  - The existing sinuosity range [1.3, 1.6] at full size and the bend-irregularity CV test (≥0.25 length, ≥0.2 amplitude) still pass, measured on `'river'`.
- [ ] **Step 2: Run** `npx vitest run tests/gen/water.test.ts tests/gen/meander.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Each river's axis is its course. Flatness is 1 minus the floor gradient, normalised by the steepest gradient on the map.
  - `level[]` comes from `floorLevelAt`, at the centreline's projected chainage, minus 1 m.
  - Width uses the stage-1 profile over the fraction of river length, times `widthScale`.
  - Rebuild the river water graph from the new bodies.
  - Rewrite the `Water.side` doc comment to say "1 for the city's bank".
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: rivers follow their valley floors with flatness-scaled meanders`.

### Task 5: Tributaries, canal and docks in river terms

**Files:**
- Create:
  - `src/gen/water/tributaries.ts`: tributary build, moved out of `water.ts`.
  - `src/gen/water/canal.ts`: canal and docks, moved out of `water.ts`.
- Modify:
  - `src/gen/water.ts`
  - `src/gen/plotspec.ts`: `RIVER_PARK_BODY = 'tributary-city'`.
  - `src/gen/plotworld.ts`
  - `src/gen/names.ts`: `NAMED_RIVERS = ['river', 'river-b', 'tributary-city', 'tributary-far']`.
  - `tests/gen/water.test.ts`, `tests/gen/names.test.ts`, `tests/gen/plots.test.ts`.

**Interfaces:**
- Consumes: Tasks 1–4.
- Produces: body ids `'tributary-city'` and `'tributary-far'`; the canal body unchanged; `Water.canalPound` unchanged in meaning ("length from the canal's upper end").
  - **Pittsburgh naming:** `nameRivers` names `'river-b'` distinctly. The joined river reuses river A's name with seeded probability 0.5; otherwise A's upstream reach gets its own name. To support that, `'river'` gains an optional `nameUpstream?: string` and `splitS?: number` (the chainage of the confluence) on `WaterBody`. Labels use `nameUpstream` for chainage below `splitS`.
- **Rules (every "west" becomes downstream chainage, every "north" the city bank):**
  - The city-bank tributary mouth is 2–2.8 km × k downstream of the grid's downstream edge (projected chainage), with hard limits of 1.1–3.9 km × k.
  - The far-bank mouth is at least 1 km × k further downstream.
  - Both join at ≤70° (`CONFLUENCE_MAX_ANGLE`).
  - The canal leaves `'river'` 1.5–3 km × k downstream of the centre's chainage, on the city bank. Its pound follows a contour (`CANAL_CONTOUR_TOL` 3 m) across region 0 and ends inside the map.
  - Docks sit on `'river'` downstream of the centre: their window is between 5% and 32% of river length downstream of the centre's chainage, with the same counts as stage 1.

- [ ] **Step 1: Write failing tests.**
  - Full-size seeds 1–24:
    - `'Glasgow-like has tributary-city on side 1 and tributary-far on side −1; Pittsburgh-like has ≤1 tributary'`.
    - `'mouth chainage rules'` (above).
    - `'canal exists at full size'`, and it starts on region 0 at the chainage rule.
    - `'pound band ≤ CANAL_CONTOUR_TOL'`.
    - `'docks downstream of the centre'`.
  - Small sizes: seeds 1–12 at 3000 and 4000 don't throw. Docks ≥2 at 4000 (as now).
  - `names.test.ts`: Pittsburgh-like city (find one in seeds 1–24): `river-b` is named, and its name differs from the other names.
  - `plots.test.ts`: the riverside park is along `'tributary-city'`.
- [ ] **Step 2: Run** `npx vitest run tests/gen/water.test.ts tests/gen/names.test.ts tests/gen/plots.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement**, moving the code into the two new files and rewriting the compass constants in river terms. Rename `NW_*` to `CITY_TRIB_*` and `S_*` to `FAR_TRIB_*`.
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: tributaries, canal and docks placed along the river, not the compass`.

### Task 6: Centre placement along the river

**Files:**
- Modify: `src/gen/centre.ts` (remove `riverYAt`), `tests/gen/riveryat.test.ts` (now asserts `riverYAt` is gone from `src`), `tests/gen/water.test.ts` (grid-dry tests).

**Interfaces:**
- Consumes: `Water.frame`, `Water.side`, `t.courses.anchor`.
- Produces: `placeCentre(seed, t, water)`, unchanged signature.

- [ ] **Step 1: Write failing tests**, at full size seeds 1–12 and sizes 6000 and 4000 seeds 1–8:
  - `'centre on side 1, distance to nearest river 780–980 m × k'`.
  - `'grid dry'`, using the interior lattice from stage 1.
  - `'grid angle within 5° of local river bearing'` (mod 180°).
  - `'Pittsburgh-like: centre region 0 is the point between upstream rivers'`, judged by the region of the confluence-bisector point.
  - `riveryat.test.ts`: no `riverYAt` anywhere in `src`.
- [ ] **Step 2: Run** `npx vitest run tests/gen/riveryat.test.ts tests/gen/water.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.** Search chainage within ±1200 m × k of the anchor's chainage, in 100 m × k steps, at offsets 780–980 m × k along `frame.normalAt`. Use the same cost as stage 1 (wet × 10, slope, distance from the anchor, rng tiebreak).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat: centre placed along the river on the city bank`.

### Task 7: Rail and roads follow the river

**Files:**
- Modify:
  - `src/gen/rail/network.ts`: termini, trunk 1, connector.
  - `src/gen/rail/cost.ts`, `src/gen/rail/lowlevel.ts`: replace north-bank wording; portals `side === 1`.
  - `src/gen/mainroads.ts`: bank targets by region; edges.
  - `src/gen/motorways.ts`: bank by region; inner sides chosen relative to the grid (already).
  - `tests/gen/rail.test.ts`, `tests/gen/mainroads.test.ts`, `tests/gen/motorways.test.ts`.

**Interfaces:**
- Consumes: `Water.region`, `Water.frame`, `Courses`.
- Produces:
  - **Termini:**
    - Terminus 0 is in region 0, on the grid side away from the river.
    - Terminus 1 is on the grid's river-facing side in region 0, serving the far bank across the river as in stage 1. In Pittsburgh-like cities it serves the larger other region.
  - **Trunk 1** runs down the valley from terminus 1 to the map edge near `Courses.exit`, ending on the side of the exit point given by the stage-1 rule, measured along the exit edge.
  - **The connector** joins a region-0 trunk to a trunk in another region, crossing `'river'` (or `'river-b'`) square-on.

- [ ] **Step 1: Write failing tests.** Re-express every compass assertion in the rail, main-roads and motorways tests in region/frame terms, and list each re-expression in the report. Add:
  - `'rail for every entry edge'`: pick one full-size seed per entry edge (0–3) from seeds 1–48 by `t.courses.entry[0].edge`. Each must pass the stage-1 network checks: radii, stations 50–80, connected, connector square bridge, ≥1 low-level line.
  - `'mirror-image city'`: one seed with each `cityNormalSign` passes the same checks.
  - `'Pittsburgh-like city'`: rail is connected across all regions that hold a station.
  - Small sizes: 3000/4000 seeds 1–8 and 6000 seeds 1–8 are connected, with ≥1 low-level line at 6000.
  - Motorways: the existing seeds 1–6 checks still pass; spur sectors cover ≥6 of 8.
- [ ] **Step 2: Run** `npx vitest run tests/gen/rail.test.ts tests/gen/mainroads.test.ts tests/gen/motorways.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same command, then the full `npm test`. Expected: PASS, except calibration and plot-floor tests, which Task 8 owns. List any such failures in the report.
- [ ] **Step 5: Commit** `feat: rail and roads follow any river layout`.

### Task 8: Map, calibration, version 3, screenshots

**Files:**
- Modify:
  - `src/map/labels.ts`, `src/map/search.ts`: `nameUpstream`/`splitS` labels; `'river-b'`.
  - `src/gen/districts.ts`, `src/gen/units.ts`: global levers only.
  - `src/model/types.ts`: `GENERATOR_VERSION = 3`.
  - `tests/engines/stage1hash.ts`: include `level`, `region` sample.
  - `docs/screenshots/`.
- Test: `tests/map/labels.test.ts`, `tests/gen/units.test.ts`, `tests/gen/city.test.ts`, `tests/engines/quickjs.test.ts`

- [ ] **Step 1: Write failing tests.**
  - `city.test.ts`: `version === 3`.
  - `labels.test.ts`:
    - a Pittsburgh-like full-size seed at fit zoom places labels for `'river-b'` and for both the upstream and joined names of `'river'` (when they differ);
    - all water labels are inside the map and follow the water (the stage-1 corridor rule).
  - `quickjs.test.ts`: the size-9000 stage-1 case runs on a seed whose river enters on edge 0 or 1 and is Pittsburgh-like if any such seed exists in 1–48 at 9000. Record the chosen seed in the test.
  - The existing `units`/`plots`/`city` calibration tests stand: seeds 1–6, plots ≥150k, residents 650k–800k, seed 1 under 12 s CPU.
- [ ] **Step 2: Run** `npx vitest run tests/map tests/gen/city.test.ts tests/gen/units.test.ts tests/gen/plots.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Labels first, then calibration by retuning global levers only.
  - Measure time per Global Constraints and record it in the report.
  - Take full-size screenshots at deviceScaleFactor 2 of four seeds: opposite-edge, adjacent-edge bend, diagonal, and Pittsburgh-like.
    - Save them as `docs/screenshots/rivers-opposite.png`, `rivers-bend.png`, `rivers-diagonal.png` and `rivers-pittsburgh.png`.
    - Replace `stage1-*.png` only if seed 1 changed, which it will.
  - Look at all four and confirm in the report:
    - rivers sit in valleys;
    - meanders are stronger on flat stretches;
    - tributaries are named and labelled;
    - the city is on the river;
    - nothing runs along an edge.
- [ ] **Step 4: Run** `npm test && npx tsc --noEmit && npm run test:e2e`. Expected: PASS, and QuickJS equals V8. Restore any `docs/screenshots/seed*.png` that e2e rewrites.
- [ ] **Step 5: Commit** `feat: rivers-follow-the-land calibration, generator version 3, screenshots`.
