# Pittsburgh Link Canal Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In Pittsburgh-like cities the canal links the two upstream rivers across the wedge between them, upstream of the city grid.

**Architecture:**
- A second canal mode in `src/gen/water/canal.ts`, `routeLinkCanal`. It reuses the contour-pound search and the curved lock flights, with a lock flight at each end: flight up from river A, pound, flight down to river B.
- `src/gen/water.ts` uses it when `courses.kind === 'pittsburgh'`. If no link is feasible it falls back to today's `routeCanal`, and logs that.
- The water graph joins both canal ends to the river chains as junctions.

**Tech Stack:** TypeScript (strict), Vitest, QuickJS cross-engine hash test.

**Spec:** `docs/superpowers/specs/2026-12-14-pittsburgh-link-canal-design.md`

## Global Constraints

- Determinism:
  - `deriveSeed`/`makeRng` only;
  - only dmath trig in `src/gen` and `src/core`;
  - total-order sorts;
  - QuickJS hash equals V8.
- `GENERATOR_VERSION = 4`.
- Glasgow-like cities are unchanged: the same `hashCity` as before for full-size seeds 1, 2 and 3.
- Time: no more than +0.5 s CPU on any full-size Pittsburgh-like seed. Measure as the median of 3, interleaved against `feature/river-any-angle`.
- Canal width is 15–20 m (18 as now). Curve radius ≥ 0.95 × `CANAL_MIN_RADIUS` × k. `selfClear` holds with `CANAL_SELF_GAP`.
- The link is at least 1.5 km × k long.
- Both ends lie within 50 m of a river centreline: one on `'river'` above `splitS` (river A), the other on `'river-b'`.
- Except within 300 m of its two ends, the whole canal is in region 0 and outside both river polygons.
- No aqueducts and no tunnels.
- Docks are unchanged.
- Tune global constants only, never individual seeds.
- The Pittsburgh-like seeds at full size in 1–48 are 8, 12, 14, 19, 21, 23, 25, 28, 31, 38, 44 and 45.

## Review Focus

1. **Small maps** (sizes 4000 and 6000, Pittsburgh-like seeds 8, 12, 14, 19, 21 and 23): water generation must not throw. A small map may end with no link, a contour canal or no canal at all. Task 1 adds this test.
2. **A tributary in the wedge**: the link keeps clear of every tributary course, using the same corridor as the Glasgow-like canal (`CANAL_TRIB_GAP`). The existing tributary-vs-canal test (`tests/gen/water.test.ts`, "tributaries") must run on Pittsburgh-like seeds too. Task 1 checks that it does.
3. **Ends at or below the confluence**: an end on `'river'` at or below `splitS` would put the canal on the joined river. Task 1 asserts that the end's chainage on `'river'` is below `splitS - 1000 × k`.
4. **Locks at an end**: a link climbs at one end and falls at the other. The lock nearest each end must stand at least `MIN_LOCK_DROP` above that end's river, not only the last one. Task 2 tests both ends.
5. **Roads and rail across the link**: the link cuts the wedge, so the roads that reach its far side must bridge it. A road network that splits in two, or a rail line that ends at the canal, is the failure. Task 3 runs the full suite with its road and rail connectivity tests, and adds an assertion that the road graph is connected on seed 8.

---

### Task 1: Route the link canal

**Files:**
- Modify: `src/gen/water/canal.ts`, `src/gen/water.ts`
- Test: `tests/gen/water.test.ts`

**Interfaces:**
- Consumes: `RiverContext`, `CanalAvoid`, `CanalRoute`, `routeCurved`, `selfClear`, `heightAt` (all existing).
- Produces:
  - `export interface LinkEnds { a: Vec2[]; b: Vec2[]; splitS: number }`: river A's centreline (the `'river'` body), river B's centreline, and the chainage on A of the confluence.
  - `export function routeLinkCanal(t: Terrain, ctx: RiverContext, ends: LinkEnds, avoid: CanalAvoid[]): LinkRoute | null`.
  - `export interface LinkRoute extends CanalRoute { aIdx: number; bIdx: number }`:
    - `pts` runs from the vertex `a[aIdx]` to the vertex `b[bIdx]`;
    - `aIdx` and `bIdx` are vertex indices into `ends.a` and `ends.b`.
  - `CanalRoute.pound` gains `start: number`, the chainage along `pts` where the pound begins. It is 0 for a Glasgow-like canal, and the existing tests read pound points from `pts[start]` onwards.
  - `Water.canalLink?: { aIdx: number; bIdx: number }` is present only when the canal is a link.

