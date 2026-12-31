# A proper terminus where lines meet

**Why:** at North Westerley Central three lines met at a point, each at its own angle. The player expected the platforms side
by side, the lines splitting up after leaving the station, an arch over all of it and a proper way in on foot.

**Approaches:** (a) change the generator: alters every city and ends open cases; (b) lay the station out afresh for the map and
street view only. **Chosen: (b).** One closed end would need about 560 m of new track over the river; the player chose tracks
from both ends, with the entrance on the street side.

**Rules**
- `src/street/termini.ts` finds a level, open site near a surface station whose lines all end there and meet at an angle; each
  line gets a pair of tracks 12.9 m from the next, and a curve of 60 m radius or more back to its own way. No room: no change.
- The worker lays it out once and sends the map the laid-out railway; people, journeys and cases use the generated one.
- The planner knows such a station by its generated place (`madeAt`), so journeys take as long as ever; the drawn walk is led to its doors (`wayIn`).
  Parked cars also go by the generated one (`City.generated`), so that cases find them where they are drawn.
- Journey times, clues, `GENERATOR_VERSION` and the other stations do not change.

**Steps:** 1. tracks, platforms, buffers, map, trains. 2. the arch, station front and entrance. 3. speed, full tests, review.
