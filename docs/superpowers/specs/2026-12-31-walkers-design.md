# People in the streets and stations

**Why.** Trains, trams, cars and clocks all keep time, but the pavements and platforms are empty.

**What the user decided.** "Plan people walking", then "Run with your design" (2026-12-31).

**Who they are.** Passers-by with no names. Nobody seen is a resident, a suspect or a clue, and none can be pressed or talked to.

**How it looks.**
- Streets: people of many heights, builds and clothes come out of one door, walk the pavements at their own pace and go in at another. They turn
  corners, cross side streets at the corner, and keep clear of buildings, parked cars, lamps, bins and each other. Some stop at windows, sit on benches or walk in the parks.
- How many goes by the place and the time that the clocks show: rushes before and after work, shoppers by day, few late at night.
- Big stations: people come in from the street, look at the boards and wait at the right platform; when the train comes they change places with those getting off.
- Smaller stations and tram stops: a few wait, and get on when something comes.
- Simple solid figures in the style of the cars and trains, with moving arms and legs, and no detailed faces.

**Rules.**
- Scenery only: the city, its residents, journeys and saved cases do not change.
- Who is where follows from the city and the time alone. Nothing is stored, and nobody appears or vanishes in the open.
- Only so many are drawn, the nearest first. With reduced motion asked for they stand still.
- Nobody crosses tram tracks or a railway on the level.

**Approaches.** (1) Nameless passers-by: chosen, as it is light and gives nothing away. (2) Real residents on their own journeys: each one's times and
ways would have to be worked out, and it could mark suspects. (3) Passers-by and a few people of the case: a later plan, for which (1) is the ground.

**Steps.** 1. The figures, walking on the pavements. 2. How many, by place and time; windows, benches, parks. 3. Stations and tram stops. 4. Speed, the
full tests and a final review.


**As built, step 3.** Each person's way is worked out back from, or on from, the call of the train or tram that they go by (`src/street/riders.ts`), so
they board only what stands there. To a platform they come by the station's path on that side of the line, or else from a street close by. A platform
with neither, which could only be reached over the line, has nobody on it: about one in ten.
