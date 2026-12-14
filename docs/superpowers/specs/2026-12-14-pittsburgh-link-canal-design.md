# Pittsburgh-like cities: a link canal across the wedge

Short design, approved 2026-12-14. Follow-up deferred from Task 5 of
`docs/superpowers/plans/2026-12-10-rivers-follow-the-land.md`.

## Intent

Pittsburgh-like cities should have a canal that looks deliberate, not
stunted. Today their canal uses the Glasgow rule (climb from the joined
river onto the city bank and follow a contour), but the city bank is the
wedge between the two upstream rivers, so the pound runs into a river
after a few km. Across full-size seeds 1–48 the 12 Pittsburgh-like
cities get 0.8–8.1 km; only seed 19 reaches 8 km. No test notices: the
8 km check runs only on seed 1 (Glasgow-like).

The real Pittsburgh's Main Line Canal was a short link: in over the
Allegheny by aqueduct and under the city to the Monongahela. A link
canal fits the wedge instead of fighting it.

## Goals

- In a Pittsburgh-like city the canal links the two upstream rivers
  across the wedge (region 0): it leaves one, climbs by locks to a
  short pound across the land, and drops by locks into the other. Both
  ends are on a river.
- It crosses the wedge upstream of the centre, clear of the city grid.
- Length at least 1.5 km × k. The 8 km rule does not apply.
- Tested at full size on the 12 Pittsburgh-like seeds in 1–48: a link
  canal on at least 10, both ends within 50 m of a different upstream
  river, the whole canal in region 0 apart from where it meets the
  rivers.

## Non-goals

- Glasgow-like canals and all docks are unchanged.
- No aqueducts over a river; no tunnels.
- No new rules for small maps: below full size the existing small-map
  behaviour (possibly no canal) stands.

## Anti-goals

- A canal that cuts through the centre grid or runs along a river bank
  for most of its length.
- Retuning river shapes, the centre or anything else that changes
  Glasgow-like cities.

## Constraints

- Determinism rules as elsewhere (`deriveSeed`/`makeRng`, dmath trig,
  total-order sorts); QuickJS hash equals V8.
- Generator version: this changes Pittsburgh-like cities, so it bumps
  `GENERATOR_VERSION` to 4.
- Time: no more than +0.5 s CPU on any full-size Pittsburgh-like seed;
  Glasgow-like seeds unchanged.
- Existing canal invariants hold where they make sense: width 15–20 m,
  curve radius, self-clearance, pound within its contour band, locks
  only where it climbs or falls.

## Approaches

1. **Link canal across the wedge (picked).** Fits the land the city
   actually has; short by design; matches the real Pittsburgh. Needs a
   second canal mode with its own endpoints and tests.
2. **Long canal leaving the wedge.** Keep the 8 km rule by letting the
   pound run onto another bank. Breaks "the canal is on the city bank"
   and would need aqueducts or a route round a confluence; heavy and
   unlike the real place.
3. **Keep the contour canal and set a floor** (say ≥ 3 km), tuning the
   search. Least work, but the canal still dead-ends at a river bank and
   reads as stunted; tuning the search moves Glasgow-like canals too.

## Decided

- Approach 1. Fallback: if a wedge has no feasible link (too narrow or
  too steep), the city keeps today's contour canal, and that is logged.
- Docks and Glasgow-like canals as now.

## Left to the builder

- How the link's ends are chosen along each upstream river (chainage
  window above the confluence, spacing from the centre and grid).
- Pound level and band: reuse the contour search (`CANAL_CONTOUR_TOL`,
  band ladder) between the two ends.
- How the canal is represented to roads, rail, names and labels if
  anything assumes it ends at the joined river (e.g. the canal's
  junction, the water graph, canal naming, transfers).
