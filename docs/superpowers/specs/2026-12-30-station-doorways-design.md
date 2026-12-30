# Station doorways (map tidying)

**Why:** some surface stations stand across their own footpath, so in street view you walked through a wall into a hollow
shell; and about one very small city in 40 failed to generate because a station had no way in.

**Approaches:** (1) reroute the paths round the stations: changes the road graph, walking times and open cases;
(2) an open doorway where the path meets each wall, and never stopping inside: changes only what is drawn. Chosen: 2.

**Design**
- `src/street/passages.ts` works out, from the city and stored nowhere, where footpaths meet station walls (doorways) and
  the stretches inside or within 1.5 m of a station, where nobody stands.
- `walk.ts`: a step that would end in such a stretch goes on out of its far side; viewpoints near one are moved out of it.
- `scene.ts` / `street3d.ts`: the doorways, with windows, house doors and steps kept clear of them.
- `transit/rail.ts`: trains run through a station that has no entrance; it is not a stop. Such cities used to throw, so no
  city that generated before changes, and `GENERATOR_VERSION` stays 13.
- Left alone: path edges up to 1.4 m under the walls of five other buildings in the reference city, and gap sites.
