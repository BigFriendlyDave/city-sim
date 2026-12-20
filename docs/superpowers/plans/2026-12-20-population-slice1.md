# Population Slice 1 (Workplaces and People) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the city its missing large employers and a named business for every unit, then build a register of
every resident with households, family across homes, jobs and schooling, and show it on the map.

**Architecture:** Large employers are new building types placed in the plots stage. A new `businesses` city stage
names every workplace. The people register is built in the worker after the transit network (`buildPopulation(city)`
in a new `src/people/` folder), kept in the worker as typed-array columns, and queried by the page through worker
messages, the same way journey plans are. Home interiors (floor plans, belongings) are slice 2, not this plan.

**Tech Stack:** TypeScript strict, Vitest, Vite, Playwright e2e (`npm run build && npm run test:e2e`).

**Spec:** `docs/superpowers/specs/2026-12-20-population-design.md`

## Global Constraints

- Determinism: in `src/gen`, `src/transit` and the new `src/people`, trig only via `src/core/dmath` (`Math.sqrt` is
  fine), no `Math.random`, no `Date`, no `process.env`, seeded rng only (`makeRng(deriveSeed(seed, '<label>'))`), every
  sort a total order. Add `src/people` to the folders `tests/core/forbidden-math.test.ts` scans.
- `src/map` must not import `src/gen/transit`. `src/map` may import types from `src/people` and pure query helpers,
  but the register itself lives in the worker.
- No real Glasgow names (`isReal` in `src/gen/names.ts`); no real firms; no famous real people.
- `GENERATOR_VERSION` goes from 10 to 11 in Task 1 only. Recorded fingerprints in `tests/gen/city.test.ts` may be
  re-recorded in Tasks 1 and 2, with a comment saying why.
- Person ids are stable: `${plotId}.${dwellingIndex}.${memberIndex}` (dwellingIndex from 0 in `subUnits` order,
  0 for houses). Business ids: `${plotId}#${unitIndex}`.
- Cost: `buildPopulation` on a full-size city (seed 1, size 15000) finishes in under 3 s alone in Node; the city's
  own generation time is not made slower by more than 0.5 s by Tasks 1–2.
- Residents: the real head count stays within 3% of the current estimate (`residentsOf(plots)`), so the city's
  650k–800k range holds.
- Slow tests that build a city inside `it` get an explicit timeout (60_000 or more).
- Commits end with the two attribution lines the controller gives you.

## Review Focus

1. **A small map (size 3000–4000) with few districts:** large employers scale down (one hospital, one council office,
   at least one police and fire station) and people still all get homes and, if working, a workplace. Test at size
   3000 in Tasks 1 and 4.
2. **A building with no room for its kind** (no fitting street in the chosen district): placement falls back to other
   districts and never throws; the count may be lower. Test that generation succeeds for seeds 1–6 at 4000.
3. **Workplaces far from any housing** (docks, business parks): still staffed, by commuters. Task 4 test: no business
   ends with 0 staff unless it is a church.
4. **Halls of residence students** are counted once, study at that hall's university and are not given a household
   with children. Task 3/4 tests.
5. **Clicking a building before the population is ready:** the panel says "Residents loading…" and fills in when the
   register arrives; a new city discards stale answers. Task 6 e2e and Task 5 client test.

---

### Task 1: Large employers and secondary schools on the map

**Files:**
- Modify: `src/model/types.ts` (BuildingType, GENERATOR_VERSION 11), `src/gen/plotspec.ts` (SPEC),
  `src/gen/plotsites.ts` (new `placeEmployers`), `src/gen/plots.ts` (call order), `src/gen/addressing.ts`
  (NAME_ONLY), `src/gen/units.ts` (businessFor), `src/map/style.ts` and `src/map/tiles.ts` (colour group),
  `src/map/plotinfo.ts` (labels)
- Test: `tests/gen/employers.test.ts` (new), `tests/gen/city.test.ts`, `tests/map/plotinfo.test.ts`

**Interfaces:**
- Produces: `BuildingType` gains `'hospital' | 'council' | 'police' | 'fire_station' | 'bus_depot' | 'rail_depot'`.
  Secondary schools are `type: 'school'` with a name ending `Academy`. `placeEmployers(w: PlotWorld): void`.
  Each of these plots has `businessUnits === 1` (one workplace) and `address.name` set.

