# Population Slice 2 (Home Interiors) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When a home is opened, generate its floor plan (rooms with sizes and positions that fit the building) and
its furniture and everyday belongings, reflecting the household, the same every time — and show it on the map.

**Architecture:** A new pure module `src/homes/` turns (city, population, plot, dwelling) into a `HomePlan`: outline,
floors, rooms, doors, furniture and belongings. Nothing is stored: the worker computes a plan per request (it holds the
register) and answers a new `home` query. The page draws the plan as SVG in an overlay opened from the building panel
and the person card.

**Tech Stack:** TypeScript strict, Vitest, Vite, Playwright e2e (`npm run build && npm run test:e2e`).

**Spec:** `docs/superpowers/specs/2026-12-20-population-design.md` (Goals: "Detail inside each home, made on demand";
shape of the work item 5; anti-goal "stored per-room detail").

## Global Constraints

- Determinism: `src/homes` follows the same rules as `src/gen` and `src/people`: trig only via `src/core/dmath`
  (`Math.sqrt` fine), no `Math.random`, no `Date`, no `process.env`, seeded rng only, every sort a total order. Add
  `src/homes` to `tests/core/forbidden-math.test.ts`.
- Seed per dwelling: `makeRng((plot.seed ^ deriveSeed(city.seed, 'home') ^ Math.imul(dwelling + 1, 0x9e3779b1)) >>> 0)`;
  furniture and belongings use their own sub-labels (`'home-furniture'`, `'home-things'`) so changing one stage does
  not reshuffle another.
- Nothing per room is stored in the city or the register; `planHome` is a pure function. `GENERATOR_VERSION` does not
  change and city/population hashes must not change.
- `src/map` must not import `src/gen/transit` or the register; it may import types and pure drawing helpers from
  `src/homes`.
- No real firms, no famous real people, no real Glasgow names in item text.
- Cost: `planHome` under 5 ms per home (median over 200 homes, Node, seed 1 at 15000).
- Commits end with the two attribution lines the controller gives you.

## Review Focus

1. **Overcrowded homes** (household larger than the building allows, e.g. six people in a tenement flat): the plan
   still fits the building; people share bedrooms or someone sleeps on a sofa bed in the living room, and every person
   has a bed. Test in Task 1/2.
2. **Unusual buildings:** halls flats (5 study bedrooms around a shared kitchen), flats above a shop, tower flats, a
   villa with one pensioner. Each produces a valid plan. Task 1 tests every residential building type.
3. **Narrow or odd footprints:** a terrace 5 m wide, a tenement 14 m wide with 3 doors per landing. Rooms keep minimum
   sizes; the plan never throws. Task 1 property test over 500 random dwellings across seeds 1–3.
4. **Opening a home before the register is ready, or for a plot with no dwellings:** the UI shows "Loading…" or
   nothing to open; a new city discards a stale plan. Task 3 client test, Task 4 e2e.
5. **Same home twice:** identical plan and items (determinism), and opening it from the person card and from the
   building panel gives the same plan. Tasks 2 and 4.

---

### Task 1: Floor plans

**Files:**
- Create: `src/homes/types.ts`, `src/homes/layout.ts`, `src/homes/plan.ts`
- Modify: `tests/core/forbidden-math.test.ts`
- Test: `tests/homes/layout.test.ts`

**Interfaces:**
- Consumes: `City`, `Plot` (`footprint`: corners 0→1 the front edge on the street, 1→2 and 3→0 the sides, 2→3 the
  back), `subUnits(plot)` (tenement `f/d`: floor f from 0, door d; `Flat n`), `Population`, `peopleAt`, roles/ages/sexes.
