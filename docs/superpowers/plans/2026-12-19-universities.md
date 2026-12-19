# Universities Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every city a name and one or two universities (an old one named after the city, a merged one with a regional name): campuses of named, properly sized buildings mixed into the city, served by buses, the subway where it passes, and named stops, and shown, clickable and searchable on the map.

**Architecture:** Campus sites and all names are chosen in the `names` stage (`src/gen/campus.ts`), so streets near a core can be named after it. Campus buildings are placed in the `plots` stage (`src/gen/plotcampus.ts`) after stations and before schools, high streets and the frontage walk, so ordinary plots fill in around them. Each campus plot carries a `campus` record (university, use, departments, beds). Transit treats campus cores as subway anchors, bus route ends and stop names. The map draws campus plots in their own colour, labels the universities, and indexes buildings and departments for search.

**Tech Stack:** TypeScript (strict), Vitest, Vite, Node Playwright e2e.

**Spec:** `docs/superpowers/specs/2026-12-19-universities-design.md`

## Global Constraints

- Full size is 15000; `k = size / 15000`. Size ≥ 9000: try the old university, then the merged one. Size < 9000: the old one if a site is found, else the merged one. A missing site leaves that university out; generation never throws.
- `GENERATOR_VERSION = 10`.
- Determinism: in `src/gen/` and `src/transit/`, trig from `src/core/dmath` (`Math.sqrt` allowed), total-order sorts, randomness only from `makeRng(deriveSeed(seed, '<label>'))` with labels new to this work (`'city-name'`, `'campus-sites'`, `'campus-plots'`), so earlier stages' draws are untouched. No `process.env`.
- `src/map` must not import `src/gen/transit`.
- No name may be real Glasgow (`isReal` in `src/gen/names.ts`). The city name differs from every district name.
- Names: old university `University of <city name>`; merged university `University of Strath<river stem, lower-case>` from the city's main river (body id `river`), else `University of <placeName()>`; both must pass `isReal` and differ from each other.
- Stop naming order: station name, then campus core name, then cross streets (unchanged after that).
- Commits end with the two trailer lines from the session attribution. No model IDs in commits or code.
- Full suite alone, in the background: `timeout 1500 npx vitest run`. Typecheck: `npx tsc --noEmit -p .`. e2e: `npm run build && npm run test:e2e`.
- Fingerprint tests that pin generated output (e.g. `trams unchanged by the move` in `tests/gen/tram.test.ts`) are re-recorded once, in the task that changes plots (Task 2), with a comment saying why.

## Review Focus

1. **A campus building overlapping a road, water, rail or another plot** on an unusual seed: campus plots go through `PlotWorld.fits` like every plot. Tested in Task 2 (`campus plots keep the plot invariants`, seeds 1–4 at full size plus 4000 and 6000).
2. **Small maps** (4000–6000): sites may be cramped; generation must not throw and must not leave a university with a main building and nothing else. Tested in Task 2 (`small maps`).
3. **Resident calibration with halls**: halls are fixed, so the levers must still land within 5% of the target. Tested in Task 2 (`residents stay calibrated`).
4. **A department taught in two buildings, or a search for a subject**: every building housing it is found. Tested in Task 4 (`search finds a department in each of its buildings`).
5. **A hall far out in a housing district**: it must be addressed, on a real street and walkable from the street graph like any plot. Tested in Task 2 (`every campus plot is addressed on its street`).

---

## File map

| File | Responsibility |
| --- | --- |
| `src/model/types.ts` | `City.name`, `City.universities`, `University`, `CampusUse`, `Campus`, `Plot.campus`, building types `university` and `halls`, version 10 |
| `src/gen/namedata.ts` | `SUBJECTS` and `SURNAMES` pools |
| `src/gen/names.ts` | `nameCity`; `Landmark` kinds `university` and `college` |
| `src/gen/campus.ts` | `CampusSite`, `chooseCampusSites` (sites, cores, names) |
| `src/gen/plotcampus.ts` | `placeCampuses`: core, spread and halls as plots |
| `src/gen/plots.ts`, `plotspec.ts` | Call order; sizes for the new types |
| `src/gen/addressing.ts`, `units.ts` | Name-only addressing; dwellings, beds and business units |
| `src/gen/city.ts` | Pipeline fields, landmarks, `City` assembly |
| `src/gen/transit/underground.ts`, `bus.ts`, `tram.ts`, `stops.ts` | Campus anchors, bus route ends, stop names |
| `src/map/style.ts`, `tiles.ts`, `ui.ts`, `plotinfo.ts`, `labels.ts`, `search.ts`, `src/main.ts` | Colour, panel, labels, search, city name |
| `tests/gen/campus.test.ts` | Sites, names, buildings |
| `tests/gen/underground.test.ts`, `bus.test.ts`, `tram.test.ts` | Transit at campuses |
| `tests/map/*.test.ts`, `tests/e2e/map.e2e.mjs` | Map side |