- [ ] **Step 1: Write the failing tests** in `tests/gen/employers.test.ts`, over seeds 1–3 at size 15000 and seeds
  1–6 at size 4000 (cities built once in `beforeAll`, timeout 300_000):
  - full size: `hospital` count 1–2, `council` count ≥ 3 with exactly one named `City Chambers` within 1500 m of
    `city.centre`, `police` ≥ 4, `fire_station` 2–3, `bus_depot` ≥ 1, `rail_depot` ≥ 1;
  - every academy (`type==='school'`, name ends `Academy`) count is between `round(primaries/5)` and
    `round(primaries/3)` (at least 1);
  - size 4000: hospital 1, council ≥ 1, police ≥ 1, fire_station ≥ 1, academy ≥ 1;
  - every new plot has `businessUnits === 1`, `dwellings === 0`, a name, and is within 15 m of its street;
  - `rail_depot` plots lie within 300 m of a rail edge; `bus_depot` and `fire_station` front a `main` street;
  - no new plot overlaps another plot (use the overlap helper in `tests/gen/helpers.ts`).
- [ ] **Step 2: Run** `npx vitest run tests/gen/employers.test.ts` — expect FAIL (types missing).
- [ ] **Step 3: Implement.** SPEC sizes: hospital w[90,140] d[80,120]; council w[30,50] d[25,40] (City Chambers
  uses w 60 d 50); police w[25,35] d[20,30]; fire_station w[25,35] d[25,35]; bus_depot w[80,120] d[60,90]; rail_depot
  w[100,160] d[40,60]; academy uses school w[70,90] d[60,80]. Counts at size factor `k = size/15000`: hospitals
  `k*k >= 0.5 ? 2 : 1`; local council offices `max(0, round(districts/8))` plus City Chambers; police
  `max(1, round(districts/5))`; fire `max(1, round(2.5*k))`; bus depots `max(1, round(2*k))`; rail depots
  `max(1, round(1.5*k))`; academies one per 4 primaries (rounded, at least 1), named `${district} Academy`. Housing or
  centre districts for hospitals, council, police, academies; industrial/docks for depots (fall back to any district).
  Names: `${district} Hospital` (the first full-size one `${cityName} Royal Infirmary`), `${district} Council Office`,
  `${district} Police Station`, `${district} Fire Station`, `${district} Bus Depot`, `${district} Rail Depot`.
  Reuse `placeSpecial`'s pattern (generalise it to any type and a street-class filter). Call `placeEmployers` after
  `placeCivic`. Add all six types to NAME_ONLY; `businessFor` returns 1 for them. Map: one new "civic" colour group;
  plotinfo labels "Hospital", "Council office", "Police station", "Fire station", "Bus depot", "Rail depot".
- [ ] **Step 4: Run** the new test, `tests/gen/city.test.ts`, `tests/gen/plots.test.ts`,
  `tests/gen/addressing.test.ts`, `tests/map` — PASS (re-record city fingerprints with a comment).
- [ ] **Step 5: Commit.**

### Task 2: A named business for every workplace

**Files:**
- Create: `src/gen/business.ts`, `src/gen/businessdata.ts` (trade and name word lists)
- Modify: `src/model/types.ts` (`Business`, `City.businesses`), `src/gen/city.ts` (stage `businesses` after `units`),
  `src/core/hash.ts` (hashCity covers businesses), `src/map/plotinfo.ts`, `src/map/ui.ts` (list a plot's
  businesses), `src/map/search.ts` (businesses searchable)
