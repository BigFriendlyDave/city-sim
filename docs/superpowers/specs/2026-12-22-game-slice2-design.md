# The Game, Slice 2: The Ring Notices You — Design

Date: 2026-12-22

## Why

In slice 1 the hunt is fair and takes real effort, but nothing pushes back: the ring sits still while the player works
it out. Slice 2 makes a case feel like a contest. The more openly the detective digs, the more the ring closes up.
The player has to choose between moving fast and loudly, or slowly and quietly, inside the 10-day clock.

## What the user decided

"Run with your design" (2026-12-22). The user has not yet played slice 1, because the artifact would not load on
claude.ai. Balance numbers are therefore the builder's call, and the user will tune them after playing.

## How the player meets it

- **Heat.** The ring has a hidden level of alarm, which goes up through what the detective does:
  - confronting a ring member, whether or not the right clue is held;
  - searching a ring member's home;
  - talking to an ordinary person who has a real link to a ring member, which counts as asking around about them.

  It falls slowly on days when the detective does none of these.
- **Mood.** The case panel never shows a number. It shows a line of mood, in four steps, for example:
  1. "Nobody seems to have noticed you."
  2. "Word is getting round."
  3. "Doors are closing."
  4. "The whole street knows who you are."
- **The ring's reactions** grow with heat:
  1. **Staying out.** Ring members are in less: they are away more often in the evenings and in the 07:00–09:00
     window.
     - ordinary people also have occasional early and evening absences, so an absence is never proof (final review)
  2. **Moving clues.** A member whose home clues the player has not yet found moves them to their workplace. A search
     of the home then shows signs that something was taken away. The workplace can be searched with cause: someone the
     player knows works there. That is a new "Search premises" action, taking 60 minutes.
  3. **Skipping town.** At the top step, one member leaves the city for 2–3 days and cannot be found at all. The panel
     hints at it when the player calls: "Gone away for a few days, they say."
- **Lies.** A ring member who is confronted with the right clue still confirms the tie, as in slice 1. Sometimes they
  also point the detective at an innocent person ("Ask Jim Rae, he runs all that"). The lie:
  - is never a proven tie, and can never become one;
  - is always contradicted by something the player can find, such as that person's staff list, their address, or a
    neutral denial with a checkable detail;
  - wastes time if followed, but never misleads the notebook.
- **Loose ends from slice 1:**
  - Ring members sometimes chat normally and pass on harmless gossip, so neither a brush-off nor a chat reveals
    membership.
  - While a case is open, the building panel's staff list costs 30 minutes, like the case's Staff list.
  - The notebook graph is laid out by when each person was met, in rows, so lines stop running through names.

## Rules

- **Fairness still holds at the worst heat.**
  - No reaction ever removes the only route to the person in charge.
  - A moved clue is always findable at the workplace.
  - A member who skips town comes back before the clock ends.
  - The solvability test plays with the ring at maximum heat from day 1 and must still win within the clock.
- **Hidden until earned.**
  - The page never learns heat as a number.
  - No answer reveals membership through a change in heat, such as a field that jumps after talking to a member.
  - Heat is a pure function of the ring and the case's saved action history, worked out in the worker, which sends the
    page only the mood line.
- **Mood and reactions change only at 07:00** (my call, after the builder check).
  - The worker works out heat from everything done up to the previous night. Mood and reactions update together at
    the next 07:00, never in the answer to the action that caused them.
  - A change can then only be traced to a whole day's work, so the player can't probe one person by watching the mood
    jump.
- **Determinism:** the same city, case and actions always give the same heat, reactions and lies. The `src/gen`
  rules apply to `src/game`.
- **Old saves:** a slice 1 save either loads into slice 2 cleanly or is refused with the existing "no longer matches"
  prompt. It never crashes.

## Approaches

- **A. Heat as a pure function of the action history, worked out in the worker (chosen, my call).**
  - The page saves a new, compact history of its case actions: talks, searches and staff lists, each with its time.
    Slice 1 saves don't have one, so they get the existing "no longer matches" prompt (my call).
  - The page sends that history with each action.
  - The worker replays it against the ring.
  - Reload just works, because the history is in the save.
  - In this slice, the worker uses the history only for heat (my call). Checking the page's other claims (held clues,
    identified people) against it would close slice 1's trust gap. That is left for a later slice.
- **B. The worker holds heat as running state per job.** This is simpler, but it is lost on reload unless it is
  saved. Saving it in the page puts a ring-derived number in the page.
- **C. The page tracks heat itself.** This would need the page to know who is in the ring, which slice 1 bans.

## Non-goals for this slice

- Car and canal-boat travel.
- Talking to people in 3D street view.
- Richer dialogue beyond templated lines.
- Threats or danger to the detective.
- Rings that change members during a case.

## Anti-goals

- **A case that heat makes unwinnable.**
- **A lie that ends up proven.**
- **Mood that tells the player who is in the ring.** For example, mood that jumps right after one particular person
  is spoken to and never after anyone else.
- **Reactions that feel random or unexplained.** Every reaction leaves a sign the player can notice: the
  "something was taken away" line, "gone away for a few days", people being out more.

## Left to the builder

- The heat numbers: increments, cooling per day, and the mood thresholds.
- How often members lie, and who they name. It must be a real person who is not in the ring.
- The clue-moving and skip-town details, within the rules above.
- The exact wording.
- Whether the clock needs retuning so that fairness under maximum heat still holds. If it does, report it rather than
  quietly change it.
