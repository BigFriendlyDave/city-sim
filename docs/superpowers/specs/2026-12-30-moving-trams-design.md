# Moving trams and trains

**Why.** The tracks, platforms and wires are there, and nothing ever runs on them.

**What the user decided.** "Run with your design" (2026-12-30).

**How it looks.** Trams and trains run in real time while the player stands in the street, at the headways and speeds
that journeys use. Trams pause at stops and show their number and where they go; trains wait at platforms.

**Rules.**
- Scenery only: the game clock moves when the player acts, so a tram is no clue and is on nobody's journey.
- Where each one is follows from the city and the time alone. Nothing is stored, and the city does not change.
- One that would go through the viewer fades as it reaches them (the viewer walks between the two tram tracks).
- The railway is a single track: a train that would meet another is left out.
- A dark patch underneath stands for its shadow: the sun's shadows are still drawn once a scene.
- The view redraws only while something is moving in sight. With reduced motion asked for, nothing moves.

**Approaches.** (1) Real time: chosen. (2) Moving with the game clock: they would jump. (3) Standing at stops: lifeless.

**Left out.** Buses, which could follow the same way.

**Steps.** 1. Trams. 2. Trains. 3. Speed, the full tests and a final review.