---

### Task 1: City name and campus sites

**Files:**
- Create: `src/gen/campus.ts`, `tests/gen/campus.test.ts`
- Modify: `src/model/types.ts`, `src/gen/names.ts`, `src/gen/namedata.ts`, `src/gen/city.ts`

**Interfaces:**
- Produces:
  ```ts
  // src/model/types.ts
  export interface University { id: string /* 'U1' old, 'U2' merged */; name: string; kind: 'old' | 'merged'; cores: { name: string; at: Vec2; node: number }[] /* cores[0] is the main core */ }
  // City gains: name: string; universities: University[]
  // src/gen/names.ts
  export function nameCity(seed: number, districts: District[]): string;
  export interface Landmark { kind: 'station' | 'canal' | 'river' | 'church' | 'park' | 'university' | 'college'; at: Vec2; name: string }
  // src/gen/campus.ts
  export const OLD_BAND: [number, number] = [1200, 4000]; // core distance from the centre, m x k
  export const MERGED_REACH = 400;   // m x k beyond the centre district a merged core may sit
  export const MERGED_MIN_C = 600;   // m x k: a merged core keeps this far from the centre point (clear of the hub)
  export const UNI_APART = 1500;     // m x k between the old core and any merged core
  export function chooseCampusSites(seed: number, p: Pick<Pipeline, 'size' | 't' | 'w' | 'g' | 'centre' | 'districts' | 'districtAt'>, cityName: string): University[];
  // Pipeline gains: cityName: string; universities: University[]
  ```

- [ ] **Step 1: Write the failing tests** in `tests/gen/campus.test.ts`, building cities with `runPipeline(seed, { size, until: 'names' })` for seeds 1, 2, 8 at 15000 and seed 1 at 4000 and 6000:
  - `city name`: non-empty, not equal to any district name, `isReal` false, the same on a second run.
  - `full size has both universities`: seeds 1, 2, 8 at 15000 give `['U1','U2']` with kinds `old`, `merged`.
  - `small maps have one`: sizes 4000 and 6000 give exactly one university, and generation does not throw.
  - `names`: `U1.name === 'University of ' + cityName`; `U2.name` starts `University of `, differs from `U1.name`, `isReal` false.
  - `old core site`: `cores.length === 1`; the core's district type is `tenement`, `terrace` or `villa`; its distance from `p.centre` lies in `OLD_BAND × k`.
  - `merged cores`: 2–3 cores; each lies in the centre district or within `MERGED_REACH × k` of a centre-district road node; each at least `MERGED_MIN_C × k` from `p.centre`; each core 200–600 m × k from its nearest other core; each at least `UNI_APART × k` from the old core when both exist.
  - `core names`: the merged university's `cores[0].name` is its university name; the others are college names ending `College` (e.g. `Royal College`, `<Surname> College`), all distinct.
  - `street named for the university`: at full size, some street within 300 m of each university's `cores[0]` has a name containing `University` or the university's stem; some street within 300 m of a college core contains `College`.

- [ ] **Step 2: Run them to verify they fail.** `npx vitest run tests/gen/campus.test.ts` → FAIL (`campus` module missing).

- [ ] **Step 3: Implement.**
  - `namedata.ts`: `SUBJECTS` (about 40 university subjects, plain English: Chemistry, Physics, Mathematics, Law, History, Engineering, Medicine, …) and `SURNAMES` (about 60 common Scottish surnames). Run each through `isReal`; drop any that fail.
  - `nameCity`: `makeRng(deriveSeed(seed, 'city-name'))`, `placeName`-style draws until a name passes `isReal`, is ≥ 2 chars and is not a district name.
  - `chooseCampusSites`: candidates are road nodes on `local` or `main` edges (never motorway, never bridge ends) with degree ≥ 3. The old site maximises a seeded-tie-broken score that rises with terrain height (`heightAt`), with westness (`centre.x − x`) and with closeness to the middle of `OLD_BAND`. Merged cores: the first is the best-scoring candidate by closeness to the centre district edge, then 1–2 more within 200–600 m × k of it. Every sort is a total order (score, then node id).
  - `names.ts`: `GENERIC_STEM.university = 'University'`, `GENERIC_STEM.college = 'College'`, `CLAIM_R` 200 for both; `dropSuffix` also strips ` University`/` College`/`University of `.
  - `city.ts` `names` stage: after `nameDistricts`, `p.cityName = nameCity(…)`, `p.universities = chooseCampusSites(…)`, push a `university` landmark at each `cores[0]` and a `college` landmark at each further core before `nameStreets`. `assembleCity` copies `name` and `universities`.