- Test: `tests/gen/business.test.ts` (new), `tests/gen/city.test.ts`, `tests/map/plotinfo.test.ts`,
  `tests/map/search.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type WorkKind = 'shop' | 'office' | 'industrial' | 'warehouse' | 'shopping' | 'station' | 'school' |
    'church' | 'university' | 'hospital' | 'council' | 'police' | 'fire' | 'depot';
  export interface Business { id: string /* `${plotId}#${unit}` */; plotId: string; unit: number; name: string;
    trade: string /* e.g. 'solicitors', 'newsagent', 'primary school' */; kind: WorkKind;
    size: number /* staffing weight: the expected staff before Task 4 scales it */ }
  // City.businesses: Business[] sorted by id
  export function buildBusinesses(seed: number, plots: Plot[], streets: Street[], shopping: ShoppingArea[],
    cityName: string): Business[];
  ```
  One Business per business unit of every plot with `businessUnits > 0`, plus one for every `school` and `church`
  (which have 0 units today: they are workplaces too). Campus buildings are one Business each, named by the building,
  trade from its use.

- [ ] **Step 1: Write the failing tests** in `tests/gen/business.test.ts` (seed 1 at 15000, seeds 1–3 at 4000):
  - `businesses.length === sum(businessUnits) + schools + churches`; ids unique and stable across two builds;
  - every `shop`/`shop_with_flats`/`shopping_centre` business has a retail trade, every `industrial`/`warehouse` a
    trade or distribution trade, every `office` an office trade (assert against the lists in businessdata);
  - names: no `isReal` hits; at most 2% of names repeat city-wide (same name and trade); the shopping centre's 30
    units have 30 distinct names;
  - size ranges by kind: shop 2–10, office 8–80, industrial 15–120, warehouse 10–80, shopping 4–30, station 3–40,
    school 20–40 (academy 70–120), church 1–4, university main 200–400 / department 60–200 / library 25–60 /
    union 15–40 / sports 10–30 / halls 5–15, hospital 1500–3500, council 40–150 (City Chambers 600–1000),
    police 50–150, fire 25–60, depot 150–400;
  - `hashCity` changes when a business name changes (mutation check like the campus ones).
  Map tests: plotinfo lists a shop's business as `['Business', 'Name (trade)']`; an office with 3 units lists 3;
  search finds a business by a prefix of its name and the result carries its `plotId`.
- [ ] **Step 2: Run** them — FAIL.
- [ ] **Step 3: Implement.** Business name forms (pick by trade): `${Surname} & Co`, `${Surname} & ${Surname}`,
  `${Surname}'s`, `${streetStem} ${TradeWord}`, `The ${Adjective} ${TradeWord}`; surnames from the existing
  `SURNAMES`; stems from the plot's street. Trade chosen per plot from a weighted list by building type; for shops on
  the hub, more fashion and department-store trades; on parades more newsagents, takeaways, hairdressers. Seed per
  plot: `makeRng((plot.seed ^ deriveSeed(seed,'business')) >>> 0)`. Add the stage after `units` in `STAGES`.
- [ ] **Step 4: Run** the tests above plus `tests/gen/city.test.ts` — PASS; re-record fingerprints with a comment.
- [ ] **Step 5: Commit.**

### Task 3: Households, people and names

**Files:**
- Create: `src/people/types.ts`, `src/people/households.ts`, `src/people/peoplenames.ts` (given names by decade and
  sex, a weighted surname list of at least 400 Scottish-style surnames), `src/people/register.ts`
- Modify: `tests/core/forbidden-math.test.ts` (scan `src/people`)
- Test: `tests/people/households.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type Role = 'head' | 'partner' | 'child' | 'parent' | 'sharer' | 'student' | 'lodger';
  export type Occupation = 'worker' | 'pupil' | 'student' | 'retired' | 'not_working' | 'infant';
  /** Column store: index i is one person. */
  export interface Population {
    count: number;
    plot: Uint32Array;        // index into city.plots
    dwelling: Uint16Array;    // dwelling index within the plot
    member: Uint8Array;       // place in the household
    sex: Uint8Array;          // 0 female, 1 male
    age: Uint8Array;
    role: Uint8Array;         // index into ROLES
    given: Uint16Array;       // index into GIVEN_NAMES
    surname: Uint16Array;     // index into SURNAMES_P
    occupation: Uint8Array;   // index into OCCUPATIONS
    work: Int32Array;         // index into city.businesses, -1 if none (Task 4)
    study: Int32Array;        // school business index or university index, -1 (Task 4)
    homeStart: Uint32Array;   // per (plot, dwelling): first person index; with homeKey for lookup
    relStart: Uint32Array; relTo: Uint32Array; relKind: Uint8Array; // family links, CSR (Task 4)
  }
  export function buildHouseholds(city: City, seed: number): Population; // Task 3: everything but work/study/rel
  export function personId(city: City, pop: Population, i: number): string; // `${plotId}.${dwelling}.${member}`
  export function personName(pop: Population, i: number): string;
  export function peopleAt(pop: Population, plotIndex: number): { dwelling: number; people: number[] }[];
  ```
