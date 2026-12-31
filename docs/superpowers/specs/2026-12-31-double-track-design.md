# Double track and more trains

**Why.** Trains run every 35 minutes each way because two cannot pass on a single track. The user asked for more of them,
"double track as necessary".

**Goals.** Two tracks on every railway above ground, trains keeping left; a platform on each side where there is room; a
train every 7.5 minutes each way on every surface line.
**Not goals.** The city, its generator version, journeys, clues, saved cases and the map stay as they are; journeys still
reckon with a train every 15 minutes. Trams stay as they are.

**Approaches.** (1) Everything above ground doubled: chosen; no building is within 7 m of a line, and every line fits at
7.5 minutes. (2) Only the shared stretches: less to draw, but trains would still wait for each other. (3) Trains one way
only: they would never come back.

**How.** A railway edge is the middle of the line; each track is `RAIL_TRACK` to its side. The bed, cuttings, bridges and
crossings are as wide as that needs. Where a wider cutting does not fit, the line is hidden in the bridge as others are.

**Steps.** 1. The second track. 2. Platforms on both sides, wider canopies. 3. The timetable. 4. Speed, full tests, review.

**As built, steps 1 to 3.** 24 of 27 cuttings in the reference city fit the wider bed. Lines that run straight through each
other at a station share a pair of platforms; where some meet at an angle each has its own if there is room. A train on a
branch crosses the oncoming track at the junction: only one train at a time is let over such a place. In 24 other cities
every line has its train each way every 7.5 minutes.
