# Station Entrances Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every subway station and underground low-level stop gets a real entrance: a tenement or shop ground floor, or a small building of its own.

**Architecture:** A new `entrances` pipeline stage, between `transfers` and `units`, runs the existing subway planner and picks or builds one entrance plot per station. Later stages (units, businesses, people, homes) read the plot's `entrance` record. The map and street view draw the station at the entrance's door.

**Tech Stack:** TypeScript strict, Vitest, Vite, Playwright e2e, three.js.

**Spec:** `docs/superpowers/specs/2026-12-23-station-entrances-design.md`. Its Amendment section overrides the earlier sections it names.

## Global Constraints

- `src/gen`, `src/transit`, `src/people`, `src/homes`, `src/street`, `src/game`: trig only via dmath; no `Math.random`, `Date` or `process.env`; seeded rng or hashes only; every sort a total order.
- The import bans in `tests/map/imports.test.ts` stay as they are. In particular `src/map` and `main.ts` must not value-import `gen/transit`.
- Reach, not scaled by city size: within 60 m a host, else free frontage, else a gap site or car park; then within 120 m the nearest of those three; then open ground within 120 m; then a villa or detached plot, 60 m then 120 m; then free frontage and open ground up to 250 m; last, any dry ground.
- Own building: frontage 10-14 m, depth 8-12 m, one storey, type `underground_entrance`, no street number.
- Staff: `size` 3-8. Trade "subway station" (subway) or "railway station" (low-level). Kind `station`.
- Names: "<Name> subway station" (subway); the existing `stationName` form, e.g. "Glenfield Station" (low-level).
- Generation at 15000 stays within 5% of the time before the branch.
- Surface stations, tram stops, bus stops and subway routes do not change.
- An underground station's road node is the walkable node by its door (no water, no surface track between), even where an interchange is lost; trams and buses are still planned from the old nodes.
- Journeys: an end at a station's door, or in its own building, is that station; the door to road walk is timed at boarding and alighting; a change below ground is not charged.
- No real Glasgow names. No model identifiers in code or commits.

## Review Focus

1. A resident of a host tenement: their address reads "1/2, 112 Douglas Road", without the station's name in front. (Task 1)
2. A tenement that lost flat 0/1: every other flat keeps its label and its exact floor plan. (Task 2)
3. Clicking or searching a subway station before the transit data arrives, or in a city with no subway: no crash. (Task 3)
4. Two stations close together: they never share one entrance plot. (Task 1)
5. A pre-existing saved case: it prompts for a new case and never loads against different people. (Task 2)

## File Structure

- Create `src/gen/entrances.ts`: chooses and creates entrance plots. One job; reads the pipeline, changes `plots`, stop entrances and transfers.
- Create `tests/gen/entrances.test.ts`.
- Modify, by task, the files listed below.

---

### Task 1: The entrances stage

**Files:**
- Create: `src/gen/entrances.ts`, `tests/gen/entrances.test.ts`
- Modify: `src/model/types.ts`, `src/gen/city.ts`, `src/gen/transit.ts`, `src/gen/plotspec.ts`, `src/gen/addressing.ts`, `src/core/hash.ts`, and any exhaustive `Record<BuildingType, ...>` that tsc reports

**Interfaces:**
- Consumes: `railRoutes(rail, transfers)`, `planUnderground(seed, p, railStops): UndergroundPlan`, `buildWalkGraph`, `walkFrom`, `INTERCHANGE_M`.
- Produces:
  - `BuildingType` gains `'underground_entrance'`.
  - `Plot.entrance?: { stop: string /* 'u3', or 'r82' for a low-level rail node */; line: 'subway' | 'rail'; door: Vec2 }`.
  - `buildEntrances(seed: number, p: Pipeline): UndergroundPlan` in `src/gen/entrances.ts`.
  - `Pipeline.underground: UndergroundPlan`; `buildTransit` uses it instead of calling `planUnderground`.
  - `STAGES` gains `'entrances'` between `'transfers'` and `'units'`. `GENERATOR_VERSION` = 12.

