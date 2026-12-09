# Natural Water, Curved Rail and Motorways (Stage 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the ruled-line river, canal, rail and motorways with natural water (a meandering river and two named tributaries), a curving contour canal, a denser curved suburban rail network with low-level tunnels under the centre, and motorways that reach out in any direction.

**Architecture:**
- **River:** a meandering river replaces the function-of-x river, so every "which bank?" test moves to a raster river-side partition.
- **Router:** one curved-path router (heading-aware A* with a minimum turning radius) lays out rail, low-level tunnels, the canal's lock flight and motorways.
- **Rail model:** rail gains line identity, tunnel edges and underground stations. Stage 2 builds the public transport layer on these.

**Tech Stack:** TypeScript (strict), Vite, Vitest, quickjs-emscripten (cross-engine hash test), Playwright (preinstalled Chromium; never `playwright install`).

**Spec:** `docs/superpowers/specs/2026-12-09-water-and-transport-design.md` (stage 1 sections), building on `docs/superpowers/specs/2026-12-08-city-generator-design.md`.

## Global Constraints

- **Determinism:**
  - No `Math.random`, `Math.sin/cos/tan/atan2/exp/log/pow/hypot`, hyperbolics, `log1p`/`expm1`, `**` with a non-integer exponent, or `Date` in `src/core` and `src/gen`. Use `src/core/dmath.ts` and `src/core/rng.ts`. This is enforced by `tests/core/forbidden-math.test.ts`.
  - Each stage seeds itself with `deriveSeed(seed, '<label>')`.
  - Every sort and every priority queue uses a total order with an id or index tie-break.
- **Cross-engine:** the QuickJS hash must equal the V8 hash (`tests/engines/quickjs.test.ts`).
- **Generator version:** `GENERATOR_VERSION` goes from 1 to 2 (Task 11).
- **Full-size targets** (size 15000, seeds 1–3 measured; seed 4 must also meet them after Task 11):
  - generation ≤ 12 s (test limit), aiming for ≤ 9 s;
  - plots ≥ 150,000;
  - residents 650,000–800,000.
- **Project 1 invariants still hold:**
  - addressing: parity per side, ascending outward, unique full addresses, no 13s where skipped;
  - every road reachable from the centre;
  - planar road graph;
  - every surface road/rail/water crossing bridged;
  - motorways car-only with interchanges ≤ 3.5 km apart.
- **Rail curve radius:** at least 400 m on mainline; at least 200 m within 1.5 km (× k) of a terminus, in tunnels and on branch turnouts. Here k = min(1, size/15000).
- **Motorway curve radius:** at least 300 m (my call; spec leaves it to the builder).
- **Station targets:**
  - 50–80 stations at full size;
  - suburban spacing 1–1.5 km;
  - 6–9 lines reaching the map edge at full size;
  - 1–2 low-level tunnel lines with 2–4 underground stations each.
- **Rivers:**
  - Main river: sinuosity 1.3–1.6. It still flows west, with docks on the western stretch, and the centre grid sits dry on its north bank.
  - Two named tributaries: one north-west (Kelvin-like) joining west of the centre, 15–30 m wide; one southern (Cart-like) joining downstream (west).
- **Motorways:**
  - The inner motorway is on 1 or 2 adjacent sides of the grid, chosen by the seed.
  - There are 3–4 spurs at full size, at least 60° apart.
- **Small sizes** (3000, 4000, 6000) must generate without throwing. The e2e test runs at size 4000.
- **Tunable constants** for every range above live at the top of the module that uses them, named in UPPER_SNAKE_CASE.

## Review Focus

1. **Small cities (size 3000/4000).** Meanders, tributaries, tunnels and 3+ motorway spurs may not fit. Each generator must scale down, never throw, and keep every invariant. There are tests at 3000/4000 in Tasks 2, 3, 7, 8 and 10.
2. **River loops.** Any "which bank" or "how far from the river" logic is wrong where a meander bend turns past north–south. It must use `riverSide`/`riverDist` (Task 1), never `y < riverYAt(x)`. Task 1 adds a test with a synthetic looping river. Task 2 asserts that no caller of `riverYAt` remains outside centre placement.
3. **Two waters close together.** A crossing near a confluence or a dock mouth meets two water bodies at once. Each wet run must be bridged and the bridge must not end in water. Task 3 tests bridged crossings of tributaries, including within 300 m of a confluence.
4. **Tunnel portals and cuttings.** These must not land in water, in the grid, under a plot footprint, or on a road without a bridge. Plots and roads may sit over the tunnel itself. Task 8 tests portals, the cutting and the absence of tunnel bridges.
5. **Underground stations without a station plot.** They must still be findable and clickable. A station-name search returns them, and each has a street-level entrance transfer. These are tested in Tasks 8 and 9.

