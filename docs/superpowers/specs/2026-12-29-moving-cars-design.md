# Moving cars

**Why.** A suspect's car always stands outside their home, so the time of day means nothing in the streets, and a car
tells nothing about its owner but where they live.

**What the user decided.** "Run with your design" (2026-12-29).

**How it plays.**
- On weekdays from nine to five a working suspect's car is parked near their job. In the evening, at night and at weekends
  it is back by their home. While they are out, or have left town, it is gone.
- Clues and witnesses say when to look: "evenings", or "weekdays, nine to five" by where they work. A clue that gives the place by work
  also gives the one by home, so that nobody has to wait for Monday.
- Once a plate check gives the car of someone in the notebook, the notebook keeps the car with its owner.
- Street view shows the time during a case. Cars change only when the clock moves, never as the player walks about.
  With no case open the streets are as before.

**Rules.**
- Nothing marks a suspect. About half of the ordinary keepers drive as suspects do; every other car never moves. A person
  has one car that moves. Nobody drives to a job within 250 m of their car.
- A car away from home stands in the space of a car whose own keeper is at work: no two in one space, and no new spaces.
  It is within 200 m of the job, or for a suspect 400 m if nothing nearer is free, else out of sight all day.
- No two people of a case have cars that look alike.
- A clue's car can be told from every other on its street at the time the clue gives, and stands within 150 m of the
  cross street named.
- The page asks what stands in the spaces it can see and is told of all alike. It never learns whose cars matter.
- A plate can be checked only where the car is at the time.
- Every case can still be won in the 10 days, at any mood. The city does not change (`GENERATOR_VERSION` stays). Saves
  become `v: 6`; older ones get the "no longer matches" prompt.

**Approaches.** (1) Cars follow their keepers' routines, suspects' and half of the others': chosen. (2) Cars only vanish
while the keeper is out: nothing to find at work. (3) Cars driving along the roads: much more work, and the clock moves
only when the player acts.

**Left out.** A suspect's car outside another's home on an evening out, as a hint of a tie.

**Steps.** 1. Where every car is at any time, clues, witnesses and plate checks in `src/game`. 2. Street view and the
notebook. 3. Whole cases, speed and a final review.