- [ ] **Step 1: Write the failing tests** in `tests/gen/water.test.ts`.

  Add a new describe, `'Pittsburgh-like link canal (full size)'`. It uses `PITTSBURGH = [8, 12, 14, 19, 21, 23, 25, 28, 31, 38, 44, 45]`. For each seed, `w = cityWater(seed, SIZE).w` and `canal = w.bodies.find(b => b.kind === 'canal')`.

  - A single test, `'links the two upstream rivers on at least 10 of 12'`. It counts the seeds where `w.canalLink` is defined and expects the count to be ≥ 10. The failure message lists the seeds that have no link.
  - Per linked seed, `it('seed N: link geometry')`:
    - `projectToPolyline(river.centreline, cl[0]).dist ≤ 50`, and its `.s ≤ river.splitS! - 1000`;
    - `projectToPolyline(riverB.centreline, cl[last]).dist ≤ 50`;
    - `polylineLength(cl) ≥ 1500`;
    - every vertex more than 300 m from both ends has `w.region(p) === 0` and lies outside both river polygons;
    - `minRadius(cl) ≥ 0.95 * CANAL_MIN_RADIUS` and `selfClear(cl, 70)`;
    - every vertex is at least `gridHalf(SIZE).r + 400` from `t.courses.anchor`;
    - the pound holds its band: every vertex from chainage `pound.start` to `pound.start + pound.length` is within `pound.band + 0.05` of the height at `pound.start`, and `pound.band ≤ CANAL_CONTOUR_TOL * 3`;
    - the canal touches no tributary polygon (`lineTouches`, as in the tributaries test).
  - `'small Pittsburgh-like maps do not throw'`: for sizes 4000 and 6000 and seeds 8, 12, 14, 19, 21 and 23, `generateWater` returns.

  In `'tributaries, canal and docks in river terms (full size, seeds 1-24)'`, wrap the canal block (from `const canal =` to the `canalPound!.band` check) in `if (!w.canalLink)`. A linked canal is checked by the new describe. The docks block stays for every seed.

  In `'canal curves along the hillside'`, read the level at the pound's start (`pound.start`) rather than at `canal[0]`. The 8 cases are all Glasgow-like, so `start` is 0 and nothing else changes.

- [ ] **Step 2: Run them.**

  Run: `npx vitest run tests/gen/water.test.ts -t "link canal"`

  Expect FAIL: `canalLink` is undefined on every seed.

- [ ] **Step 3: Implement `routeLinkCanal`.**

  Constants, each with a doc comment, in `canal.ts`:
  - `LINK_END_S: [number, number] = [2000, 5000]`: chainage above the confluence on each river, × k. Measured: at 2–5 km the wedge is 1.8–5 km across and clear of the grid.
  - `LINK_END_REACH = 1200`: a pound end cell lies within this distance (× k) of its own river's window, and twice as far from the other river.
  - `LINK_MIN_LENGTH = 1500` (× k).
  - `LINK_GRID_CLEAR = 400` (× k): the clearance beyond `gridHalf(size).r` round `courses.anchor`.

  Algorithm, written as functions shared with `routeCanalOn`. Factor them out of it rather than copying; Glasgow-like output must stay identical.
  - **Land:**
    - region-0 cells on the `GRID` lattice;
    - inside `CANAL_LAND_LADDER[0].margin` of the map edge (falling back to `[1]`, as now);
    - not `blocked` (the tributary corridors);
    - at least `gridHalf(size).r + LINK_GRID_CLEAR × k` from the anchor.
  - **Start and goal cells:** a start cell is within `LINK_END_REACH × k` of A's window (vertices of `a` with chainage `splitS - LINK_END_S[1]·k .. splitS - LINK_END_S[0]·k`) and at least twice as far from `b`. Goal cells are the mirror, on B's window, measured from B's end (its confluence end).
  - **Levels and bands:** as in `routeCanalOn`: `CANAL_LEVEL_OFFSETS` about the land's median, then `CANAL_BAND_LADDER`, tolerance first. The pound at a level runs round the spur's nose on that contour. The grid clearance keeps the nose upstream of the city.
  - **Flights:**
    - Flight down to B: `routeCurved` from the pound's end to the B window vertex nearest it.
    - Flight up from A: route from the pound's start, with its reversed heading, to the A window vertex nearest it, then reverse the result.
    - Both use the existing flight cost. The "region === bank" check reads region 0, and the arrival radius (`CANAL_ARRIVAL`) is round that flight's own end.
  - **Pick:** among clean routes (`selfClear`, length ≥ `LINK_MIN_LENGTH × k`), take the median by length, as `routeCanalOn` does. There is no straight-flight fallback for links: return `null`.

  In `water.ts`, when `courses.kind === 'pittsburgh'` and river-b exists:
  - the `ends` are `riverPts`, river-b's centreline (after it is carried to the main river) and `joinOnMain.s`;
  - call `routeLinkCanal(t, ctx, ends, allTributaryCourses)`;
  - on `null`, `console.warn('canal: no link, contour canal kept', seed)` and run today's junction and `routeCanal` path;
  - set `canalLink` from the route's indices.

  The water graph is Task 2. For now, a link canal's chain must still be added without throwing: end it on the junction node of `riverPts[aIdx]` the way the Glasgow canal ends on `jIdx`. Task 2 replaces this.