---

## File structure

| File | Responsibility |
|---|---|
| `src/gen/riverside.ts` (new) | `riverSide`, `riverDist`: raster partition of the map into north/south of the main river; distance to the river centreline |
| `src/gen/water.ts` (modify) | meandering main river, tributaries, curving canal; Water gains `side`/`dist` helpers |
| `src/gen/meander.ts` (new) | meander and course-shaping utilities used by water.ts |
| `src/gen/router.ts` (new) | curved-path router plus `minRadius` measure, shared by rail, canal lock flight and motorways |
| `src/gen/rail.ts` (rewrite) | trunks, branches, termini approaches, low-level tunnel lines, stations, line identity |
| `src/gen/motorways.ts` (rework) | inner motorway on 1–2 grid sides, 3–4 spurs via the router |
| `src/gen/names.ts` (modify) | `nameRivers` |
| `src/gen/plotopen.ts` (modify) | riverside park strip along the north-west tributary |
| `src/gen/plotsites.ts`, `src/gen/transfers.ts` (modify) | underground stations: entrance transfer, no surface station plot |
| `src/model/types.ts` (modify) | `WaterBody.name`, `RailEdge.tunnel`, `RailNode.station.underground`, `RailNode.portal`, `RailLine`, `City.rail.lines` |
| `src/map/tiles.ts`, `src/map/labels.ts`, `src/map/search.ts`, `src/map/ui.ts` (modify) | tunnels dashed, portals, underground entrances, river labels, station search and panel |
| `src/gen/units.ts` (modify) | resident calibration holds for seed 4 |

---

### Task 1: River-side partition (no visible change)

**Files:**
- Create: `src/gen/riverside.ts`, `tests/gen/riverside.test.ts`
- Modify:
  - `src/gen/water.ts` (the `Water` interface)
  - `src/gen/mainroads.ts:132-134`
  - `src/gen/rail.ts:195`
  - `src/gen/motorways.ts:336,356,407`

**Interfaces:**
- Produces:
  - `buildRiverSide(size: number, river: WaterBody): { side(p: Vec2): 1 | -1; dist(p: Vec2): number }`.
    - `side` returns 1 for north, -1 for south.
    - It flood-fills a 25 m raster from the top edge, with the river polygon as the barrier.
    - A cell inside the river takes the side of the nearest dry cell, with ties going north.
    - `dist` is the distance in metres from `p` to the river centreline.
  - `Water` gains `side(p: Vec2): 1 | -1` and `riverDist(p: Vec2): number`. `generateWater` fills them from `buildRiverSide`.
  - `riverYAt` stays in `centre.ts`, but only centre placement and grid angle may use it. Every bank test in mainroads, rail and motorways switches to `water.side`. Every near-river test and valley pull switches to `water.riverDist`.

- [ ] **Step 1: Write failing tests** in `tests/gen/riverside.test.ts`:
  - `'splits a looping river correctly'`:
    - Build a synthetic `WaterBody` whose centreline makes an Ω loop, i.e. its x goes backwards for 600 m. Use width 100 on a 4000 m map.
    - Assert that `side` is 1 at (200, 200) and -1 at (200, 3800).
    - Assert that a point inside the loop's neck pocket gets the side of the bank it actually touches. Compute that by hand from the shape.
    - Assert that a point where `y < riverYAt(x)` but which lies south of the loop returns -1.
  - `'dist is zero on the centreline and ~d at a perpendicular offset d'`: check offsets of 0, 50 and 300 m to within ±3 m.
  - `'real city: side agrees with which bank roads cross'`:
    - Seed 1, size 6000.
    - For every road edge with `bridge === false`, all of its points have the same `water.side`.
- [ ] **Step 2: Run** `npx vitest run tests/gen/riverside.test.ts`. Expect FAIL, because the module is missing.
- [ ] **Step 3: Implement** `buildRiverSide`. Wire it into `generateWater`, then replace the call sites listed above.
- [ ] **Step 4: Run** `npm test`. Expect all PASS. City output is unchanged, so the hash test is unaffected.
- [ ] **Step 5: Commit** `refactor: river-side partition replaces function-of-x bank tests`.

