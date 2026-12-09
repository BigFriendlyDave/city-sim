# River at any angle — design

## Intent

Today every city's river runs east → west across the map, with the city
centre on the north bank. The user wants the river to cross the map at any
angle, "like the Clyde" (which runs roughly WNW–ESE through Glasgow, not
along a compass line), so cities don't all look the same way round. The
user left timing to Claude.

## Goals

- The valley and main river cross the map along a seeded bearing: any
  angle, including diagonals, in either flow direction.
- The city centre sits on a seeded bank ("the city bank"), not always the
  north one.
- Everything built around the river (centre grid, tributaries, canal,
  docks, rail termini and trunks, low-level tunnels, motorways, bridges,
  parks, labels) follows the turned river and keeps every stage-1 rule
  (radii, station counts, connectivity, bridges square-on, grid dry,
  plots/residents calibration, determinism, QuickJS/V8 equality).

## Non-goals

- Rotating the finished map as an image (rejected: it only gives eight
  orientations and never a diagonal river).
- Rivers that bend through a large angle across the map, or enter and
  leave on adjacent edges. The axis is a gently wobbling straight line
  through the middle; the meanders supply the curves.
- Any change to the transport-layer plan (stage 2) beyond starting from
  the new geography.

## Anti-goals

- A diagonal river that leaves the city centre squeezed into a map corner,
  or cuts off most of the map from the centre.
- A slower generator: the stage-1 time budget is nearly spent (full-size
  city 8.4–9.9 s). This change must add no more than ~0.5 s.

## Approaches considered

1. **Rotate or mirror the finished map** — eight orientations, exact on a
   square map, cheap. Rejected: never diagonal; the user asked for any
   angle like the Clyde.
2. **Generate in a rotated frame** (chosen) — pick a valley bearing θ per
   seed; express the valley axis, terrain valley floor and centre
   placement in the axis frame (u along the flow, v across). Most later
   stages already ask `water.side(p)` / `riverDist(p)` rather than compass
   directions (Task 1 of stage 1 made that change), so the work is
   concentrated in terrain, water axis, centre placement and the places
   that still use compass bearings (tributary bearings, rail termini and
   trunk fans, motorway inner sides).

## Design

- **Bearing.** θ is drawn uniformly from [0°, 180°) with a seeded flow
  direction (so effective flow bearing covers 0–360°). The axis line passes
  within 10% × size of the map centre. Its existing gentle wobble is kept,
  measured perpendicular to the axis.
- **Axis frame helper** (new, src/gen/axisframe.ts or beside riverside.ts):
  `toAxis(p) → {u, v}` and `fromAxis(u, v) → p`, plus the axis line's
  entry/exit points clipped to the map square. Terrain, water and centre
  use it instead of `x`/`y`.
- **Terrain.** The valley floor (`FLOOR_HALF_WIDTH` 950 m, ramp) is a band
  around the axis line in the axis frame. Drumlin orientation stays
  geographic (glacial, independent of the river).
- **Water.** The main river's axis is sampled along u from map edge to map
  edge (a diagonal river is up to √2 × size long; meander jitter,
  sinuosity and width profiles are per metre of axis so they carry over).
  Canal, docks and tributaries are placed relative to the axis frame and
  the city bank: the Kelvin-like tributary joins from the city bank
  upstream of the centre; the Cart-like one from the far bank downstream.
- **City bank.** `side(p) === 1` keeps meaning "the centre's bank" (today
  this is north). Which geographic side that is becomes a seeded choice.
  `riverYAt` is replaced in centre.ts by an axis-frame search.
- **Centre.** Searched along the axis near the map middle, offset 780–980 m
  × k onto the city bank; the grid angle follows the local river bearing
  ± 5° as now.
- **Compass-based placement becomes axis-relative.** Rail termini: one on
  each bank as now. Trunk fans, branch bearings, tributary bearings and
  motorway inner-side / spur bearing rules are measured relative to θ (or
  to the grid axes, where they already are). Spur directions must still
  spread round the compass across seeds.
- **Version.** Output changes, so `GENERATOR_VERSION = 3` (stage 2 moves
  to 4).

## Constraints

- All stage-1 rules and rulings stand (see the stage-1 plan and PR #2).
- Determinism rules unchanged (dmath only in src/core and src/gen,
  total-order sorts, seeded RNG, QuickJS/V8 equality).
- Small sizes (3000/4000/6000) must not throw and keep their current
  guarantees.
- Calibration: full-size seeds 1–6 keep plots ≥150k and residents
  650k–800k.

## Acceptance

- Across full-size seeds 1–12 the valley bearings (mod 180°) fall in at
  least 3 of 4 45° sectors, and the city bank is not always the same
  geographic side.
- All existing stage-1 tests pass (many were written assuming north/south
  or east/west and will need re-expressing in the axis frame; each
  re-expression is listed in the task report).
- Full-size time within +0.5 s of the stage-1 figures.
- Screenshots of three seeds with clearly different river bearings,
  including one diagonal.

## Claude's calls (user can override)

- Timing: built on its own branch from `feature/water-and-transport`,
  after the stage-1 PR, and before stage 2 (the transport layer depends on
  the geography). Its own PR.
- Uniform bearing over all angles; axis within 10% × size of the centre.
- City bank seeded 50/50.
- Drumlins stay geographic.

- **Handedness:** flow direction and city bank are independent, so
  mirror-image cities occur. The axis frame is (u = downstream,
  v = towards the city bank) and may be left- or right-handed. Every
  relative rule (tributary mouth turned towards a bank, Kelvin upstream
  on the city bank, Cart downstream on the far bank, terminus roles,
  motorway sides) is written in (u, v), so mirroring needs no separate
  code path. Tests cover both handednesses.
- **Mapping old rules:** distances given in metres (× k) stay metres,
  measured along u from the centre or across v from the axis. Rules given
  as map fractions (the docks window, width profile keyed to x/size)
  become fractions of the clipped axis length. "West" means downstream,
  "north" means the city bank. Re-check calibration after the mapping.
- **Small sizes:** the same bearing draw at every size. Where a feature has
  no feasible placement on a small map, the existing small-size fallbacks
  apply (fewer tributaries or docks, relaxed rail rules); generation must
  never throw, rail stays connected, and sizes ≥6000 keep ≥1 low-level
  line.
- **Time budget:** median of 3 per seed for full-size seeds 1–3, against
  the stage-1 branch on the same machine, interleaved. Each seed is
  allowed +0.5 s at most. Budget for the longer diagonal river from the
  start (raster and canal grid work scales with river length).
- **Spur spread:** keep the stage-1 test (spur bearings across full-size
  seeds 1–6 cover ≥6 of 8 compass sectors).
- **Calibration failures:** retune global constants (terrace band,
  levers). Never re-seed or special-case individual seeds.

## Left to the builder

- Exact clipping of the axis at the map square and how the source end of
  a diagonal river is treated near a corner.
- Whether tributary and terminus bearing ranges need retuning once the
  frame turns.
