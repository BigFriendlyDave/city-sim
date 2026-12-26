# Street View Look Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Street view stands right on slopes and looks a little more like a real street.

**Architecture:** `src/street` decides everything as plain data (floors, steps, greenery, colours); `src/map/street3d.ts` only draws
it. Textures move to a new `src/map/textures.ts` and live in one kit per open street view, instead of being remade every step.

**Tech Stack:** TypeScript strict, Vitest, Vite, Playwright e2e, three.js (lazy chunk).

**Spec:** `docs/superpowers/specs/2026-12-25-street-look-design.md`

## Global Constraints
- Looks only: no change to `City`, `GENERATOR_VERSION` (13) or `CaseState.v` (4). Storeys, roofs and wall colours stay as they are:
  any new random choice comes from its own derived seed, never an extra draw from `lookRng`.
- `src/street`: trig only via dmath; no `Math.random`, `Date` or `process.env`; every sort a total order. Nothing's look or position
  depends on the viewpoint.
- `src/map` gets three as an argument, never as a value import. Import bans in `tests/map/imports.test.ts` stay.
- Everything still builds in Node, with no `document` (textures are null there).
- No image files. No real Glasgow names. No model identifiers in code or commits.
- Median click-to-frame within 10% of main (0e48011), same machine, runs interleaved.

## Review Focus
1. A building across a steep slope: no door under the ground, no gap under a wall. (Task 1)
2. Steps on a narrow pavement: they never reach the carriageway. (Task 1)
3. Walking 50 steps and closing: textures and geometries are freed, and their number does not grow. (Task 2)
4. A path or track through a park, and a corner plot: no tree or hedge stands on a road, path, track, pavement or door. (Task 3)
5. A station or shop front keeps its sign and doorway clear of new doors, steps and hedges. (Tasks 1, 3)

---

### Task 1: The fixes

**Files:**
- Modify: `src/street/types.ts`, `src/street/scene.ts`, `src/street/looks.ts`, `src/street/walk.ts`, `src/map/street3d.ts`,
  `src/map/streetview.ts`
- Test: `tests/street/scene.test.ts`, `tests/map/street3d.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces (produces):**
- `SceneBuilding.plinth` now means floor − base. `doors: { at: Vec2; label: string; z: number }[]`, `z` the drawn ground at the door
  (absent from `Look`, added in the scene). New `loading: boolean` (warehouses).
- `SceneBuilding.windows: { perStorey: number; spacing: number }`: metres per window on the front; 0 for blank walls.
- `SceneRoad` gains `cls: RoadClass` and `kerbZ: { left: number[]; right: number[] } | null` (drawn ground at the pavement's outer
  edge, per point; null without a pavement or on a bridge). Left is +normal, as in `ribbon`.
- `PlaceLabel` gains `path: boolean` (a footpath without a street).

- [ ] **Step 1: Write the failing tests.** Seeds 1 and 1211232 at 15000, 40 spread viewpoints each.
  - Floor = max drawn ground at the doors, raised where needed to highest corner − 2 (each within 1e-6). No door's `z` is above it.
  - Over the whole of 1211232, fewer than 1,200 doors are more than 1 m above the ground.
  - Pavement: every inner and outer vertex, and the middle of each quad, is at least 0.05 m above the drawn ground.
  - `street3d`: a warehouse's wall material has no texture and one loading door, 4 m wide or 60% of the front if less. A 24 m side on
    a building with 3 m spacing has 8 windows; a 1.5 m wall has none.
  - Steps exist exactly for doors 0.25 to 2 m up, start at the floor, end at or below the ground, and stop at the pavement's edge
    or the carriageway's if there is no room. None at a station's doorway.
  - `placeLabel` on a station path gives `path: true`; e2e: the label there reads "Footpath".
- [ ] **Step 2: Run** `npx vitest run tests/street tests/map/street3d.test.ts`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Heights come from the existing `drawnHeight`. Steps are 0.18 m high and 0.28 m deep, as wide as the
  door plus 0.4 m. Update the old test that pins the floor to the highest corner. Footpaths draw in `#b9ad94`.
- [ ] **Step 4: Run** the same tests and `npx tsc --noEmit`. Expected: PASS.
- [ ] **Step 5: Commit** `street view: doors meet the ground, pavements lie on it, warehouses have walls`.

### Task 2: Surfaces, windows, doors, road markings and sky