---

### Task 2: Meandering main river

**Files:**
- Create: `src/gen/meander.ts`, `tests/gen/meander.test.ts`
- Modify:
  - `src/gen/water.ts:129-146` (river centreline)
  - `src/gen/terrain.ts:23-50`, so the valley floor is flat enough for the meander belt
- Test: `tests/gen/water.test.ts`

**Interfaces:**
- Consumes: `Terrain.riverLineY`, the valley axis.
- Produces:
  - `meanderLine(axis: Vec2[], width: (s: number) => number, rng: Rng, opts: { sinuosity: number; tightNear?: Vec2; tightR?: number }): Vec2[]`. Points are spaced about 25 m apart.
    - Builder's call; a suggested approach is a sine-generated curve whose wavelength is about 11 × the local width.
    - The deflection angle is solved per reach, so that arc length ÷ axis length hits the target sinuosity.
    - Bends tighten within `tightR` of `tightNear`, which is the city centre.
    - Self-approach is rejected: the curve is re-drawn with a smaller amplitude where two non-adjacent parts come within 2 × width.
  - `sinuosity(pts: Vec2[]): number` is arc length divided by end-to-end distance.
  - Constants in water.ts:
    - `RIVER_SINUOSITY = [1.3, 1.6]`;
    - `MEANDER_WAVELENGTH_PER_WIDTH = 11`;
    - `CENTRE_TIGHT_R = 2500` (× k).

- [ ] **Step 1: Write failing tests.**
  - In `meander.test.ts`, on a straight 15 km axis with 150 m width:
    - `'hits target sinuosity'`: within ±0.05 of 1.45.
    - `'is smooth'`: resampled at 50 m, the heading change per step is ≤ 25°.
    - `'never comes within 2× width of itself'`: non-adjacent parts, meaning more than 600 m apart along the line.
    - `'deterministic'`.
  - In `water.test.ts`, add `'main river meanders'` for seeds 1–3 at full size:
    - `sinuosity(river.centreline)` is in [1.3, 1.6].
    - At least 2 points have the centreline heading more than 60° from due west.
    - `gridPolygon` contains no water (sampled every 25 m).
    - Docks still touch the river at x < 0.35 × size.
    - Width still grows downstream.
  - Also in `water.test.ts`, at sizes 3000 and 4000 for seeds 1–8: sinuosity ≥ 1.15 and no throw.