- Produces:
  ```ts
  export type RoomKind = 'living' | 'kitchen' | 'kitchen_living' | 'bedroom' | 'study_bedroom' | 'bathroom' |
    'hall' | 'dining' | 'utility' | 'box_room';
  export interface Rect { x: number; y: number; w: number; h: number } // metres, local frame: x along the frontage, y into the plot
  export interface Room { id: string /* `r${n}` */; kind: RoomKind; floor: number; rect: Rect; sleeps: number[] /* person indices */ }
  export interface Door { floor: number; x: number; y: number; between: [string, string | 'outside' | 'stair'] }
  export interface FloorPlan { outline: Rect; floors: number[] /* floor numbers present */; rooms: Room[]; doors: Door[];
    kind: 'flat' | 'house' | 'halls_flat'; frontage: 'street' | 'close' }
  export function planLayout(city: City, pop: Population, plotIndex: number, dwelling: number): FloorPlan;
  ```
  Rules (my calls, from the building types):
  - **tenement flat:** one floor; the building width divides by doors per landing (2 or 3, from `subUnits`), with the
    close/stair taking a 3 m strip at the centre front; flat area ≈ (plot width / doors) × depth less the stair.
    Typical layouts: room-and-kitchen (1 bedroom-equivalent, kitchen with bed recess) for the smallest, two-room,
    or three-room for the largest.
  - **flats / tower / shop_with_flats flat:** one floor, 45–85 m², 1–3 bedrooms; shop_with_flats flats are on floor 1+.
  - **terrace / semi / detached / villa:** two floors (villa may have three); living, kitchen (or kitchen_living),
    hall and stairs on floor 0; bedrooms and bathroom above; villa adds dining, study or utility.
  - **halls flat:** 5 study bedrooms (one per bed present) around a shared kitchen_living and one or two bathrooms.
  - **bedrooms fit the household:** a couple shares; children share in pairs (same sex if over 10); an older parent or a
    sharer gets their own; if the building's limit is lower, people share more and, as a last resort, one adult sleeps
    on a sofa bed in the living room (`sleeps` on the living room). Every person appears in exactly one room's `sleeps`.

- [ ] **Step 1: Write the failing tests** in `tests/homes/layout.test.ts` (seed 1 at 15000 and seed 2 at 3000, built
  once with `buildPopulation`, timeouts 300_000):
  - for at least one dwelling of every residential type (tenement, flats, tower, shop_with_flats, terrace, semi,
    detached, villa, halls) a plan exists with ≥ 1 room of each required kind (a bathroom; a kitchen or
    kitchen_living; somewhere to sleep);
  - property test over 500 dwellings sampled deterministically across both cities: rooms lie inside the outline,
    rooms on the same floor do not overlap (> 0.01 m² intersection fails), every room is reachable from the entrance
    by doors (graph search), minimum sizes (bedroom ≥ 6 m², bathroom ≥ 2.5 m², kitchen ≥ 5 m², living ≥ 10 m²), and
    every resident is in exactly one room's `sleeps`;
  - tenement flats on the same landing (same floor, doors 1..n) have outlines that do not overlap and together fit
    within the plot width;
  - halls flats have one `study_bedroom` per resident, each sleeping that student;
  - Review Focus 1: find the largest household in a tenement/flats/tower dwelling and check every person sleeps
    somewhere, at most 3 to a bedroom;
  - determinism: `planLayout` twice gives deep-equal plans.
- [ ] **Step 2: Run** `npx vitest run tests/homes/layout.test.ts` — FAIL.
- [ ] **Step 3: Implement** a recursive split of the dwelling outline (choose the cut along the longer side, give each
  room a target area, place the hall/stair first), or any method that meets the tests; your choice.
- [ ] **Step 4: Run** — PASS; `npx tsc --noEmit` clean.
- [ ] **Step 5: Commit.**

### Task 2: Furniture and belongings

**Files:**
- Create: `src/homes/furniture.ts`, `src/homes/things.ts`, `src/homes/thingsdata.ts`
- Modify: `src/homes/plan.ts`
- Test: `tests/homes/things.test.ts`