- [ ] **Step 4: Run the tests to verify they pass**, then `npx tsc --noEmit -p .`.

- [ ] **Step 5: Commit** (`universities: city name and campus sites`).

---

### Task 2: Campus buildings

**Files:**
- Create: `src/gen/plotcampus.ts`
- Modify: `src/model/types.ts`, `src/gen/plotspec.ts` (sizes; `PlotCtx` gains `universities`), `src/gen/plots.ts`, `src/gen/addressing.ts`, `src/gen/units.ts`, `src/gen/city.ts`, `tests/gen/campus.test.ts`, `tests/gen/tram.test.ts`, `tests/gen/city.test.ts`

**Interfaces:**
- Consumes: `University`, `Pipeline.universities`, `SUBJECTS`, `SURNAMES` (Task 1).
- Produces:
  ```ts
  // src/model/types.ts
  export type CampusUse = 'main' | 'department' | 'library' | 'union' | 'sports' | 'halls';
  export interface Campus { universityId: string; use: CampusUse; departments: string[] /* subjects; [] unless department or main */; beds: number /* halls only, else 0 */ }
  // BuildingType gains 'university' | 'halls'; Plot gains campus?: Campus
  // src/gen/plotcampus.ts
  export const CORE_R = { old: 250, merged: 150 };   // m x k around each core
  export const SPREAD_R = { old: 650, merged: 350 }; // m x k: outermost non-hall building
  export function placeCampuses(w: PlotWorld): void;
  // src/gen/units.ts: halls give dwellings = ceil(beds / 5); residents = other dwellings x 2.1 + hall beds
  export function residentsOf(plots: Plot[]): number;
  ```

- [ ] **Step 1: Write the failing tests** (in `tests/gen/campus.test.ts`, now with `generateCity`, seeds 1, 2, 8 at 15000 and seed 1 at 4000 and 6000):
  - `buildings per university`: per university, exactly one `main` per core; one `library`, `union`, `sports`; departments 8–15 (old) or 6–10 (merged) at full size (at least 3 on small maps); halls 3–5 (old) or 2–3 (merged) at full size (at least 1 on small maps).
  - `sizes`: `main` frontage (`s1 − s0`) ≥ 60 m; `library` ≥ 35 m; every other campus non-hall building ≥ 25 m; halls ≥ 25 m.
  - `departments`: each university's subjects are distinct across its buildings; every subject is in `SUBJECTS`; at least one building houses two subjects at full size; the main building houses at least one.
  - `names`: every campus plot has `address.name`; names are unique within a university; department buildings are `<Subject> Building` or `<Surname> Building`; the merged university has at least one building named after one of its colleges: `<college name> Building` (e.g. `Royal College Building`) or, for a `<Surname> College`, `<Surname> Building`; halls end ` Halls`.
  - `placement`: every non-hall building lies within `SPREAD_R × k` of one of its university's cores; at least 3 within `CORE_R × k` of `cores[0]`; at full size the old university has at least two departments beyond `CORE_R × k` (it spreads).
  - `halls out in the city`: at full size, at least one hall of the old university lies 600–1500 m from every core, in a `tenement`, `terrace` or `scheme` district.
  - `every campus plot is addressed on its street`: `streetId` is a real street, the plot is name-only addressed (no number), and `plot.type` is `university` (non-halls) or `halls`.
  - `campus plots keep the plot invariants`: the existing plot-invariant helpers in `tests/gen/plots.test.ts` (no overlap with roads, water, rail or other plots) pass on these cities including campus plots; extract them into `tests/gen/helpers.ts` if they are not already shared.
  - `units`: halls have `dwellings = ceil(beds / 5)` with beds 150–400 each; other campus plots 0 dwellings and `businessUnits` main 40, department 15, library 6, union 6, sports 4.
  - `residents stay calibrated`: full-size `stats.residents` within 5% of `TARGET_RESIDENTS`, using `residentsOf`.
  - `deterministic`: two runs give identical campus plots.
  - Update `tests/gen/city.test.ts` (`generator version is 10`) and re-record the tram fingerprint with the comment `re-recorded when universities joined the plots`.

