# Pittsburgh connector square rule: design

Short design (a small change). Approved in conversation on 2026-12-15.

## Intent

The rail connector, the unlined link between a terminus-0 trunk and a terminus-1 trunk, must cross every river
square-on. A rail bridge should never run along a river. Today the rule holds only on the main river (`'river'`).
On a Pittsburgh-like city, the connector can cross the second river (`'river-b'`) at any angle.

## Findings (12 full-size Pittsburgh seeds: 8 12 14 19 21 23 25 28 31 38 44 45)

- The routing rule (`RouteOpts.square` in `src/gen/rail/cost.ts`) projects each wet step onto `water.frame` only.
  That is the main river's frame. Over `'river-b'` nothing is checked.
- The connector crosses `'river-b'` on seeds 8, 21 and 38. The main bridges are at 74°, 83° and 68° to it, which
  passes, but only by luck.
- Seed 21 has a 44 m connector bridge that skims the `'river-b'` bank at 2°, 51 m from its centreline, just
  before the square crossing.
- `checkConnectorSquare` in `tests/gen/rail.test.ts` measures angles against the `'river'` centreline only. It
  keeps only bridges whose ends fall on different `side()`s, so it can't see that skim.

## Goals

- Every connector step over river water is >= `SQUARE_SIN` (62°) to the nearer main river's frame.
- The test checks every connector bridge over river water against the nearer of `'river'` and `'river-b'`, and
  requires >= 60°.

## Non-goals and anti-goals

- No change to Glasgow-like cities, which have no `'river-b'`. Their hashes must stay identical.
- No change to trunk lines, the low-level line, or the 62° threshold.
- The connector must not fail to route on any seed where it routes today.

## Approaches

1. **Chosen: a frame per main river.** Water also exposes `frameB?: RiverFrame` for `'river-b'`, built with
   `makeRiverFrame` from its centreline. The square check projects a wet step onto each frame. It takes the frame
   with the smaller |d|, if that is within that river's reach (half its widest width plus `START_DRY`), and
   requires square-on to that frame's tangent. Frame projection is cheap, so the hot routing loop is unaffected.
2. **Rejected: the nearest centreline segment per step.** It gives the same answer, but it searches the
   centreline on every wet step and slows routing.

Near the confluence, the `'river-b'` polyline runs on to the join point on `'river'`, so both frames are in
reach there. Taking the nearer river is the sensible rule.

## Decided

- Approach 1.
- The test covers every unlined bridge with river water under or within half a width of it, including bank skims.
  Canal and tributary bridges are excluded by distance to the main rivers' centrelines.
- `GENERATOR_VERSION` goes to 5 only if any city's output changes. Version 4 exists only on this branch, but it
  may be published, so the bump is the safe call.

## Left to the builder

- The exact field name and where reach is computed (in `routeRail`, beside today's `riverReach`).
- Which test seeds exercise it: at least 21, plus 8 and 38.
- Timing check: no seed's connector routing gets noticeably slower.