- [ ] **Step 4: Run them.**

  Run: `npx vitest run tests/gen/water.test.ts`

  Expect PASS: the link on at least 10 of 12 seeds, and every other water test as before.

- [ ] **Step 5: Check that Glasgow-like cities are unchanged.**

  Run `hashCity` for full-size seeds 1, 2 and 3 on this branch and on `feature/river-any-angle`, using a scratch script in the scratchpad. They must be equal.

- [ ] **Step 6: Commit.** `feat: Pittsburgh-like link canal across the wedge`

### Task 2: Join the link canal to both rivers in the water graph

**Files:**
- Modify: `src/gen/water.ts`
- Test: `tests/gen/water.test.ts`

**Interfaces:**
- Consumes: `Water.canalLink` and `LinkRoute` from Task 1.
- Produces: a canal chain whose first node is a `'junction'` on river A's chain and whose last node is a `'junction'` on river-b's chain.

- [ ] **Step 1: Write the failing test**, `'Pittsburgh-like link canal: graph'`, for each linked seed of the 12.
  - The canal chain's two end nodes have `kind === 'junction'`.
  - Each end node is also on a `'river'` edge: one on the main river's chain, the other on river-b's.
  - The whole graph is connected. Reuse the BFS in `check()`.
  - Lock levels:
    - walking the canal from each end, the level between consecutive locks never varies by more than 8 m;
    - the lock nearest each end stands at least `MIN_LOCK_DROP` (4 m) above that end's height.

- [ ] **Step 2: Run it.** Expect FAIL: the first canal node is an `'end'`.

- [ ] **Step 3: Implement it.**
  - Add a `'junction'` mark at `riverPts[aIdx]` to the river chain's marks.
  - Add a `'junction'` mark at river-b's `bIdx` vertex to river-b's chain marks.
  - Start the canal marks with the A junction's id and end them with the B junction's id.
  - Lock placement: keep the current walk. Apply the existing "last lock at least `MIN_LOCK_DROP` above the river" fix-up to the first lock as well, mirrored, when the canal is a link.
  - Glasgow-like canals keep their `'end'` node at the top.

- [ ] **Step 4: Run** `npx vitest run tests/gen/water.test.ts`. Expect PASS.

- [ ] **Step 5: Commit.** `feat: link canal joins both rivers in the water graph`

### Task 3: City, version 4, calibration and screenshot

**Files:**
- Modify: `src/model/types.ts`, `tests/gen/city.test.ts`, `tests/gen/water.test.ts`, `tests/gen/roads.test.ts` (or whichever file holds the road-connectivity test), `docs/screenshots/rivers-pittsburgh.png`.
- Any fixture that names a Pittsburgh-like seed and breaks: move it to another seed with a comment, as Task 8 of the rivers plan did.

**Interfaces:**
- Consumes: Tasks 1–2.
- Produces: `GENERATOR_VERSION = 4`.

- [ ] **Step 1: Write the failing tests.**
  - `city.test.ts`: `'generator version is 4'`.
  - `water.test.ts`, `'Pittsburgh-like link canal clears the built grid'`: for each linked seed of the 12, `runPipeline(seed, { until: 'centre' })`. No canal vertex lies inside `p.gridPolygon` (`pointInPolygon`).
  - Road connectivity on full-size seed 8: every road-graph node is reachable from node 0. Add this to the existing connectivity test's seed list if it has one.

- [ ] **Step 2: Run them.** Expect FAIL on the version. The grid test should already pass; if it fails, raise `LINK_GRID_CLEAR`.

- [ ] **Step 3: Implement.**
  - Bump the version.
  - Run the full suite:
    ```
    timeout 1500 npx vitest run --reporter=json --outputFile=<scratchpad>/t3.json
    ```
  - Compare its failures with a run on `feature/river-any-angle`.
  - Fix new failures with global constants only, or by moving a fixture off a Pittsburgh-like seed, with a comment.
  - Measure time for full-size Pittsburgh-like seeds 8, 19 and 25: CPU median of 3, interleaved against `feature/river-any-angle`. Each must be within +0.5 s.
  - Retake `docs/screenshots/rivers-pittsburgh.png` (seed 8, full size, `cam.fit()`, viewport 1280×1000, deviceScaleFactor 2). Look at it and confirm in the report:
    - the canal links the two upstream rivers;
    - it is upstream of the grid;
    - locks sit at both ends.

- [ ] **Step 4: Run** `npm test && npx tsc --noEmit && npm run test:e2e`.
  - Expect PASS, with QuickJS equal to V8.
  - Restore `docs/screenshots/seed7.png` if e2e rewrites it.

- [ ] **Step 5: Commit.** `feat: link canal calibration, generator version 4, screenshot`