- [ ] **Step 2: Run** `npx vitest run tests/gen/meander.test.ts tests/gen/water.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement** `meanderLine` and use it for the river.
  - **Valley:** widen the valley's flat floor in `terrain.ts` so the meander belt (axis ± amplitude) stays in low ground. Its height is less than 8 m above the riverbed at every river point.
  - **Centre:** if a bend would enter the grid, centre placement (`placeCentre`) already runs after water and must move the centre to keep the grid dry. Keep the current behaviour of the grid sitting on the north bank.
- [ ] **Step 4: Run** `npm test`. Fix only tests that encode the old straight river; list them in the report. Then check:
  - full-size generation ≤ 12 s;
  - plots ≥ 150k;
  - residents in band (seeds 1–3).
- [ ] **Step 5: Commit** `feat: meandering main river`.

---

### Task 3: Named tributaries' courses

**Files:**
- Modify: `src/gen/water.ts:148-175`
- Test: `tests/gen/water.test.ts`, `tests/gen/mainroads.test.ts`

**Interfaces:**
- Produces:
  - The tributaries are two water bodies with ids `'tributary-nw'` and `'tributary-s'`. There is optionally a third, `'burn-<i>'`, which is the builder's call and at most one.
  - Courses:
    - The north-west tributary rises 4–6 km (× k) out, between bearings W and N of the centre. It joins the main river between 1 and 4 km (× k) west of the grid's west edge.
    - The southern tributary rises in the south. It joins the main river west of the north-west confluence, by at least 1 km (× k).
  - Both meander via `meanderLine` with sinuosity in [1.25, 1.6] and width 15 m at the source, rising to 30 m at the mouth.
  - Constant `CONFLUENCE_MAX_ANGLE = 70`: degrees between the tributary's last 300 m heading and the main river's flow heading at the junction.
  - The water graph treats tributaries as unnavigable: there are no water edges for them, as now.

- [ ] **Step 1: Write failing tests.**
  - In `water.test.ts`, add `'tributaries'` for seeds 1–3 at full size, plus sizes 4000 and 6000 for seeds 1, 2 and 7:
    - Both ids exist.
    - The NW source has `side === 1` and lies NW of the centre (bearing 180°–270° in screen terms: west to north).
    - The NW mouth lies between 1 and 4 km (× k) west of the grid.
    - The S source has `side === -1`. The S mouth x is less than the NW mouth x by at least 1000 × k.
    - The angle at each confluence is ≤ `CONFLUENCE_MAX_ANGLE`.
    - Sinuosity is in [1.25, 1.6], or ≥ 1.1 at sizes below 6000.
    - Widths are within [15, 30].
    - Neither tributary crosses the grid polygon, a dock or the canal, except at a recorded aqueduct, which is not allowed: assert there is none.
  - In `mainroads.test.ts`, add `'roads crossing tributaries are bridged, even near confluences'`, seed 1, full size:
    - Every road edge piece over tributary water has `bridge === true`, and both bridge ends are dry.
    - Include at least one crossing within 300 m of a confluence if one exists. Log the count.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.**
  - The course is grown downhill toward the chosen confluence, then shaped with `meanderLine`.
  - The final 300 m is bent so the confluence angle holds.
  - Keep `buffer`, `rasterise` and `isWater` as they are.
- [ ] **Step 4: Run** `npm test`. Expect PASS, with the same full-size checks as Task 2.
- [ ] **Step 5: Commit** `feat: north-west and southern tributaries`.

---

### Task 4: River names, riverside park and water labels

**Files:**
- Modify:
  - `src/model/types.ts` (`WaterBody.name?: string`)
  - `src/gen/names.ts`
  - `src/gen/city.ts` (names stage)
  - `src/gen/plotopen.ts`
  - `src/map/labels.ts`
  - `src/map/search.ts`
- Test: `tests/gen/names.test.ts`, `tests/gen/plots.test.ts`, `tests/map/search.test.ts`

**Interfaces:**
- Produces:
  - `nameRivers(seed: number, bodies: WaterBody[]): void`. It sets `name` on the river and on the tributaries (`tributary-*`). It is called in the names stage before `nameStreets`, so river names are available as landmarks.
    - **Forms:** "River <Stem>", "<Stem> Water" and "White <Stem>".
    - **Stems:** stems are Scottish-style, chosen from a list in names.ts (builder's list). The list must not contain Clyde, Kelvin, Cart, Leven, Forth, Tay or Tweed.
    - The three names are distinct.
  - `Landmark.kind` gains `'river'`. Streets near a tributary may take its stem, e.g. "<Stem>side Road", through the existing landmark naming.
  - plotopen gains a riverside park along `tributary-nw`:
    - It is one or more `OpenSpace`s of kind `'park'`, named `"<Stem> Park"`, covering at least 60% of the tributary's length inside the built-up area.
    - The strip extends 60–150 m from each bank. Its outline is noise-perturbed, as with other parks.
    - Roads still cross the strip.
  - `drawLabels` draws water names along the river and tributaries:
    - the main river at z ≥ 2;
    - tributaries at z ≥ 4;
    - italic, in the water text colour, upright, sharing the existing collision boxes.
  - `SearchIndex` matches river names, returning the river's midpoint.

- [ ] **Step 1: Write failing tests.**
  - `names.test.ts`, `'rivers are named'` (seeds 1–5):
    - All three have names, the names are distinct, they match `/^(River \w+|\w+ Water|White \w+)$/`, and none uses a forbidden stem.
    - Determinism.
  - `plots.test.ts`, `'riverside park follows the north-west tributary'` (seed 1, size 6000):
    - Park polygons cover at least 60% of the 50 m samples of the tributary's centreline that lie inside any district other than an edge-of-map estate. Covered means within 20 m of a park polygon.
    - No plot footprint lies within 40 m of the tributary centreline.
  - `search.test.ts`: searching the NW tributary's name returns 1 result whose `at` is on its centreline within 50 m.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expect PASS. Plots stay ≥ 150k and residents stay in band at full size.
- [ ] **Step 5: Commit** `feat: river names, riverside park and water labels`.

---

### Task 5: Curved-path router

**Files:**
- Create: `src/gen/router.ts`, `tests/gen/router.test.ts`

**Interfaces:**
- Produces:

```ts
export interface RouteOpts {
  minRadius: number;              // metres
  step?: number;                  // lattice step (m), default 100
  headings?: number;              // heading states, default 32
  startHeading?: number;          // radians; undefined = free
  endHeading?: number;            // radians; undefined = free
  cost(a: Vec2, b: Vec2): number; // >= distance; Infinity = forbidden
  maxExpand?: number;             // safety cap; default 400_000
}
export function routeCurved(start: Vec2, goal: Vec2, opts: RouteOpts): Vec2[] | null;
/** Smallest circumradius over consecutive triples after resampling at `sample` m (default 50). */
export function minRadius(pts: Vec2[], sample?: number): number;
/** Resample at spacing d, keeping both ends. */
export function resample(pts: Vec2[], d: number): Vec2[];
```

- **Search:** `routeCurved` runs A* over states (lattice cell, heading).
  - A move turns by at most `step / minRadius` radians.
  - It has a straight-line heuristic and a total-order queue, tie-broken by insertion index.
  - The result is smoothed with circular-arc fillets and resampled at 25 m.
  - The output's `minRadius` is at least `0.95 × opts.minRadius`.
  - It returns `null` when the goal is unreachable or `maxExpand` is hit.
- Uses only dmath.

- [ ] **Step 1: Write failing tests** in `router.test.ts`:
  - `'straight when free'`: start (0,0), goal (5000,0), free cost. The result's length is ≤ 5010 and `minRadius` ≥ 400 × 0.95.
  - `'respects minRadius on a forced U-turn'`:
    - startHeading 0, endHeading π, goal (0, 1200), with minRadius 400.
    - Assert `minRadius(result) ≥ 380` and that the ends are within 1 m of start and goal.
  - `'avoids forbidden cells'`: a wall at x = 2000 with a gap at y = 1500 to 1700; the path passes through the gap.
  - `'prefers cheaper ground'`: a band with cost ×3; the path length inside the band is less than 30% of the band-crossing straight path.
  - `'returns null when walled off'`.
  - `'deterministic'`: two runs are deep-equal.
  - `'fast enough'`: a 15 km route on a 100 m lattice with 32 headings completes in under 250 ms.
  - `minRadius`: a 500 m circle arc gives 500 ± 5; a right angle gives less than 60.
- [ ] **Step 2: Run** `npx vitest run tests/gen/router.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expect PASS. `npm test` stays green.
- [ ] **Step 5: Commit** `feat: curved-path router with minimum radius`.