**Interfaces:**
- Consumes: `FloorPlan`, `Population`, `city.businesses`, `relativesOf`.
- Produces:
  ```ts
  export interface Furniture { room: string; kind: string /* 'double bed', 'sofa', 'cooker', … */; rect: Rect }
  export interface Thing { room: string; what: string /* "a school bag with a reading book" */;
    owner?: number /* person index */; mentions?: { kind: 'person' | 'business'; index: number } }
  export interface HomePlan extends FloorPlan { furniture: Furniture[]; things: Thing[] }
  export function planHome(city: City, pop: Population, plotIndex: number, dwelling: number): HomePlan;
  ```
  Rules (my calls): every sleeper has a bed (sofa bed for a living-room sleeper, cot for an infant); kitchens have a
  cooker, sink and fridge; bathrooms a bath or shower, toilet and basin; furniture lies inside its room, does not
  overlap other furniture or door swings (a 0.8 m square inside each door). Belongings: 4–12 per room, chosen from
  lists by room kind, plus personal items for each resident by age and occupation (school bag, work lanyard, walking
  stick, textbooks…). About one resident in three has an item that mentions a real link: a framed photo of a relative
  (`mentions` a person in another home) or something from their workplace (`mentions` their business, e.g. "a
  Meadowbank Components payslip"). Item text uses the real names from the register and city.

- [ ] **Step 1: Write the failing tests** in `tests/homes/things.test.ts` (same cities, 300 sampled dwellings):
  - every resident has exactly one bed-type furniture item in the room that sleeps them;
  - kitchens and bathrooms have their fixed items; furniture inside its room and non-overlapping (> 0.01 m²) with
    other furniture and with door squares;
  - each room has 4–12 things; each resident owns at least one thing; pupils own a school item, workers a work item,
    infants a baby item;
  - `mentions` hold: a person mention is a relative of the owner living in another home; a business mention is the
    owner's own workplace; the share of residents with a mention is 20–50%;
  - no item text matches `isReal`; determinism (deep-equal twice); `planHome` median under 5 ms over 200 homes at
    seed 1 / 15000;
  - Review Focus 5: two calls in different orders (home A then B vs B then A) give identical plans.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS; Task 1 tests still pass.
- [ ] **Step 5: Commit.**

### Task 3: The `home` query in the worker

**Files:**
- Modify: `src/worker/genWorker.ts`, `src/worker/client.ts`, `src/people/query.ts` (only if a helper is shared),
  `tests/engines/quickjs.test.ts`
- Test: `tests/worker/*`, `tests/homes/query.test.ts`

**Interfaces:**
- Produces: worker `people` query `'home'` with arg `${plotId}|${dwelling}` answering a `HomeView`:
  ```ts
  export interface HomeView extends HomePlan { label: string /* formatted address with flat */; plotId: string; dwelling: number;
    people: { index: number; id: string; name: string; age: number }[] /* residents, so the page can name owners */;
    mentionLabels: Record<string, { label: string; id?: string; plotId?: string }> /* keyed `${kind}:${index}` */ }
  export function homeView(city: City, pop: Population, plotId: string, dwelling: number): HomeView | null;
  ```
  `null` for a plot with no such dwelling. The client reuses `CityClient.people('home', arg)`.
- [ ] **Step 1: Write the failing tests:** `homeView` for a tenement flat returns its label, residents and plan;
  unknown plot or dwelling → null; every `mentions` has a label (person mentions carry `id` and `plotId`, business
  mentions `plotId`); a client test that a `home` call made before the population resolves after it; QuickJS and V8
  agree on a hash of `planHome` for 20 dwellings of seed 5 at size 3000.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit.**

### Task 4: Floor plan view on the map

**Files:**
- Create: `src/map/floorplan.ts` (pure: `HomeView` → SVG markup string, per floor)
- Modify: `src/map/ui.ts`, `src/main.ts`, `index.html` (overlay CSS), `tests/e2e/map.e2e.mjs`
- Test: `tests/map/floorplan.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: `HomeView` via `CityClient.people('home', …)`.
- Produces: `floorSvg(view: HomeView, floor: number, opts: { selectedRoom?: string }): string`.

- [ ] **Step 1: Write the failing tests:**
  - `floorplan.test.ts`: the SVG has one `<rect data-room="r…">` per room on that floor, room labels ("Kitchen",
    "Bedroom"), furniture shapes, door gaps; a 6 m × 8 m flat scales to fit a 360 px box; the selected room is
    highlighted; text is escaped (`<`, `&` in a name).
  - e2e: in the building panel each flat/house row has a "Floor plan" link; the person card's Home row has one too;
    clicking opens an overlay with the plan, floor tabs for houses, and a side list; clicking a room lists its
    belongings with owners' names; a person mention opens that person's card; Escape or ✕ closes it; a new seed
    closes it. Screenshot `floorplan.png` to the scratchpad.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement.** Plain styling consistent with the panel; the overlay sits over the map, not inside the
  narrow panel.
- [ ] **Step 4: Run** the e2e ("e2e OK"), `npx tsc --noEmit`, the full suite alone — green.
- [ ] **Step 5: Commit.**
