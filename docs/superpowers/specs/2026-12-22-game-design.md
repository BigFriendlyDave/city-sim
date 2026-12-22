# The Game — Design (Project 4 of 4, slice 1: the case)

Date: 2026-12-22

## Why

The whole city exists for this. The detective starts out knowing one person and follows connections (family,
workmates, neighbours, clues found in homes) up a hidden network until they reach the person in charge. Midwinter
II's "work your way up the network" is the inspiration. The city, people and story are original. Every thread must
lead somewhere real: the people, homes, workplaces and journeys are the ones projects 1–3 built.

## What the user decided

"Run with your design" (2026-12-22): the design below was approved as proposed.

## How the player meets it

- **New game.** Starting a case on any city builds a secret ring of about 15 residents in three levels: street
  contacts (about 9), go-betweens (about 5) and the one person in charge.
  - The ties between them follow real links: relatives, workmates, neighbours.
  - A few ties are secret, with no public link. Only a clue reveals those.
  - The case file gives the player one name and one address: a street contact.
- **The clock.** The case starts on day 1 at 09:00, and the player has 10 days (changed from 30 by the user after the final review). Every action costs time. Nobody can
  be visited between 23:00 and 07:00; "Wait until morning" skips the night.
- **Travel.** Pick a destination, and the journey planner gives a route and a time. Taking it moves the clock on by
  that time and puts the detective there.
- **Visit.** At a home or workplace, the player sees who is in right now. People are in by routine:
  - workers are at work 09:00–17:00 on weekdays and at home in the evening;
  - pupils are at school by day;
  - retired people are mostly at home.
- **Talk** (20 minutes) to someone who is in:
  - **Ordinary residents** tell the truth. If they have a link to a ring member ("my brother's pal", "the man who
    works beside me"), they may mention that ring member. Most know nothing useful.
  - **Ring members** clam up, unless the player shows a clue that names them. Then they give up one tie upward.
- **Search** a home (60 minutes). Only allowed once the player has cause: a clue or testimony pointing at someone
  who lives there.
  - The home's floor plan opens as now, but planted clues sit among the ordinary belongings. Examples: a letter
    signed by a go-between, a phone number, a payslip from a firm a ring member works at.
  - Clues are worded like the existing belongings.
  - Every clue names a real person or business.
- **Staff list** (30 minutes, at a workplace): see who works there, using the existing staff list.
- **The notebook.** A board of everyone met and every tie learned, each tagged with how it was learned (testimony,
  clue, records). The ring takes shape as a graph as the player works.
- **Accuse.** Naming the person in charge wins if the notebook holds a chain of learned ties from the case file's
  person up to them. A wrong accusation, or one without a chain, costs 3 days.
- **Ending.** Running out of days loses the case.
- **Saving.** Progress saves in the browser per city seed, and "New case" starts over.

## Rules

- **Fairness:** every ring member is reachable. From the starting person there is always a chain of discoverable
  ties to the person in charge, through testimony or clues the player can actually reach.
- **Real people:** ring members are adults in the register. The person in charge has a plausible standing: a
  business owner, manager or senior job title. No famous or real-world names, as everywhere else.
- **Determinism:** the same city and case seed always give the same ring and the same clues. Everything goes through
  the seeded rng under the same rules as `src/gen`.
- **Nothing stored in the city:** the city and register hashes do not change. The ring is built on demand from the
  register.
- **Hidden until earned:** the page never holds the ring. The worker holds it and answers only what an action earns,
  so the browser's developer tools don't spoil the case.

## Approaches

- **A. The ring and its answers live in the worker, beside the register. The page holds only the player's state and
  the save (chosen, my call).** The register is already in the worker, and so are the people queries. This keeps the
  answer hidden from the page.
- **B. Everything in the page.** This would need the register in the page, which the project bans. It would also
  expose the ring.
- **C. A game server.** The project is one browser page with no server, so this is ruled out.

## Non-goals for this slice

- The ring noticing the detective and fighting back (pressure, threats, evidence vanishing).
- Lies from ring members: in this slice they clam up instead.
- Car and canal-boat travel.
- Dialogue writing beyond short templated lines.
- Talking to people in 3D street view (visiting works from the panels).

## Anti-goals

- **A dead end the player can't escape.** That would be unfair.
- **Clues that point at people who don't exist,** or that disagree with the register.
- **A ring that is obvious from the start.** For example, all its members living on one street, or the person in
  charge named in the case file.

## Left to the builder

- Exact counts and level sizes, and how ties are chosen from real links.
- Clue wording and how many clues each tie gets.
- Routine details beyond the hours above.
- The notebook's layout.

## Amendment (2026-12-22): a longer case

The user chose "Lengthen the case" after review showed a perfect player could win with two searches.

- **Four levels:**
  - street contacts (8–10);
  - runners (4–5);
  - go-betweens (2–3);
  - the person in charge.

  The case file's person is a street contact, so the chain to the person in charge has three ties.
- **Indirect clues.** A clue in a lower member's home names their upper contact only partly:
  - a first name plus the firm they work at ("Ring Dana at Kelvin Joinery");
  - or, if they have no job, a first name plus their street address.

  The player identifies the person by reading that firm's staff list, or by visiting that address. Only then is the
  person known, which gives cause to visit and search.
- **Confronting.** A tie goes into the notebook as proven only when the player talks to either end of it while holding
  the clue for that tie. The person must be in at the time, so routines and travel cost real days. An accusation
  needs a chain of proven ties.
- **Every member reachable:** every tie also gets a clue in the upper member's home naming the lower member in full.
- **Nobody too young to talk is questioned:** infants and young children never give testimony.

## Amendment (2026-12-22): after the final review

- **No giveaways:** ring members' brush-off lines are also said by about one in three ordinary people with nothing to
  tell, and the home of the person in charge holds a decoy partial clue naming a non-member they have a real link to,
  which proves no tie.
