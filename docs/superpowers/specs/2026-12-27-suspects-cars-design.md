# Suspects' cars

**Why.** Street view looks good but a case never needs it. Finding a suspect's car gives a reason to walk the streets.

**What the user decided.** "Run with your design" (2026-12-27).

**How it plays.**
- About one in three of the clues that point up the ring describe a car instead of giving a first name with a firm or an
  address: what it looks like, the end of its plate, its street and the nearest cross street. The decoy may be one too.
- In street view the player clicks a car to read its description and plate. **Check the plate** (20 minutes) gives its
  keeper's name and address. If it is the car of a held clue, the clue is settled; if a witness spoke of it, the keeper
  goes into the notebook. Any other car adds nothing.
- Now and then someone who knows a member, but would have had nothing to say, speaks of their car and names nobody. Members and ordinary people
  both do. It is never the only route.
- The player may look anywhere, but must have travelled to within 200 m to check a plate.

**Rules.**
- A suspect's car is one that already stands within 60 m of their home. It never moves, and nothing marks it for the page.
- The description and plate ending pick out one car on its street. It stands within 150 m of the cross street named.
- A member with no such car keeps the ordinary clue. Every case can still be won in the 10 days, at any mood.
- Every other car has an ordinary resident of the street near it as its keeper, never a member.
- Checking a plate raises no alarm. The worker decides everything; the page never learns whose cars matter.
- The city does not change (`GENERATOR_VERSION` stays). Saves become `v: 5`; older ones get the "no longer matches" prompt.

**Approaches.** (1) Suspects use cars already parked: chosen. (2) Cars that move between home and work: they would come
and go in view, and a clue could lead to an empty space. (3) Extra cars for the case: the page could tell them apart.

**Steps.** 1. Clues, witnesses, keepers and plate checks in `src/game`, `src/street/cars.ts`. 2. Clicking cars in street
view, and the notebook's words for it. 3. A whole case in the browser, many cases by script, and a final review.