**Files:**
- Create: `src/map/textures.ts`, `tests/map/textures.test.ts`
- Modify: `src/map/street3d.ts`, `src/map/streetview.ts`, `src/street/looks.ts`, `src/street/types.ts`
- Test: `tests/map/street3d.test.ts`, `tests/e2e/map.e2e.mjs`

**Interfaces:**
- Consumes: Task 1's `windows.spacing`, `SceneRoad.cls`, `kerbZ`.
- Produces: `makeKit(THREE): Kit` with `dispose()`, holding every shared material and texture;
  `sceneToObject(THREE, scene, kit?)` makes and owns its own kit if none is given. `Look` gains
  `surface: 'brick' | 'stone' | 'render' | 'metal'`, `roofSurface: 'slate' | 'tile' | 'flat'` and `doorColour: string`.

- [ ] **Step 1: Write the failing tests.**
  - `surface`: tenements, villas, churches, universities and council offices stone; wall colours from `BRICK` brick; warehouses,
    industrial and depots metal; the rest render. Every existing look field is unchanged from main for all plots of seed 1.
  - `doorColour` is one of six, the same from any viewpoint; at least four of them occur on a street of 40 houses.
  - Main roads carry a centre line 0.12 m wide, 3 m on and 3 m off; no other class does. Kerbs are 0.12 m high on both sides.
  - Two scenes from one kit share materials; `kit.dispose()` frees every texture; disposing a scene leaves the kit usable.
  - e2e: after 50 steps `renderer.info.memory.textures` is no higher than after 10 (expose `info` on `__debug.streetView`).
- [ ] **Step 2: Run** `npx vitest run tests/map tests/street`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.** Textures are at most 256 px square, near white so the wall colour tints them, with mipmaps and anisotropy 4,
  and noise from `makeRng` with a fixed seed. UVs are in metres. A window wall is one texture: surface, frame, sill and glass. The sky is a
  sphere of vertex colours centred on the camera, `fog: false`, `#7fa9cf` overhead to the fog colour at the horizon.
- [ ] **Step 4: Run** the same tests, `npx tsc --noEmit`, `npm run build && npm run test:e2e`. Expected: PASS and "e2e OK".
  Measure click-to-frame over 30 steps at three busy places, against main.
- [ ] **Step 5: Commit** `street view: brick, stone, glass, kerbs, road lines and a sky`.

### Task 3: Trees, hedges and garden walls

**Files:**
- Create: `src/street/greenery.ts`, `tests/street/greenery.test.ts`
- Modify: `src/street/types.ts`, `src/street/scene.ts`, `src/map/street3d.ts`
- Test: `tests/map/street3d.test.ts`

**Interfaces:**
- Produces: `Scene.trees: { at: Vec2; z: number; height: number; tone: 0 | 1 | 2 }[]` and
  `Scene.fences: { plotId: string; kind: 'hedge' | 'wall'; pts: Vec2[]; z: number[] }[]` (one run each side of a gate).

- [ ] **Step 1: Write the failing tests.** Seeds 1 and 1211232 at 15000.
  - Trees: only in parks, cemeteries and within 8 m of a playing field's edge; at least 6 m apart; 5 to 11 m tall; at least 2 m clear
    of buildings, water, tracks, and any road or path with its pavement.
  - Fences: only for terrace, semi, detached and villa plots with at least 2.5 m between the front and the pavement; 0.4 m behind the
    pavement; a gap of 1.4 m at every door; clear of every road, track and other building by 0.3 m.
  - A tree or fence seen from two viewpoints 60 m apart is identical. At most 250 trees in a scene, the nearest kept.
  - `street3d`: trees are two instanced meshes at most per tone; hedges and walls are one merged mesh each.
- [ ] **Step 2: Run** `npx vitest run tests/street/greenery.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Trees sit on a world-aligned 9 m grid, each cell seeded by `deriveSeed(city.seed, 'tree:i:j')` for whether it
  has one (55%), where, how tall and its tone. Hedges are 1.1 m high and 0.5 m thick; walls 0.7 m and 0.25 m, one kind per street
  most of the time (80%).
- [ ] **Step 4: Run** `npx vitest run tests/street tests/map`, `npx tsc --noEmit`, `npm run build && npm run test:e2e`. Expected: PASS, "e2e OK".
  Measure click-to-frame as in Task 2.
- [ ] **Step 5: Commit** `street view: park trees, hedges and garden walls`.

After Task 3: the full suite once, before-and-after pictures of the same six places, and the whole-branch review.
