// Clue and testimony wording, in the manner of src/homes/thingsdata.ts: plain words, no real firms, no famous people
// and no word on the real-name list. No pronouns for the person named, who may be anyone.

// Clues in a lower member's home name the upper member only partly: `{f}` is their first name, `{b}` their firm and
// `{a}` their address.
export const FIRM_CLUES: readonly string[] = [
  "A note: 'Ring {f} at {b}'", "A diary page: 'see {f} at {b}, usual time'", "A text left open on an old phone: '{f} at {b} says keep your head down'",
  "An envelope of cash marked '{f}, {b}'", "A receipt with '{f} - {b}' and a phone number on the back",
];
export const ADDRESS_CLUES: readonly string[] = [
  "A note: 'Drop it to {f}, {a}'", "A diary page: '{f} at {a}, usual time'", "An envelope of cash marked '{f}, {a}'",
  "A scribbled list: 'owed to {f} ({a})'", "A parcel slip for {f} at {a}",
];
/** Found in the upper member's home; `{p}` is the lower member, named in full. */
export const LOWER_CLUES: readonly string[] = [
  "A list of drop-offs with {p} at the top", "A note: '{p} still owes for last week'", 'A spare set of keys tagged {p}',
  "A calendar with '{p} to collect' marked on it",
];

/**
 * A brush-off. All a ring member says with nothing held over them, and what one ordinary person in three with nothing
 * to tell says too, so that a brush-off gives nobody away.
 */
export const BRUSHOFF_LINES: readonly string[] = [
  'I have nothing to say to you.', 'No idea what you are on about.', 'You have the wrong door, pal.', 'I keep myself to myself. Goodbye.',
];
/** A ring member faced with a clue that ties them to someone. No names: the player has to find those. */
export const CONFIRM_LINES: readonly string[] = [
  'All right. That note means what you think it means.', 'Where did you get that? Fine, it is true.',
  'You found that? Then I cannot deny it.', 'So you know. Yes, that is how it works.',
];
/** A child too young to question. */
export const CHILD_LINES: readonly string[] = [
  '(A small child stares at you and says nothing.)', '(The child hides and will not speak to a stranger.)', '(Only a shy look. There is nothing to learn here.)',
];
/** Someone with nothing to tell. */
export const NEUTRAL_LINES: readonly string[] = [
  'Sorry, I cannot help you.', 'Nothing strange round here that I have seen.', 'I just get on with my own business.',
  'Not a thing. Try somebody else.', 'It has been a quiet week.',
];

/** Ordinary people on a ring member they know. `{r}` is the relation ("brother"), `{p}` the member. */
export const RELATIVE_LINES: readonly string[] = [
  'My {r} {p} has had money to spare lately.', 'You should hear what my {r} {p} gets up to.', 'My {r} {p} has been very secretive of late.',
];
export const WORKMATE_LINES: readonly string[] = [
  '{p} works where I do, and slips off to take odd calls.', 'Funny you ask. {p} at my work has been jumpy.',
];
export const HOUSEMATE_LINES: readonly string[] = [
  '{p} lives with me, and keeps very odd hours.', '{p} lives with me. There is cash about that I cannot explain.',
];
export const BUILDING_LINES: readonly string[] = [
  '{p} lives in my building. People come to the door at all hours.', '{p} lives in my building and gets a lot of parcels.',
];
export const NEAR_LINES: readonly string[] = [
  '{p} lives near me. Comes and goes at all hours.', '{p} lives near here and has had some strange callers.',
];

// How the street feels about the detective, from unnoticed to marked: all the player is ever told of the ring's alarm.
export const MOOD_LINES: readonly string[] = [
  'Nobody seems to have noticed you.',
  'Word is getting round.',
  'Doors are closing.',
  'The whole street knows who you are.',
];

/** What a home shows once its clues have gone to work with their owner. */
export const TAKEN_LINES: readonly string[] = [
  'A drawer pulled out and emptied: something has been taken away', 'A clean patch in the dust, where something has been taken away',
  'A box lid with no box: something has been taken away in a hurry',
];
/** Said of a member who has left town. */
export const GONE_LINE = 'Gone away for a few days, they say.';