---

### Task 6: Curving canal and lock flight

**Files:**
- Modify: `src/gen/water.ts:201-300`
- Test: `tests/gen/water.test.ts`

**Interfaces:**
- Consumes: `routeCurved`, `minRadius` (Task 5).
- Produces: the canal body and graph, as now: ends, locks, landings and a junction at the river.
  - **Main pound:** the main pound follows a contour line at its chosen level. It is traced with heading smoothing and is no longer constrained to march west.
  - **Lock flight:** the flight to the river is a `routeCurved` path with `minRadius` 150 × k, with cost favouring descent.
  - **Locks:** locks are placed where the level drops by `LOCK_DROP`, as now.
  - **Constants:** `CANAL_MIN_RADIUS = 150`, `CANAL_CONTOUR_TOL = 3` (m).

- [ ] **Step 1: Write failing tests** in `water.test.ts`, `'canal curves along the hillside'` (seeds 1–3, full size, and sizes 4000/6000 for seeds 1 and 7):
  - Measures:
    - The canal's total absolute heading change, measured at 50 m resampling, is ≥ 180°.
    - The heading reverses (west→east component sign change) at least once, or sinuosity is ≥ 1.15.
    - `minRadius(canal) ≥ 0.95 × 150 × k`.
  - Along the main pound, the terrain height varies by at most `CANAL_CONTOUR_TOL` between consecutive locks.
  - The canal still loops round the north side: every point has `side === 1`, and the centroid's y is less than the centre's y.
  - The existing lock, landing and junction tests stay green.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expect PASS.
- [ ] **Step 5: Commit** `feat: contour-following canal with curved lock flight`.

---

### Task 7: Curved suburban rail network with line identity

**Files:**
- Rewrite: `src/gen/rail.ts`
- Modify:
  - `src/model/types.ts`
  - `src/gen/city.ts` (rail output carried into `City`)
  - `src/gen/districts.ts:133,159` (ignore tunnel edges, ready for Task 8)
- Test: `tests/gen/rail.test.ts` (replace the cases that encode ring links)

**Interfaces:**
- Produces, in types.ts:

```ts
export interface RailNode { id: number; x: number; y: number;
  station?: { name: string; terminus: boolean; underground: boolean };
  portal?: boolean; junction?: boolean }
export interface RailEdge { id: number; a: number; b: number; pts: Vec2[]; bridge: boolean; tunnel: boolean; lineIds: string[] }
export interface RailLine { id: string; kind: 'mainline' | 'lowlevel'; nodeIds: number[] /* in order, from the centre end */ }
// City.rail becomes { nodes: RailNode[]; edges: RailEdge[]; lines: RailLine[] }
```

- `buildRail(seed, t, water, centre, gridPolygon, roads)` keeps its signature. It also returns `lines`.
- **Termini:** two main termini, north (`side 1`, on the grid's north edge) and south (on the grid's river-facing edge, dry). They are as today but without ring links.
- **Trunks:**
  - There are `TRUNKS = [4, 6]` trunks (× k, at least 2) from the termini to the map edge. Their outward bearings are spread, and each is at least 30° from the others.
  - Each trunk is laid with `routeCurved`:
    - `minRadius` is 400 m, or 200 m within 1.5 km × k of a terminus.
    - The cost includes slope, a river-crossing penalty that prefers near-square crossings, the grid interior as forbidden, and existing land use.
    - Trunk 1 stays valley-attracted, hugging the river as today.
- **Branches:** there are `BRANCHES = [2, 4]` branches, each leaving a trunk at least 2 km × k from its terminus at a junction node, with a 200 m turnout radius. Together they bring the network to 6–9 line-ends at the map edge at full size.
- **Stations:**
  - Stations are spaced 1–1.5 km (× k, with a floor of 600 m) along every line outside the grid, never on a bridge or within 200 m of a junction.
  - Shared track carries one set of stations.
- **Lines:** a `RailLine` runs terminus → edge, with id `'L<n>'`. A branch line shares its trunk's nodes up to the junction.
- **Model fields:** `tunnel` is false everywhere in this task, and `underground` is false.
- `corridor()` is as before, built from non-tunnel edges.

- [ ] **Step 1: Write failing tests** in `rail.test.ts`. Replace the ring-link and line-count cases.
  - Full size, seeds 1–3:
    - `'every line curves no tighter than its radius'`:
      - Measure `minRadius` per `RailLine` polyline.
      - It is ≥ 380 m outside 1.5 km of a terminus, and ≥ 190 m everywhere.
    - `'6-9 line ends at the map edge, 50-80 stations, spacing 1-1.5 km'`:
      - Station spacing is measured along a line between non-terminus, non-interchange stations outside the grid ring.
      - 90% of gaps fall in [900, 1600].
    - `'termini: 2, at the grid edge; no edge follows the grid ring'`: no rail edge has 2 consecutive points both within 30 m of the grid polygon's boundary over more than 150 m.
    - `'connected; every surface crossing of a road or water is bridged; bridges end dry'`.
    - `'a line hugs the river within 800 m for 4 km or more'` (kept).
    - `'deterministic'`.
  - Sizes 3000 and 4000, seeds 1–8: no throw; ≥ 2 lines reach the edge; termini are dry and have entrances (the existing small-city tests, kept).
- [ ] **Step 2: Run** `npx vitest run tests/gen/rail.test.ts`. Expect FAIL.
- [ ] **Step 3: Implement.** Keep `stationChainages`/`wetRuns` where they still fit; replace `ringArc` links.
- [ ] **Step 4: Run** `npm test`. Fix downstream tests that assumed 21–26 stations or ring links, and list them. Full-size checks as in Task 2.
- [ ] **Step 5: Commit** `feat: curved suburban rail with branches and line identity`.

---

### Task 8: Low-level tunnel lines and underground stations

**Files:**
- Modify:
  - `src/gen/rail.ts`
  - `src/gen/plotsites.ts:148` (no surface station plot for underground stations)
  - `src/gen/transfers.ts` (entrance for underground stations)
  - `src/gen/streets.ts` and `src/gen/plotworld.ts` (tunnel edges are not barriers)
- Test: `tests/gen/rail.test.ts`, `tests/gen/transfers.test.ts`, `tests/gen/plots.test.ts`