- [ ] **Step 1: Write the failing tests** in `tests/gen/entrances.test.ts`. Cities: seeds 1, 2, 4 at 3000 and 4000; 1, 2, 4, 1211232 at 15000 (one pass per city, results shared between tests).
  - `every station has exactly one entrance`: the set of `plot.entrance.stop` equals all `u*` stops plus `r<id>` for every underground rail station node, with no repeats, and no plot serves two.
  - `entrances are close`: distance from `door` to the platform is <= 120 at 15000 for those four seeds, and <= 250 everywhere. Log the count beyond 60.
  - `hosts keep their type and number; own buildings do not`: a host is `tenement` or `shop_with_flats` with a street number; any other entrance is `underground_entrance` with no number, frontage 10-14 m and depth 8-12 m.
  - `both kinds occur` in each 15000 city.
  - `no entrance building overlaps` another plot, a road at its width, water, the surface rail corridor or an open space.
  - `the door is on the footprint's front edge` (corner 0 to corner 1), within 0.01 m.
  - `stations and routes do not move`: for each city, `transit` underground stops' `id`, `name` and `at`, and the underground routes, equal those from calling `planUnderground` on a pipeline stopped at `transfers`.
  - `no interchange is lost`: every rail stop within `INTERCHANGE_M` of a subway stop's old entrance node is still within it of the new one.
  - `addresses`: `formatAddress(host)` is "<Name> subway station, 112 Douglas Road" in form; `formatAddress(host, '1/2')` has no station name; an own building reads "<Name> subway station, <Street>".
  - `Glenfield at 1211232`: the subway stop named Glenfield has an entrance plot, and its door is not inside any plot but its own.
  - `hash covers the entrance`: changing `entrance.stop` or `entrance.door` changes `hashCity`.
- [ ] **Step 2: Run** `npx vitest run tests/gen/entrances.test.ts`. Expected: FAIL, `src/gen/entrances` does not exist.
- [ ] **Step 3: Implement `buildEntrances`.**
  - Low-level nodes first, by node id. Set each one's `station_entrance` transfer `roadNode`. Then run `railRoutes` and `planUnderground`, then serve subway stops in stop order.
  - Expected difference: moving a low-level node could change the subway planner's input. To keep stations fixed, call `planUnderground` with the rail stops from before any transfer changes.
  - For each reach (60, then 120), take the first kind that has a candidate: host; free frontage; `gap_site`/`car_park`; `villa`/`detached`. Within a kind take the nearest, ties by plot id (or street id, side, chainage). Never take a plot that already has an `entrance`. Then free frontage to 250 m. If that fails, throw with the seed, size and stop.
  - Reject any candidate whose straight line from the platform crosses water or a surface rail edge.
  - A converted plot gets a new footprint on its street edge, inside its old footprint. If the old one is too small for 10 x 8 m, skip it.
  - Free frontage: step 4 m along streets within reach, both sides; motorways and bridges excluded; all the overlap checks in Step 1.
  - Own buildings get `address.name`, no number, and an id claimed in the form `<street>|<name>|<side>`, unique across plots. Hosts keep their id and number and gain `address.name`.
  - The door: middle of the front edge for own buildings and `shop_with_flats`; for a tenement, the middle of flat 0/1's part of the front edge.
  - Road node: as the spec's Amendment says.
- [ ] **Step 4: Run** the new tests. Expected: PASS. Then `npx vitest run tests/gen tests/transit tests/engines` and `npx tsc --noEmit`. Re-record the three pinned hashes in `tests/gen/city.test.ts`, adding the reason to its comment. Any other failure is a finding, not something to re-record.
- [ ] **Step 5: Measure** generation time at 15000 for seeds 1 and 2, before and after (three runs each, median). Report it.
- [ ] **Step 6: Commit** `gen: every underground station gets an entrance building`.

### Task 2: Flats, staff, homes and saved cases

**Files:**
- Modify: `src/gen/units.ts`, `src/gen/business.ts`, `src/people/query.ts`, `src/homes/layout.ts`, `src/game/state.ts`
- Test: `tests/gen/units.test.ts`, `tests/gen/business.test.ts`, `tests/homes/layout.test.ts`, `tests/people/` (the trades test), `tests/game/` (the state test)

**Interfaces:**
- Consumes: `Plot.entrance`, type `underground_entrance`.
- Produces: one `station` business per entrance plot, `unit` 0; `CaseState.v` = 3.

