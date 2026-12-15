# Pittsburgh Connector Square Rule Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the rail connector cross `'river-b'` square-on, not only `'river'`.

**Architecture:** The water stage exposes a second `RiverFrame` for `'river-b'`. The connector's square check in
`routeRail` uses whichever main river's frame is nearer to the step, if that river is within reach. The test's
connector check measures every connector bridge against the nearer main river.

**Tech Stack:** TypeScript (strict), Vitest, QuickJS cross-engine hash test.

**Spec:** `docs/superpowers/specs/2026-12-15-pittsburgh-connector-square-design.md`

## Global Constraints

- Threshold unchanged: `SQUARE_SIN = 0.883` (62°) in routing; the test requires >= 60°.
- Glasgow-like cities (no `'river-b'`) are byte-identical. The hashes, with `version` normalised to 3:
  1@15000:355095376, 2@15000:2367086217, 3@15000:458588980, 1@4000:307040553.
- Determinism: dmath trig only, no `Math.sin`/`Math.cos` in `src/`, total-order sorts.
- `GENERATOR_VERSION` goes 4 -> 5 only if any city's output changes.
- Commits end with the session's Co-Authored-By and Claude-Session lines. No model IDs in commits or files.

## Review Focus

1. **The confluence.** The `'river-b'` polyline runs on to its join point on `'river'`, so both frames are in
   reach there. The nearer river must win, and a step on the main river must not be judged against river-b's
   tangent. Pinned by the Task 1 test on seed 8, whose crossing lies near the wedge.
2. **A connector that no longer routes.** The stricter rule might leave a seed with no connector. Every one of
   the 12 full-size Pittsburgh seeds must still get a connector (Task 1, Step 1, second test).
3. **Past the ends of river-b.** `project()` beyond the upstream map-edge end can return a small |d| far from
   the water. The check is gated on `wet > 0`, so only steps over water are judged. No new test is needed.
4. **Canal and tributary bridges.** These must not be judged by the test as river crossings. The test keeps
   only bridges within the half width plus 20 m of a main river's centreline.
5. **Small maps (k < 1) with river-b.** These take the same rule. The existing size-6000 and 4000 rail tests
   cover them for connectedness.

---

### Task 1: Square rule over both rivers

**Files:**
- Modify: `src/gen/water.ts`: `Water.frameB?: RiverFrame`, built from the `'river-b'` centreline.
- Modify: `src/gen/rail/cost.ts`: the `o.square` block in `routeRail`.
- Test: `tests/gen/rail.test.ts`

**Interfaces:**
- Produces: `Water.frameB?: RiverFrame`, the frame of the `'river-b'` body's actual centreline. It is undefined
  when there is no river-b. Build it with `makeRiverFrame(bPts, courses.cityNormalSign)`; the sign is unused by
  the rule.

- [ ] **Step 1: Write the failing tests**

  1. Generalise `checkConnectorSquare(b)`:
     - Take every unlined bridge edge (`lineIds.length === 0 && e.bridge`), dropping the `side()` filter.
     - Find its nearest main river by the distance from the edge midpoint to the `'river'` and `'river-b'`
       centrelines.
     - Keep the edge if that distance is <= the half width there + 20 m.
     - Require sin >= sin 60° to that river's local tangent.
     - Keep `expect(free.length).toBeGreaterThan(0)`, where `free` is the kept set.
     - Keep the `side()` check on the connector's ends.
  2. Add, under `describe('rail follows the river')`:

```ts
it('Pittsburgh-like seeds 8, 21, 38: the connector crosses both rivers square-on', () => {
  for (const seed of [8, 21, 38]) checkConnectorSquare(build(seed, 15000));
}, 240000);
it('every full-size Pittsburgh-like seed in 1-48 still gets a connector', () => {
  for (const seed of [8, 12, 14, 19, 21, 23, 25, 28, 31, 38, 44, 45]) checkConnector(build(seed, 15000));
}, 900000);
```

- [ ] **Step 2: Run, expect the first to fail on seed 21**

  Run: `npx vitest run tests/gen/rail.test.ts -t "Pittsburgh-like seeds 8, 21, 38"`

  Expected: FAIL, with `connector bridge <id> angle` about 0.03 on seed 21 (the 2° bank skim).

- [ ] **Step 3: Implement**
  - `water.ts`: build `frameB` beside `frame` and return it.
  - `cost.ts`: compute the reach once per river (`max(width) / 2 + START_DRY`), as `riverReach` is now. In the
    square block, project the step's midpoint on `water.frame` and, if present, `water.frameB`. Take the one with
    the smaller |d| among those within their reach, and apply the existing tangent test to it.
  - Keep the Glasgow path the same arithmetic, so its hashes don't move.

- [ ] **Step 4: Run the rail tests**

  Run: `npx vitest run tests/gen/rail.test.ts`

  Expected: all pass, including both new tests.

- [ ] **Step 5: Commit**

  Commit `src/gen/water.ts`, `src/gen/rail/cost.ts` and `tests/gen/rail.test.ts` with the message
  "Rail: connector square-on over river-b too".

### Task 2: Version, hashes, timing, full suite

**Files:**
- Modify (only if output changed): `src/model/types.ts` (`GENERATOR_VERSION = 5`) and `tests/gen/city.test.ts`
  (expects 5).

- [ ] **Step 1: Glasgow hashes**

  Run the scratch `hashv.ts` on 1/2/3@15000 and 1@4000.

  Expected: the four hashes in Global Constraints.

- [ ] **Step 2: Pittsburgh hashes**

  Hash the 12 Pittsburgh seeds before (at `6717324`) and after.

  If any differ, bump the version to 5 and update the city test.

- [ ] **Step 3: Timing**

  Take the median of 3 CPU runs on seeds 8, 21 and 38, new against base.

  Report it. Expected: within about 5%.

- [ ] **Step 4: Full suite, tsc and QuickJS**

  Run: `npx tsc --noEmit`

  Run: `timeout 1500 npx vitest run --reporter=json --outputFile=<scratchpad>/x.json`

  Expected: all pass, including `tests/engines/quickjs.test.ts`.

- [ ] **Step 5: Commit and push**

  Commit (if anything changed) with the message "Generator version 5: connector square over river-b".

  Push with `git -c push.negotiate=true push -q origin feature/river-any-angle`.