**Interfaces:**
- Consumes: Task 7's model and `routeCurved`.
- Produces:
  - **Lines:** `LOWLEVEL = [1, 2]` lines (× k, at least 1 at size ≥ 6000; 0 is allowed below 6000), each of kind `'lowlevel'` with id `'LL<n>'`.
  - **Route:**
    - Each line runs from a portal on one side of the centre to a portal on the other, both on the north bank.
    - The line runs under the grid at `minRadius` 200 m.
    - Beyond each portal it joins a trunk at a junction, so trains run through.
  - **Portals:**
    - A portal is a node with `portal: true`.
    - It lies 400–1500 m (× k) outside the grid polygon, on dry ground. It is not under any plot footprint, and not within 30 m of a road centreline unless the cutting is bridged.
  - **Tunnel edges:** edges between the portals have `tunnel: true` and `bridge: false`.
  - **Underground stations:**
    - There are 2–4 per low-level line, inside or within 400 m of the grid, with `underground: true`.
    - At least one station per line lies within 200 m of a terminus.
  - **Corridor:** `corridor()`, the barrier rasters and the district splitting all ignore tunnel edges.
    - Roads, plots and parks may lie over tunnels.
    - The 150 m of surface track on each side of a portal is ordinary surface track.
  - **Entrances:**
    - An underground station gets a `Transfer` of kind `'station_entrance'` to the nearest road node within 150 m.
    - It gets no `station` plot.
    - Surface stations are unchanged.

- [ ] **Step 1: Write failing tests.**
  - `rail.test.ts`, `'low-level lines'` (full size, seeds 1–3, and size 6000 seeds 1, 5, 8):
    - **Count and structure:** 1–2 lines; each one's edges are tunnel between its two portals and surface outside them.
    - **Portals:** portals are dry, have `side === 1` and lie 400–1500 m × k from the grid.
    - **Stations:** 2–4 underground stations per line, one within 200 m of a terminus.
    - **Curvature:** `minRadius` is ≥ 190 m.
    - **No bridges:** no tunnel edge has `bridge === true`.
  - `plots.test.ts`, `'plots may sit over tunnels, never on a portal cutting'`:
    - At least one plot footprint intersects a tunnel edge's 10 m buffer.
    - No plot footprint lies within 20 m of the surface track within 150 m of a portal.
  - `transfers.test.ts`, `'every station has an entrance'`:
    - Every station node, underground or not, has exactly one `station_entrance` transfer.
    - That transfer's road node is reachable from the centre.
    - Run this at full size for seeds 1–3, and at size 6000 for seeds 5 and 8. Those are the project 1 leftovers and now must pass.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expect PASS, with the same full-size checks as before.
- [ ] **Step 5: Commit** `feat: low-level tunnel lines with underground stations`.

---

### Task 9: Map: tunnels, portals, underground stations and station search

**Files:**
- Modify: `src/map/tiles.ts:262-285`, `src/map/style.ts`, `src/map/labels.ts`, `src/map/search.ts`, `src/map/picking.ts`, `src/map/ui.ts`
- Test: `tests/map/tiles.test.ts`, `tests/map/search.test.ts`, `tests/map/picking.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: Task 7/8's model.
- Produces:
  - **Tunnels:** tunnel edges are drawn as a thin dashed line in `COLORS.railTunnel` (lighter grey) under roads and plots, at z ≥ 2.
  - **Portals:** each portal gets a short perpendicular tick.
  - **Stations:**
    - Surface stations show a filled marker at z ≥ 3.
    - Underground stations show a ring marker plus an entrance glyph at their transfer's road node, at z ≥ 5.
    - Station names show at z ≥ 5.
  - **Search:** `SearchIndex.search('<station name>')` returns `{ label: '<name> Station', at, stationId }`. Add an optional `stationId?: number` to results.
  - **Picking:** `makeStationPicker(city): (p: Vec2, mpp: number) => RailNode | null`. It hits within 8 px of the marker, and takes priority over a plot pick in `main.ts`.
  - **Info panel:** clicking a station shows:
    - its name;
    - surface or underground;
    - the line ids serving it, e.g. "Lines L2, L5, LL1";
    - for an underground station, the entrance's nearest street name.

- [ ] **Step 1: Write failing tests.**
  - `search.test.ts`: an underground station's name returns a result with `stationId`, and `at` lies within 1 m of the node.
  - `picking.test.ts`:
    - The station picker hits at the node and misses 20 px away at mpp 1.
    - A point on a tunnel edge, away from stations, returns no station.
  - `tiles.test.ts`: rendering a tile over a tunnel draws pixels of `railTunnel` colour. Sample a 3×3 neighbourhood at the edge midpoint at z5.
  - e2e:
    - Search the first underground station's name and press Enter.
    - Assert that the panel shows "Underground".
    - Keep the existing assertions.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npm run test:e2e`. Expect PASS.