- [ ] **Step 1: Write the failing tests** in `tests/people/households.test.ts` (seed 1 at 15000 built once, seeds
  1–3 at 4000; timeouts 300_000):
  - total `count` within 3% of `residentsOf(city.plots)`; every dwelling of every plot has 1–8 people; every hall
    bed holds exactly one `student` aged 17–30 and no hall dwelling has a child;
  - mean household size by type: tenement 1.6–2.3, flats 1.6–2.3, tower 1.8–2.6, terrace/semi 2.3–3.2,
    detached/villa 2.4–3.4; scheme/estate districts have a higher share of single-parent households than villa
    districts;
  - every child is at least 16 years younger than every parent-role adult in the household with the same
    `surname` or the head; every household has an adult (≥ 17), except none;
  - age pyramid: share 0–15 is 14–22%, 16–64 is 60–72%, 65+ is 14–24%;
  - names: no single surname above 2.5% of people; at least 300 distinct surnames at full size; given names vary by
    birth decade (the most common given name for people aged 70+ differs from that for people under 10);
  - children share a surname with at least one parent in at least 95% of cases;
  - determinism: two builds give equal arrays; `personId` values unique;
  - performance: `buildHouseholds` on seed 1 at 15000 under 1.5 s (best of 2, timeout 60_000).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Household kind drawn per dwelling from a weight table by building type and district
  type (single, couple, family, single parent, pensioner single, pensioner couple, sharers 2–4), then sizes and ages;
  calibrate the weights' mean to `PEOPLE_PER_DWELLING` overall (one deterministic scaling pass, no loop over cities).
  Rng per dwelling: `makeRng((plot.seed ^ deriveSeed(seed, 'people') ^ (dwelling * 0x9e3779b1)) >>> 0)`. Store names as
  indices. Occupation from age only in this task (infant < 5, pupil 5–17, retired ≥ 67, else `worker` placeholder).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit.**

### Task 4: Family across homes, jobs and schooling

**Files:**
- Create: `src/people/family.ts`, `src/people/work.ts`, `src/people/population.ts`
- Test: `tests/people/links.test.ts`

**Interfaces:**
- Consumes: `buildHouseholds`, `City.businesses` (`size` as staffing weight), `city.universities`.
- Produces:
  ```ts
  export type RelKind = 'parent' | 'child' | 'sibling';
  export function linkFamilies(city: City, pop: Population, seed: number): void; // fills relStart/relTo/relKind
  export function assignWork(city: City, pop: Population, seed: number): void;    // fills work, study, occupation
  export function buildPopulation(city: City): Population;                        // households + family + work
  export function relativesOf(pop: Population, i: number): { i: number; kind: RelKind }[];
  export function staffOf(pop: Population, businessIndex: number): number[];      // person indices, sorted
  ```
- [ ] **Step 1: Write the failing tests** in `tests/people/links.test.ts` (seed 1 at 15000 built once, seed 2 at 3000):
  - links hold from both ends: for every `parent` link a→b there is a `child` link b→a; `sibling` is symmetric; no
    link inside one household; parent is 16–50 years older than child; siblings within 20 years of each other;
  - at least 50% of adults aged 25–70 have a relative in another home; no person has more than 12 relatives;
  - employment: 70–80% of people aged 18–66 who are not students are `worker` with `work >= 0`; every `worker` has
    `work >= 0`; nobody under 16 works;
  - every business has at least 1 staff except churches may have 1–4; staff within 0.5×–2× of its kind's size range
    from Task 2; total staff equals the number of workers;
  - commute: median straight-line home-to-work distance 1.5–5 km at full size; at least 15% over 5 km;
  - pupils: every person aged 5–11 studies at a primary school within 3 km, aged 12–17 at an academy (nearest
    available, any distance);
  - students: every hall resident studies at the hall's university; some non-hall residents aged 18–24 are students
    of a university too;
  - Review Focus 3: no business in a docks or business-park district has 0 staff;
  - determinism: two builds equal; performance: `buildPopulation` on seed 1 at 15000 under 3 s (best of 2).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Family: pair younger households' adults (25–55) with older people (parents' ages fit) in
  other homes, preferring the same surname and the same or a neighbouring district; siblings among children of the
  same parents. Work: scale business sizes so their sum equals the number of workers (largest-remainder rounding,
  sorted by id), then assign each worker a workplace with a distance preference (a sampled commute distance, most
  under 4 km) using a spatial grid of workplaces with free places; leftovers go to the nearest workplace with free
  places. Algorithm details are yours within the performance budget.
- [ ] **Step 4: Run** — PASS, and the Task 3 tests still pass.
- [ ] **Step 5: Commit.**

### Task 5: The register in the worker, and queries

**Files:**
- Create: `src/people/query.ts`
- Modify: `src/worker/genWorker.ts`, `src/worker/client.ts`, `src/model/types.ts` (City.stats.residents updated by the
  client when the population arrives), `tests/engines/quickjs.test.ts`
