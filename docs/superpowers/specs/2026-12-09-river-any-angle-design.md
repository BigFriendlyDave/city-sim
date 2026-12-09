# Rivers that follow the land — design

## Intent

Today every city's river runs east → west across the map along a line
chosen first, with a flat valley pressed into the terrain around it, and
the city centre always on the north bank. The user wants rivers that:

- cross the map from any side to any other side ("like the Clyde", not
  along a compass line);
- follow the lowest ground, as real rivers do, and meander where the land
  is flat;
- come with tributaries like the Kelvin, and sometimes a more extreme
  layout like Pittsburgh, where two big rivers meet at the city and leave
  as one.

The map stays a 15 km square: the user asked, and nothing here needs it
larger or a different shape. The user chose the approach (valleys first,
rivers find the floor) and left timing to Claude.

## Goals

- **Entry and exit:** the main river enters on any side of the square and
  leaves by any other side. Seen from the middle of the map, entry and exit
  are at least 90° apart, so a river never just clips a corner. Opposite
  sides give a broadly straight course; adjacent sides give one big bend.
- **City on the river:** the river's course always passes reasonably close
  to the middle of the map, and the city centre sits on it.
- **Rivers follow the land:** valleys are cut into the terrain first; each
  river then follows the lowest path along its valley floor. It meanders
  strongly where the floor is flat and runs straighter where it falls
  faster.
- **River system types, seeded per city:**
  - **Glasgow-like (about 3 in 4 cities):** one main river with smaller
    tributaries (a Kelvin-like one on the city bank, a Cart-like one on
    the far bank), each in its own valley, joining the main valley.
  - **Pittsburgh-like (about 1 in 4):** two rivers of similar size meet
    near the middle of the map and leave as one; the city centre sits on
    or by the point between them. Smaller tributaries may still join.
- **City bank:** seeded; mirror-image cities occur.
- Everything built around the rivers (centre grid, canal, docks, rail
  termini, trunks and tunnels, motorways, bridges, parks, labels, search)
  follows the local river direction and keeps every stage-1 rule.

## Non-goals

- Free hydrology (generating land and letting water collect wherever it
  will). Rejected: no guarantee the river passes the city, exits are
  uncontrolled, calibration becomes a lottery, and pits need filling.
- Rotating or mirroring the finished map as an image.
- Any change to the stage-2 transport plan beyond starting from the new
  geography.

## Anti-goals

- A river that runs along the map edge, or a city centre squeezed into a
  corner or cut off from most of the map.
- A river that visibly runs uphill, or a tributary that joins against the
  flow.
- A slower generator: the stage-1 budget is nearly spent (full-size city
  8.4–9.9 s). This change may add at most +0.5 s per seed.

## Approaches considered

1. **Valleys first, rivers find the floor (chosen).** Seeded layout:
   entry/exit points, a smooth course through near the middle, tributary
   and confluence positions. Carve valley profiles into the terrain along
   those courses. Route each river along its valley floor by least height
   (the existing curved-path router or a valley-floor search), adding
   meanders scaled by how flat the floor is. Controllable, natural-looking,
   city always on its river.
2. **Free hydrology.** Rejected (see Non-goals).
3. **Straight valley at any angle** (the first version of this design).
   Superseded: the user wants entry and exit on any sides, bends, and
   rivers led by the land.

## Design

- **Course layout.** Pick the entry side and exit side so that, seen from
  the map middle, they are ≥90° apart. Pick points on those sides, at
  least ~15% × size from a corner. The main course is a smooth curve
  (e.g. a spline through the entry, a point within ~15% × size of the map
  middle, and the exit). Pittsburgh-like: two upstream courses from two
  sides meet at a confluence near the middle; one downstream course leaves
  by a third side; all three pairwise ≥90° apart round the middle where
  geometry allows.
- **Valley carving.** Terrain gets a valley profile along each course: a
  floor (width scaled with the river's size, the main valley keeping
  roughly the current 950 m half-width) falling gently downstream, rising
  sides blending into the existing rolling relief and drumlins. Tributary
  valleys are narrower and meet the main valley floor at the confluence
  height (no hanging valleys). Floors fall monotonically downstream.
- **Rivers follow the floor.** Each river is routed along its valley's
  lowest ground. Meander amplitude and sinuosity scale with local floor
  flatness: wide flat stretches get the full irregular meanders from stage
  1 (per-bend variation, skew, straight reaches); steeper stretches are
  straighter. Rivers never cross their valley sides and never run uphill.
- **Bank and frame.** `water.side(p) === 1` keeps meaning "the city's
  bank" (for Pittsburgh-like, the bank/point holding the centre). Local
  river direction (downstream tangent) and across-river normal replace
  compass directions everywhere a rule was written as west/north/east/
  south. Distances given in metres (× k) stay metres; rules given as map
  fractions become fractions of river length.
- **Centre.** Searched along the main river (Pittsburgh-like: around the
  confluence) near the map middle, on the city bank, dry, 780–980 m × k
  off the river as now; the grid angle follows the local river bearing
  ± 5°.
- **Canal and docks.** The canal still follows a contour on the city bank;
  docks on the downstream stretch below the centre.
