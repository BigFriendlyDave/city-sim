// Clue and testimony wording, in the manner of src/homes/thingsdata.ts: plain words, no real firms, no famous people
// and no word on the real-name list. No pronouns for the person named, who may be anyone.

/** Found in the lower member's home; `{p}` is the upper member. */
export const UPPER_CLUES: readonly string[] = [
  "A note: 'Ring {p} about Friday'", 'A letter signed by {p}', 'A phone number for {p} on the back of a receipt',
  'An envelope of cash with {p} written on it', "A text left open on an old phone: '{p} says keep your head down'",
  "A diary page: 'see {p}, usual time'", 'A bank slip with {p} as the reference',
];
/** The second clue of a secret tie when the upper member has no firm to point at. */
export const SECOND_CLUES: readonly string[] = [
  'A torn photo with {p} written on the back', "A scribbled list: 'owed to {p}'", 'A parcel label addressed to {p}',
  "A beer mat with '{p}, Thursday' on it",
];
/** The second clue of a secret tie; `{b}` is the upper member's workplace. */
export const BUSINESS_CLUES: readonly string[] = [
  'A payslip from {b}', 'A delivery note from {b} with times circled', 'A compliment slip from {b} with a meeting time on the back',
  'A box of matches from {b} with a number inside the lid',
];
/** Found in the upper member's home; `{p}` is the lower member. */
export const LOWER_CLUES: readonly string[] = [
  "A list of drop-offs with {p} at the top", "A note: '{p} still owes for last week'", 'A spare set of keys tagged {p}',
  "A calendar with '{p} to collect' marked on it",
];

/** A ring member nobody has shown a clue to. */
export const CLAM_LINES: readonly string[] = [
  'I have nothing to say to you.', 'No idea what you are on about.', 'You have the wrong door, pal.', 'I keep myself to myself. Goodbye.',
];
/** A ring member shown their own name; `{p}` is the upper member. */
export const REVEAL_LINES: readonly string[] = [
  'All right. You did not get this from me: I answer to {p}.', 'Fine. It is {p} you want. I only do what I am told.',
  'You know that much already? Then go and ask {p}.',
];
/** The person in charge, shown their own name: nobody is above. */
export const BOSS_LINES: readonly string[] = ['My name on a bit of paper proves nothing.', 'Anyone can write a name down. Good day.'];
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
  '{p} shares a house with me, and keeps very odd hours.', '{p} and I share a home. There is cash about that I cannot explain.',
];
export const BUILDING_LINES: readonly string[] = [
  '{p} lives in my building. People come to the door at all hours.', '{p} lives in my building and gets a lot of parcels.',
];
export const NEAR_LINES: readonly string[] = [
  '{p} lives near me. Comes and goes at all hours.', '{p} lives near here and has had some strange callers.',
];