- [ ] **Step 1: Write the failing tests.**
  - Units: a tenement host of 3-5 floors x 2-3 doors has `floors * doors - 1` dwellings and 1 business unit; `subUnits` is the full list without `'0/1'`, in the same order. Check all six shapes. A `shop_with_flats` host keeps its dwellings and its 1 unit. An `underground_entrance` has 0 dwellings and 1 unit. Residents stay within the existing calibration tolerance.
  - Business: every entrance plot has exactly one business: kind `station`, `size` 3-8, the trade and name from Global Constraints. A `shop_with_flats` host has no retail business. Surface stations' `size` range is unchanged. `sizeRange` returns [3, 8] for entrances.
  - Homes: for all six tenement shapes, the floor plan of every flat but 0/1 is deeply equal to the plan of the same-labelled flat before the plot became a host. Dwelling indexes shift by one, so match by label. If the layout rng is seeded by dwelling index, seed a host's flats by their old index.
  - People: "subway station" has job titles; use `ticket clerk`, `platform assistant`, `station manager`. Each entrance at seed 2/3000 has at least one member of staff.
  - Game: a v2 save loads as null.
- [ ] **Step 2: Run them.** Expected: FAIL on each.
- [ ] **Step 3: Implement.** `subUnits` and the calibration total must both count the missing flat. In `siteOf`, count doors from an upper floor, not the ground floor, since a host's ground floor is one short.
- [ ] **Step 4: Run** `npx vitest run tests/gen tests/homes tests/people tests/game tests/worker` and `npx tsc --noEmit`. Expected: PASS. The pinned city hashes change once more; re-record them. The game fairness tests must pass unmodified; if one fails, report it rather than loosening it.
- [ ] **Step 5: Commit** `gen: station entrances have staff, and hosts give up one flat or the shop`.

### Task 3: The map and the street view

**Files:**
- Modify: `src/map/picking.ts`, `src/map/labels.ts`, `src/map/stoplabels.ts`, `src/map/transit.ts`, `src/map/search.ts`, `src/map/tiles.ts`, `src/map/style.ts`, `src/map/plotinfo.ts`, `src/map/ui.ts`, `src/main.ts`, `src/street/looks.ts`, `src/street/scene.ts`, `src/street/types.ts`, `src/map/street3d.ts`
- Test: `tests/map/picking.test.ts`, `labels.test.ts`, `transit.test.ts`, `search.test.ts`, `plotinfo.test.ts`, `tests/street/scene.test.ts`, `tests/map/street3d.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: `Plot.entrance`.
- Produces: `entranceOf(city: City, stop: string): { at: Vec2; plot: Plot } | null` in `src/map/picking.ts`, cached per city, built from `city.plots` alone so it works before transit arrives.

- [ ] **Step 1: Write the failing tests.**
  - The marker, name label, pick target, selection ring and search result of every underground station (subway and low-level) are at `entranceOf(...).at`. Surface stations, trams and buses are unchanged.
  - No dashed line or separate entrance glyph is drawn.
  - Subway tracks draw as today, but the tiles draw no stop dots at platform positions.
  - `stopInfo` for an underground station gives the entrance's street and door.
  - Clicking an `underground_entrance` plot opens the station panel. Clicking a host tenement opens the building panel, with the station listed among its businesses.
  - Search finds each station once, not once as a station and again as a plot or business.
  - `entranceOf` returns null for an unknown stop, and nothing throws with `transit: null`.
  - Street view: an `underground_entrance` is one storey, flat roof, with `sign` = the station's name and one door. A host has the station's sign over the door bay. `SceneBuilding` gains `entrance: { at: Vec2; label: 'SUBWAY' | 'RAILWAY' } | null`. The scene's station marker stands at the door.
- [ ] **Step 2: Run them.** Expected: FAIL.
- [ ] **Step 3: Implement,** using the map's and street view's existing colours and sign material.
- [ ] **Step 4: e2e.** Add to `tests/e2e/map.e2e.mjs` (seed 4 at 4000): click a subway station's marker and see its panel; the building under the marker is its entrance plot; open the street view there and see its sign. Run `npm run build && npm run test:e2e`. Expected: "e2e OK". Save `/tmp/claude-0/s/814423481296/scratchpad/entrance-map.png` and `entrance-street.png`, each at deviceScaleFactor 2, and one of Glenfield at seed 1211232, size 15000, as `glenfield.png`.
- [ ] **Step 5: Run** `npx tsc --noEmit`, then the full suite once, alone. Report totals and the first-load chunk size before and after.
- [ ] **Step 6: Commit** `map: underground stations stand at their entrances`.