- [ ] **Step 5: Commit** `feat: map shows tunnels, portals and stations; station search`.

---

### Task 10: Motorways in any direction

**Files:**
- Rework: `src/gen/motorways.ts:290-495`, which covers route choice and legs. `chooseInterchanges`, connectors and the `RoadGraph` add-modes stay.
- Test: `tests/gen/motorways.test.ts` (replace `checkRoutes` west/north assertions)

**Interfaces:**
- Consumes: `routeCurved`, `minRadius`, and `water.side`.
- Produces: `buildMotorways(...)` keeps its signature and return shape.
  - **Inner motorway:**
    - The seed chooses one grid side, or two adjacent sides forming an L, with probabilities 0.4 and 0.6.
    - It is offset about 600 m × k from the grid.
    - It crosses the river at most once, square-on.
    - Both ends continue to the map boundary.
  - **Spurs:** there are `SPURS = [3, 4]` spurs at full size (at least 1 below 6000), branching from the inner motorway.
    - Bearings are chosen by the seed, each at least 60° from the others and from the inner motorway's own end bearings.
    - Each spur runs beside the main radial nearest its bearing, as now.
  - **Router:** all alignment goes through `routeCurved`, with `minRadius` 300 m.
  - **`forceConnector`:** its boolean result is checked. If no connector can be placed, the spur is dropped and logged in the returned debug info. It never silently leaves a motorway unreachable.

- [ ] **Step 1: Write failing tests.** Replace the old route checks.
  - Full size, seeds 1–6:
    - `'inner motorway on 1-2 adjacent grid sides; ends at the boundary; ≤1 river crossing'`.
    - `'3-4 spurs, pairwise ≥ 60° apart, reaching the boundary'`.
    - `'directions vary across seeds'`: across seeds 1–6, the spur bearings, bucketed into 8 compass sectors, cover at least 6 sectors.
    - `'minRadius ≥ 285 m on every motorway route'`.
  - The access, grade separation and connectivity checks (`checkAccess`) are kept. They now also run at size 6000 for seeds 1–8, and must report no unbridged motorway crossing; seed 8 was a project 1 leftover.
  - Small cities (3000/4000, seeds 1, 2, 5, 7):
    - every motorway edge is reachable from the centre;
    - at least 1 spur.
  - Determinism.
- [ ] **Step 2: Run.** Expect FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expect PASS, with the same full-size checks as before.
- [ ] **Step 5: Commit** `feat: motorways in any direction via the curved router`.

---

### Task 11: Calibration, version bump and acceptance

**Files:**
- Modify:
  - `src/gen/units.ts`
  - `src/model/types.ts` (`GENERATOR_VERSION = 2`)
  - `tests/gen/units.test.ts`
  - `docs/screenshots/`
- Test: `tests/gen/units.test.ts`, `tests/gen/city.test.ts`

**Interfaces:**
- Produces:
  - The residents calibration lands in [650,000, 800,000] for full-size seeds 1–6. Today seed 4 gives about 866k. Use the existing levers (best-state calibration) and widen their range if needed. Keep `TARGET_RESIDENTS = 725000`.
  - `GENERATOR_VERSION = 2`.

- [ ] **Step 1: Write failing tests.**
  - `units.test.ts`, `'residents in band for seeds 1-6'`: at full size, each seed gives residents within [650000, 800000]. Mark it slow and give it a timeout, but keep it in the default run.
  - `city.test.ts`:
    - `version === 2`.
    - Full-size seed 1 generates in under 12 s; log the time.
    - Plots ≥ 150,000.
- [ ] **Step 2: Run.** Expect FAIL, on seed 4 and the version.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test && npx tsc --noEmit && npm run test:e2e`. Expect all PASS, with QuickJS and V8 hashes equal.
- [ ] **Step 5: Visual check.**
  - Take full-size `?seed=1` screenshots at whole-city zoom and at a street zoom near the centre.
  - Save them as `docs/screenshots/stage1-city.png` and `docs/screenshots/stage1-centre.png`, at deviceScaleFactor 2.
  - Look at both and confirm in the report that the following are visible:
    - the river meanders;
    - two named tributaries;
    - the canal curves;
    - the rail spreads with no corners;
    - dashed tunnels under the centre;
    - motorways reach out in at least 3 directions.
- [ ] **Step 6: Commit** `feat: stage 1 calibration, generator version 2, screenshots`.