- Test: `tests/people/query.test.ts`, `tests/worker/*` (client test)

**Interfaces:**
- Produces:
  ```ts
  export interface PersonCard { id: string; name: string; age: number; sex: 'F' | 'M'; role: Role;
    occupation: Occupation; home: { plotId: string; label: string /* formatted address with flat */ };
    work?: { businessId: string; name: string; trade: string; plotId: string; jobTitle: string };
    study?: { name: string; plotId?: string };
    household: { id: string; name: string; role: Role; age: number }[];
    relatives: { id: string; name: string; kind: RelKind; plotId: string; label: string }[];
    workmates: number /* count */ }
  export function residentsOfPlot(city: City, pop: Population, plotId: string):
    { label: string; people: { id: string; name: string; age: number; role: Role }[] }[];
  export function personCard(city: City, pop: Population, id: string): PersonCard | null;
  export function staffList(city: City, pop: Population, businessId: string, limit: number):
    { total: number; people: { id: string; name: string; jobTitle: string }[] };
  export function neighbours(city: City, pop: Population, id: string): { id: string; name: string; label: string }[];
  export function searchPeople(city: City, pop: Population, q: string, limit: number):
    { id: string; label: string /* "Name, age, address" */; plotId: string }[];
  ```
  Worker messages: request `{ type: 'people'; jobId; reqId; query: 'residents' | 'person' | 'staff' | 'neighbours' |
  'search'; arg: string }`, response `{ type: 'peopleAnswer'; jobId; reqId; answer: unknown }`, and
  `{ type: 'population'; jobId; residents: number }` once built (after `transit`). Client:
  `CityClient.people<T>(query, arg): Promise<T>` (queued until built, rejected on a new city).
  Job titles come from the business trade and the person's age (a few titles per trade, e.g. solicitors →
  solicitor, trainee solicitor, legal secretary, office manager).
- [ ] **Step 1: Write the failing tests:**
  - `query.test.ts` (seed 2 at 3000): `residentsOfPlot` covers every dwelling of a tenement in `subUnits` order;
    `personCard` round-trips `personId`; relatives' `plotId`s are real plots and each relative's own card lists the
    person back; `staffList(...).total` equals `staffOf` length; `neighbours` returns people from the same plot and
    the next plots along the same street side only, at most 30, excluding the household; `searchPeople('mac', 10)`
    returns ≤ 10 results whose surname or given name starts with "mac" (case-insensitive), sorted by name then id;
  - client test: a `people` call before `population` waits and resolves after; a new `generate` rejects pending
    people calls with "superseded";
  - `quickjs.test.ts`: QuickJS and V8 agree on a hash of `buildPopulation` arrays for seed 5 at size 3000.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** the query module (pure functions over `city` + `pop`; a name index built lazily on first
  search), the worker messages and the client method.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit.**

### Task 6: People on the map

**Files:**
- Modify: `src/map/ui.ts` (building panel residents and businesses, person card, workplace staff), `src/main.ts`
  (wire people queries, fly-to links, search merges people results), `index.html` (panel CSS if needed),
  `tests/e2e/map.e2e.mjs`
- Test: `tests/e2e/map.e2e.mjs`, `tests/map/*` for any pure helpers you add

**Interfaces:**
- Consumes: `CityClient.people`, `PersonCard`, `residentsOfPlot`/`staffList`/`searchPeople` answers.

- [ ] **Step 1: Extend the e2e** (`tests/e2e/map.e2e.mjs`): open a tenement → panel shows "Residents loading…" or
  the residents grouped by flat; click a resident → person card with age, job and workplace, home, household and
  relatives; click a relative → the map flies and the card shows that relative, listing the first person back; click
  the workplace → its panel lists the business with a staff count and staff names; type a surname in search → a
  person result opens their card; generate a new seed while a card is open → no stale card. Save screenshots
  `people-panel.png` and `person-card.png` to the scratchpad.
- [ ] **Step 2: Run** `npm run build && npm run test:e2e` — FAIL.
- [ ] **Step 3: Implement.** Building panel: businesses (name, trade, "N staff" link) then residents per flat
  (collapsed over 12 dwellings like flats today). Person card replaces the panel content with a Back link. Search:
  people results come after places, at most 8, fetched from the worker with the same query.
- [ ] **Step 4: Run** the e2e — "e2e OK"; `npx tsc --noEmit` clean; the full suite run alone is green.
- [ ] **Step 5: Commit.**
