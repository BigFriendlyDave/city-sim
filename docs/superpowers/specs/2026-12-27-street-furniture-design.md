# Street furniture: lamps and parked cars, then benches and bins

**Why.** The streets look empty. Lamps and cars should make the biggest difference.

**What.**
- Lamps stand at the kerb, on alternate sides, on local and main roads; taller on main roads. None on lanes, bridges, motorways or footpaths.
- Cars are parked at the kerb of local streets only: four shapes, muted colours, most facing the way the traffic goes on
  their side (the left). How many there are goes by the building beside the space: most by tenements and terraces, few
  by villas. None at junctions, stops, tram tracks, level crossings, station doors, or fire, police and hospital fronts.
- Benches (park paths) and bins (shops and stops) follow once lamps and cars have been seen.
- Everything belongs to its street, never to the viewpoint, and is the same each time. Doors, steps, gates and station ways in stay clear.
- Scenery only: `GENERATOR_VERSION`, journeys, cases and saved games do not change.

**Approaches.** (1) Work it out from each road edge when a scene asks, as trees and fences are: chosen; nothing in the
city changes. (2) Store it in the city: needs a new generator version and more memory. (3) Downloaded models: heavier, and
they would not match.

**How.** `src/street/furniture.ts` places things on an edge and keeps them per city; `buildScene` gives them the drawn
road's height and slope; `src/map/furniture3d.ts` draws them as instances. Suspects' cars in the game are a separate idea.
