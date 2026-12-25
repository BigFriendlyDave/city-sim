# Second Station Exits Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Surface stations cut off from one side of their line get a second footpath to the streets there.

**Architecture:** `src/gen/stationexits.ts` runs last in the `entrances` stage. For each cut-off surface station it searches a
local grid round obstacles and adds one `footpath` polyline to the road graph. Map, street view and planner read the graph as now.

**Tech Stack:** TypeScript strict, Vitest, Vite, Playwright e2e, three.js.

**Spec:** `docs/superpowers/specs/2026-12-24-station-exits-design.md`

## Global Constraints
- Cut off: a street node (main, local or lane; not on a motorway) within 300 m straight, over 600 m on foot. Path at most 450 m.
- Clearance: 1.4 m from the 3 m wide path's edge to any building. Never over water, motorway (even bridged), road bridge or
  surface track, except track within 24 m of the station.
- No plot, station, subway route, tram stop or entrance changes. Surface stations only; one second exit each.
- `src/gen`, `src/transit`, `src/people`, `src/homes`, `src/street`, `src/game`: trig only via dmath; no `Math.random`, `Date` or
  `process.env`; every sort a total order. Import bans in `tests/map/imports.test.ts` stay.
- Generation at 15000 within 3% of main. No real Glasgow names. No model identifiers in code or commits.

## Review Focus
1. A new path crosses an existing street or footpath: they join at a shared node, and every `Street` still has valid edges, name
   and house numbers. (Task 1)
2. Two neighbouring cut-off stations: no doubled or overlapping paths. (Task 1)
3. A station by the map edge, between two lines, or with no route: generation never throws, and the station is as before. (Task 1)
4. Standing in street view where the new path crosses the tracks: the viewer is not stuck or under the ground. (Task 2)
5. A saved case from before: it prompts for a new case. (Task 2)

---

### Task 1: The second exits

**Files:**
- Create: `src/gen/stationexits.ts`, `tests/gen/stationexits.test.ts`
- Modify: `src/gen/city.ts` (end of `entrances`), `src/model/types.ts` (`GENERATOR_VERSION` 13), `tests/gen/city.test.ts` (pinned hashes),
  `docs/superpowers/specs/2026-12-23-station-entrances-design.md` (the "riverside footpath" sentence)

**Interfaces:**
- Produces: `buildStationExits(p: Pipeline): { railNode: number; edgeIds: number[]; to: number }[]`, and
  `Pipeline.stationExits` holding its result (for tests; not in `City`).

- [ ] **Step 1: Write the failing tests** (seeds 1, 2, 4 at 4000; 1, 2, 4, 1211232 at 15000).
  - Every exit starts at its station's `roadNode`, ends at a street node, is at most 450 m, and joined a node that was over
    600 m on foot before. At most one per station.
  - No exit comes within 1.4 m plus half its width of a building (its own station's building and gap sites excepted), or
    crosses water, a motorway, a road bridge, or surface track beyond 24 m of the station.
  - Plots, rail, subway stops and routes, and tram stops deep-equal those of a pipeline run without the exits.
  - Every live street's `edgeIds` still form its line; every edge end is a live node.
  - Culfield Station to Culfield West at 1211232 is under 300 m on foot; Kirk Station to Kirk West at seed 2 under 300 m;
    Drumlaw Station to Drumlaw at seed 1 under 500 m.
  - At least 90% of cut-off stations in the four full-size cities get an exit (log the counts).
  - Seeds 1-40 at 2000 and 3000: never throws, other than the known `rail station N has no entrance` cases on main.
- [ ] **Step 2: Run** `npx vitest run tests/gen/stationexits.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Shortest path on a 4 m grid within 360 m of the station, then straighten it where the straight
  line is also clear. Look plots, track and roads up through a spatial index, not by scanning the city.
- [ ] **Step 4: Run** `npx vitest run tests/gen tests/transit tests/engines` and `npx tsc --noEmit`. Expected: PASS after the pinned hashes are
  re-recorded, with the reason in the comment. Measure generation time at 15000, seeds 1 and 2, against main, interleaved.
- [ ] **Step 5: Commit** `gen: cut-off stations get a second way out across the line`.

### Task 2: Saves, map, street view and journeys

**Files:**
- Modify: `src/game/state.ts` (`CaseState.v` 4); `src/map/*`, `src/street/*` only if a check below fails
- Test: `tests/game/state.test.ts`, `tests/street/walk.test.ts`, `tests/transit/planner.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: `Pipeline.stationExits`; exits are ordinary `footpath` edges in `city.roads`.

- [ ] **Step 1: Write the failing or pinning tests.**
  - A v3 save loads as null.
  - A walk from Culfield Station to Culfield West Subway at 1211232 is planned at 5 minutes or less and follows the new path.
  - Street view: for every exit at 4@4000, a viewer can step the whole way along it and back, never below the ground.
- [ ] **Step 2: Run them;** fix what fails.
- [ ] **Step 3: e2e** (seed 4 at 4000): plan a journey that uses an exit and check the panel's walk. `npm run build && npm run test:e2e`: "e2e OK".
- [ ] **Step 4: Screenshots** at deviceScaleFactor 2 in the scratchpad, looked at: `exit-map.png` (Culfield, with the
  journey to Culfield West drawn) and `exit-street.png` (where the path crosses the line).
- [ ] **Step 5: Run** `npx tsc --noEmit`, then the full suite once, alone. **Commit** `game: older saves do not match the new paths`.