- [ ] **Step 2: Run them to verify they fail.**

- [ ] **Step 3: Implement.**
  - `plotspec.ts` `SPEC`: `university: { w: [30, 55], d: [30, 50], sb: [6, 12], gap: [0, 0] }`, `halls: { w: [30, 50], d: [20, 30], sb: [5, 10], gap: [0, 0] }`. Main building 60–90 × 40–60, library 35–50 × 35–50: passed as explicit dims, not via `SPEC`.
  - `plotcampus.ts` `placeCampuses(w)`, rng `deriveSeed(w.base, 'campus-plots')`. For each university, in order: the main building on the frontage nearest each core (try streets by distance to the core, a few chainages each, through `makeQuad` → `fits` → `commit` as `placeSpecial` does); then library, union, sports within `CORE_R`; then departments, near the core first and then outwards to `SPREAD_R`, accepting a frontage at distance d with weight `1 − d / SPREAD_R`; then halls, at the campus edge and (old university, full size) 1–2 at 600–1500 m in housing districts. Subjects are dealt out from a seeded shuffle of `SUBJECTS`. Halls are named after their street (`<street word stem> Halls`). Set `plot.campus` on each committed plot. Retry limits are fixed counts; a building that cannot be placed is skipped, never forced.
  - `plots.ts`: call `placeCampuses(w)` after `placeStations(w)`, before `placeCivic(w)`. `PlotCtx` gains `universities: University[]`.
  - `addressing.ts`: `NAME_ONLY` gains `university` and `halls`.
  - `units.ts`: `dwellingsFor` and `businessFor` cover the new types from `plot.campus`; calibration targets `(target − hall beds) / PEOPLE_PER_DWELLING` for the other dwellings; `residentsOf` replaces `dwellings * PEOPLE_PER_DWELLING` in `assembleCity`.
  - `GENERATOR_VERSION = 10`.

- [ ] **Step 4: Run** `npx vitest run tests/gen/campus.test.ts tests/gen/plots.test.ts tests/gen/units.test.ts tests/gen/addressing.test.ts tests/gen/city.test.ts`, then `npx tsc --noEmit -p .`, then the full suite in the background. Any other test pinned to old generated output fails only by value: re-record it with a comment, never loosen a rule.

- [ ] **Step 5: Commit** (`universities: campus buildings`).

---

### Task 3: Transit serves the campuses

**Files:**
- Modify: `src/gen/transit/underground.ts`, `src/gen/transit/bus.ts`, `src/gen/transit/tram.ts`, `src/gen/transit/stops.ts`, `src/gen/transit.ts` (if the pipeline pick needs `universities`)
- Test: `tests/gen/underground.test.ts`, `tests/gen/bus.test.ts`, `tests/gen/tram.test.ts`

**Interfaces:**
- Consumes: `Pipeline.universities` (Task 1), campus plots (Task 2).
- Produces:
  ```ts
  // src/gen/transit/underground.ts: each core becomes an Anchor { key: `${u.id}:${i}`, at: core.at, prio: 2, name: core.name }
  export function campusAnchors(universities: University[]): { key: string; at: Vec2; prio: number; name: string }[];
  // src/gen/transit/stops.ts
  export function campusesByEntrance(universities: University[]): Map<number, { name: string }[]>; // keyed by core.node
  export function freeCampusName(wg: WalkGraph, campusAt: Map<number, { name: string }[]>, node: number, maxWalk: number, taken: Set<string>): string | null;
  // src/gen/transit/bus.ts: busLines adds, per university, a route ending at cores[0].node
  export const CAMPUS_STOP_M = 250; // walk from a core within which a stop takes the core's name
  ```