- **Rail and motorways.** Termini: one on each side of the main river
  (Pittsburgh-like: on two of the three land wedges). Trunk fans, branch
  bearings and motorway inner sides/spur rules are measured relative to
  the grid and local river direction. Bridges stay square-on.
- **Names.** Every river and tributary is named; Pittsburgh-like cities
  name both upstream rivers and the joined river (which may reuse one
  upstream name, as the Ohio doesn't but many real rivers do: a seeded
  choice).
- **Version.** Output changes for every seed: `GENERATOR_VERSION = 3`
  (stage 2 moves to 4).

## Constraints and settled calls

- All stage-1 rules and rulings stand (stage-1 plan and PR #2).
- Determinism unchanged: dmath only in src/core and src/gen, total-order
  sorts, seeded RNG, QuickJS/V8 equality.
- **Small sizes (3000/4000/6000):** same layout rules; where a feature has
  no feasible placement, existing small-size fallbacks apply (fewer
  tributaries or docks, relaxed rail rules). Never throws; rail stays
  connected; sizes ≥6000 keep ≥1 low-level line.
- **Time budget:** median of 3 per seed for full-size seeds 1–3 against the
  stage-1 branch on the same machine, interleaved; +0.5 s per seed at
  most. Rivers can be up to ~1.5× longer than today, so budget for it from
  the start.
- **Calibration:** full-size seeds 1–6 keep plots ≥150k and residents
  650k–800k. Retune global constants only, never individual seeds.
- **Spur spread:** keep the stage-1 test (≥6 of 8 sectors across seeds
  1–6).

## Acceptance

- Across full-size seeds 1–24: entry/exit sides vary (every side used as
  an entry and as an exit at least once); entry and exit ≥90° apart round
  the middle; both adjacent-side and opposite-side rivers occur; at least
  one Pittsburgh-like city; city bank not always the same geographic side.
- Each river's water level never rises downstream; each river stays within
  its valley floor; tributaries join at the main floor's height.
- Measured meander sinuosity is higher on flat stretches than on steeper
  ones (across seeds 1–6).
- No river runs within ~300 m × k of a map edge except where it enters or
  leaves.
- All existing stage-1 tests pass; compass-based ones are re-expressed
  relative to the river, each listed in its task report.
- Screenshots of four seeds: opposite-side, adjacent-side bend, diagonal,
  and Pittsburgh-like.

## Builder questions settled (Claude's calls)

- **Land regions.** Rivers can split the map into two regions (one river)
  or three (Pittsburgh-like). `water.region(p)` gives a region id;
  `water.side(p)` stays ±1 with 1 = the centre's region and −1 = every
  other region, so stage-1 callers keep working. The flood fill seeds from
  the centre, not the top edge. Termini go in the city region and one
  other region.
- **Pittsburgh-like centre.** On the point between the two upstream rivers
  (as downtown Pittsburgh sits between the Allegheny and Monongahela);
  the 780–980 m × k offset is measured to the nearest reach. If that wedge
  cannot hold the dry grid, redraw the course layout with a seeded retry
  (bounded tries, then fall back to Glasgow-like) rather than relaxing the
  offset.
- **Valley numbers.** The main floor falls 15–25 m across the map (seeded),
  monotonically. Main valley floor half-width ~950 m × k as now; tributary
  valleys 250–400 m × k; Pittsburgh-like upstream rivers each ~70% of the
  main river's width, the joined river full width. River width follows the
  stage-1 profile as a fraction of river length. A water-level field
  (height along each river's centreline) is added; "never rises
  downstream" is tested on it.
- **Canal.** Required at full size in every city type. It leaves the main
  river 1.5–3 km × k downstream of the centre (along the river), climbs by
  locks to a pound that follows a contour across the city region, and
  ends within the map. May be dropped at small sizes, as now, or when no
  feasible pound exists (logged; tested never to happen at full size on
  seeds 1–24).
- **Tributaries.** Glasgow-like: both, the Kelvin-like on the city bank
  joining downstream of the grid (stage-1 distance rules measured along
  river chainage), the Cart-like on the far bank. Pittsburgh-like: at most
  one small tributary (seeded 50%). Small-size thresholds
  (`TRIB_SMALL_SIZE`, `CANAL_MIN_STEP`, etc.) are kept as they are.
- **Acceptance draws.** Layout distributions and seed-derivation labels may
  be tuned globally. If seeds 1–24 miss a coverage item by chance, widen
  the sample (e.g. to 48) rather than tune toward the fixed seeds.

## Claude's calls (user can override)

- Timing: its own branch, `feature/river-any-angle`, off
  `feature/water-and-transport`; its own PR after the stage-1 PR; before
  stage 2.
- Pittsburgh-like share about 1 in 4; city bank 50/50.
- Corner keep-out ~15% × size; course passes within ~15% × size of the
  middle.
- Drumlin orientation stays geographic (glacial, independent of rivers).

## Left to the builder

- The exact curve type for courses and how the valley profile blends into
  existing relief.
- Whether rivers are routed with the existing curved-path router on a
  height cost or with a dedicated valley-floor search.
- Retuning tributary, terminus and spur bearing ranges once rules become
  river-relative.
