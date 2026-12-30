# Railway and tram tracks in street view

**Why:** both are flat stripes. The railway is painted across the 39 road bridges over it (2.4 m headroom at most), and the
tram track disappears under most bridge decks.

**Approaches:** (1) make the railway's own levels in the generator: truest, but changes every city; (2) work it all out
when a scene is drawn. Chosen: 2. The city, its version, journeys and cases do not change; the map stays as it is.

**Steps, stopping after each**
1. Real track: a single railway track (bed of stones, sleepers, two rails) with boards where a footpath crosses; two tram
   tracks set in the road, following it over bridges and round corners. The railway stops at the sides of a road bridge.
2. Bridges: the railway dips into a cutting under each road bridge, with side walls on the bridge; where buildings or
   water leave no room it stays hidden under the bridge.
3. A platform and name board at each surface station; poles and overhead wires for the trams.

Not included: trains and trams themselves, a second railway track, any change to the map. Speed is checked at each step.

**As built, step 2.** `src/street/deck.ts`: a deck runs from the ground at one end to the ground at the other, arched over
water and ground in between (it was flat at its higher end, with a step of up to 8 m at the other). `src/street/cuttings.ts`:
27 of the 39 crossings in the reference city get a cutting; the rest are too near a station, a street or a junction, and
the railway is hidden inside the bridge there. `src/street/ground.ts` holds the plain ground both are worked out from.

**As built, step 3.** `src/street/platforms.ts`: one platform (60 m where there is room, never on a cutting's slope) beside
the track at each surface station, 58 of 58 in the reference city; drawn by `src/map/stations3d.ts` with a name board.
`src/street/poles.ts`: poles every 30 m or so along tram streets, and the posts of stops and street names, which used to
stand in the middle of the junction and are now on the pavement (`SceneMarker.post`; `at` is still the stop itself).
`src/map/wires3d.ts` draws the poles and wires.