- [ ] **Step 1: Write the failing tests.**
  - `underground.test.ts` `campus anchors`: `campusAnchors` gives one anchor per core, prio 2, named after the core; in `makeSiting`'s list they sort after every rail anchor and before high streets and parades. Log how many subway stations at full size seeds 1, 2, 8 are named after a core (no floor).
  - `underground.test.ts` `a campus never displaces a rail station`: across the same seeds, every rail anchor that had a station without campuses (run `planUnderground` with `universities: []`) still has one.
  - `bus.test.ts` `a route ends at each university`: for each university, some bus route's first or last stop is within `CAMPUS_STOP_M` walk of `cores[0].node`.
  - `bus.test.ts` and `tram.test.ts` `stops by a campus take its name`: a stop whose entrance is within `CAMPUS_STOP_M` walk of a core and is not within the station rule's walk of any station is named after that core, unless another stop of the same mode already has that name.
  - `bus.test.ts` `coverage at full size` keeps its 70% floor.

- [ ] **Step 2: Run them to verify they fail.**

- [ ] **Step 3: Implement.** Anchors: append `campusAnchors(p.universities)` to `makeSiting`'s anchor list (the station name then comes from `anchor.name`, as for shopping areas). Buses: after the radial and cross-town routes are chosen, for each university whose `cores[0].node` is not already an end of some route, add a route from the highest-demand unserved seed to `cores[0].node` using the existing `path`, numbered with the cross-town routes. Stop names: in `tram.ts` and `bus.ts` `nameFor`, after `freeStationName` and before cross streets, `freeCampusName(wg, campusAt, node, CAMPUS_STOP_M, taken)`.

- [ ] **Step 4: Run** the three test files, then `npx tsc --noEmit -p .`, then the full suite in the background.

- [ ] **Step 5: Commit** (`universities: subway anchors, bus routes and stop names`).

---

### Task 4: On the map

**Files:**
- Create: `src/map/plotinfo.ts`, `tests/map/plotinfo.test.ts`
- Modify: `src/map/style.ts`, `src/map/tiles.ts`, `src/map/ui.ts`, `src/map/labels.ts`, `src/map/search.ts`, `src/main.ts`
- Test: `tests/map/search.test.ts`, `tests/map/labels.test.ts`, `tests/map/tiles.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: `City.name`, `City.universities`, `Plot.campus` (Tasks 1–2).
- Produces:
  ```ts
  // src/map/style.ts
  export const CAMPUS_TYPES = new Set(['university', 'halls']); // COLORS.campus: a muted purple, e.g. '#cdbfe0'
  // src/map/plotinfo.ts: the building panel's rows, moved out of ui.ts so they can be tested without a DOM
  export function plotRows(plot: Plot, city: City): [string, string][];
  // src/map/labels.ts
  export const UNI_LABEL_MIN_Z = 4, UNI_LABEL_MAX_Z = 7; // university names over cores[0], italic 600 12 px, placed with districts
  // src/map/search.ts: SearchResult unchanged; new entries:
  //   university name -> cores[0]; each subject -> each building housing it, label `${subject}, ${building name}, ${university name}`
  ```

- [ ] **Step 1: Write the failing tests.**
  - `search.test.ts` `search finds a university`: searching a university's name returns a result at its `cores[0].at`.
  - `search.test.ts` `search finds a department in each of its buildings`: for a subject housed in a building, searching the subject returns one result per building that houses it, each with that building's `plotId`.
  - `labels.test.ts` `university names`: drawn at zoom 4–7 when the core is in view, not at 3 or 8; never overlapping a district name.
  - `plotinfo.test.ts`: for a department plot, `plotRows` gives rows `University`, `Use` (`Department`), `Departments` (comma-separated); for halls, `Beds`; for an ordinary plot, none of these.
  - Tiles: campus plots are filled with `COLORS.campus` (extend the existing footprint test if there is one; else assert `CAMPUS_TYPES` membership drives the group).
  - e2e: the page shows the city name beside the seed; searching `University of` lists the university; picking a department from search opens a panel showing `University`.

- [ ] **Step 2: Run them to verify they fail.**

- [ ] **Step 3: Implement.** Tiles: a fifth footprint group for `CAMPUS_TYPES`, checked before the shop group. Panel: `ui.ts` `showPlot` renders `plotRows`, which keeps today's rows and adds the campus rows from `plot.campus`; `Building` shows the use (`Main building`, `Department`, `Library`, `Students' union`, `Sports centre`, `Halls of residence`). Labels: university names placed after districts, through the same `Placed` list. Search: the new entries in the index build. Header: the city name in the stats area beside the seed input (`ui.ts`), set when a city loads.

- [ ] **Step 4: Run** the map tests, `npx tsc --noEmit -p .`, `npm run build && npm run test:e2e`, then the full suite in the background.

- [ ] **Step 5: Commit** (`universities: on the map, in search and in the panel`).
