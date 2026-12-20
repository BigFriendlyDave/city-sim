import type { RoomKind } from './types';

// Everyday belongings. Plain wording only: no real firms, no famous people, no real Glasgow names (the words
// "bath", "queen", "union", "great", "western", "hope", "duke", "gordon" and so on are on the real-name list, so
// they are avoided even as ordinary words).

/** Things lying about in a room, by kind of room (at least 12 of each so a room never runs dry). */
export const ROOM_THINGS: Record<RoomKind, readonly string[]> = {
  living: [
    'a remote control down the side of the sofa', 'a pile of unopened post', 'a half-finished jigsaw', 'a bowl of fruit',
    'a stack of magazines', 'a fleece blanket over the arm of the sofa', 'a mug ring on the coffee table', 'a ball of knitting wool',
    'a pair of slippers by the fire', 'a deck of playing cards', 'a vase of carnations', 'a set of coasters', 'a plant that needs watering',
    'a clock that runs five minutes fast', 'a photo of a holiday at the seaside', 'a games console and a tangle of cables',
  ],
  kitchen: [
    'a kettle', 'a toaster with crumbs underneath', 'a tea towel on the oven door', 'a bag of potatoes', 'a loaf in a bread bin',
    'a jar of coffee', 'a fruit bowl', 'a calendar from the garage', 'a pile of washing up', 'a rack of spices', 'a cookbook with a cracked spine',
    'a biscuit tin', 'a bottle of washing-up liquid', 'a fridge magnet from Spain', 'a wooden spoon in a jug', 'a pill organiser on the windowsill', 'a packet of porridge oats',
    'a shopping list on the fridge',
  ],
  kitchen_living: [
    'a kettle', 'a toaster', 'a pile of washing up', 'a remote control', 'a loaf in a bread bin', 'a jar of coffee', 'a bowl of fruit',
    'a stack of takeaway menus', 'a tea towel on the oven door', 'a pile of unopened post', 'a fleece blanket', 'a plant that needs watering',
    'a set of coasters', 'a speaker playing quietly', 'a packet of porridge oats', 'a box of cereal',
  ],
  bedroom: [
    'a bedside lamp', 'an alarm clock', 'a glass of water on the bedside table', 'a pile of clean washing', 'a pair of shoes under the bed',
    'a dressing gown on the door', 'a paperback face down on the pillow', 'a phone charger in the socket', 'a drawer of odd socks',
    'a laundry basket', 'a mirror with postcards tucked in the frame', 'a spare duvet on top of the wardrobe', 'a hot water bottle',
    'a jewellery box', 'a pair of curtains that do not quite meet', 'a suitcase under the bed',
  ],
  study_bedroom: [
    'a desk lamp', 'a kettle on the windowsill', 'a pile of dirty mugs', 'a poster of a band', 'a pot noodle', 'a bag of laundry',
    'a laptop charger', 'a pile of lecture notes', 'a bike helmet on the door handle', 'a mini fridge with a milk bottle', 'a string of fairy lights',
    'a clothes airer', 'a pinboard of timetables', 'a pair of trainers', 'a single pot plant', 'an alarm clock',
  ],
  bathroom: [
    'a toothbrush in a mug', 'a bar of soap', 'a towel on the radiator', 'a bottle of shampoo', 'a floor mat that has seen better days',
    'a razor on the sink', 'a roll of spare toilet paper', 'a wicker laundry basket', 'a bottle of mouthwash', 'a pack of plasters',
    'a loofah', 'a toilet brush', 'a bottle of bleach under the sink', 'a cabinet of cold remedies', 'a bathroom scale', 'a rubber duck',
  ],
  hall: [
    'a coat rack crowded with jackets', 'a doormat', 'a pile of shoes', 'an umbrella stand', 'a pile of post', 'a bunch of keys on a hook',
    'a bike pump', 'a pushchair folded against the wall', 'a pair of rubber boots', 'a scarf on a peg', 'a bag for life', 'a walking frame by the door',
    'a small mirror', 'a meter cupboard', 'a bag of recycling',
  ],
  dining: [
    'a table runner', 'a bowl of nuts', 'a set of good glasses', 'a pile of homework', 'a box of candles', 'a fruit bowl', 'a set of placemats',
    'a bottle of wine for guests', 'a folded tablecloth', 'a dish of mints', 'a family photo in a silver frame', 'a vase of flowers',
    'a pile of bills', 'a bunch of keys', 'a laptop and a mug',
  ],
  utility: [
    'a basket of washing', 'a box of detergent', 'an ironing board', 'a mop and bucket', 'a clothes airer', 'a bag of pegs', 'a tin of paint',
    'a toolbox', 'a vacuum cleaner', 'a pile of ironing', 'a stack of old towels', 'a bottle of fabric softener', 'a dustpan and brush',
    'a spare light bulb', 'a bag of old curtains',
  ],
  box_room: [
    'a stack of cardboard boxes', 'a vacuum cleaner', 'a suitcase', 'a box of christmas decorations', 'a pile of old toys', 'a folded clothes airer',
    'a bag of wool', 'a sewing machine', 'a box of old records', 'a rolled-up rug', 'a bike with a flat tyre', 'a pile of photo albums',
    'a set of golf clubs', 'a lampshade in a bag', 'a tin of paint',
  ],
};

export const BABY_ITEMS: readonly string[] = ['a rattle', 'a soft toy rabbit', 'a pack of nappies', 'a baby blanket', 'a bottle and a bib', 'a muslin cloth', 'a baby monitor'];
export const SCHOOL_ITEMS: readonly string[] = [
  'a school bag with a reading book', 'a school bag with a pencil case', 'a school jumper over a chair', 'a homework diary', 'a gym kit in a drawstring bag',
  'a school tie', 'a pencil case full of felt tips', 'a project folder',
];
export const WORK_ITEMS: readonly string[] = [
  'a work lanyard', 'a packed lunch box', 'a set of work keys', 'a pair of steel-toe boots', 'a work rota folded in a jacket pocket', 'a hi-vis jacket', 'a work phone on charge',
  'a pay slip in an envelope', 'a travel pass',
];
export const STUDY_ITEMS: readonly string[] = [
  'a stack of textbooks', 'a laptop covered in stickers', 'a library card', 'a folder of lecture notes', 'a highlighter pen', 'a reading list stuck to the wall',
];
export const RETIRED_ITEMS: readonly string[] = [
  'a walking stick', 'reading glasses on a chain', 'a pill organiser', 'a knitting bag', 'a crossword book', 'a pensioner bus pass', 'a hearing aid case',
];
export const AT_HOME_ITEMS: readonly string[] = [
  'a library book', 'a shopping trolley', 'a gardening magazine', 'a diary full of appointments', 'a radio tuned to the news', 'a bag of craft supplies',
];
/** Personal extras by age band. */
export const CHILD_ITEMS: readonly string[] = ['a box of building bricks', 'a scooter', 'a colouring book', 'a football', 'a doll with one shoe', 'a toy dinosaur'];
export const TEEN_ITEMS: readonly string[] = ['a pair of headphones', 'a poster of a band', 'a skateboard', 'a phone with a cracked screen', 'a pile of trainers'];
export const ADULT_ITEMS: readonly string[] = ['a phone charger', 'a wallet with a few receipts', 'a pair of sunglasses', 'a set of house keys', 'a gym bag', 'a paperback novel'];
export const ELDER_ITEMS: readonly string[] = ['a tin of old photographs', 'a cardigan on the chair', 'a tartan blanket', 'a clock that chimes the hours', 'a bottle of tablets'];

/** Items that name the owner's workplace; `{b}` is the business name. */
export const WORK_MENTIONS: readonly string[] = [
  'a {b} payslip', 'a {b} staff mug', 'a {b} lanyard', 'a {b} calendar', 'a {b} name badge', 'a {b} rota pinned up', 'a {b} diary',
];
/** Items that name a relative living elsewhere; `{p}` is their name. */
export const RELATIVE_MENTIONS: readonly string[] = [
  'a framed photo of {p}', 'a birthday card from {p}', 'a postcard from {p}', 'a letter from {p}', 'a drawing made by {p}', 'a phone number for {p} on a scrap of paper',
];

/** Filler for a hall without the front door: an upstairs landing, or a small lobby inside the flat. */
export const LANDING_THINGS: readonly string[] = [
  'a laundry basket at the top of the stairs', 'a framed print on the wall', 'a linen cupboard', 'a small table with a lamp', 'a stack of clean towels',
  'a smoke alarm with a blinking light', 'a radiator with socks drying on it', 'a pile of books waiting to go back', 'a rug that slides about',
  'a spare light bulb on the windowsill', 'a basket of odd shoes', 'a family photo on the wall',
];

/** Filler for a bedroom nobody sleeps in (it has a spare bed). */
export const SPARE_THINGS: readonly string[] = [
  'a spare duvet folded on the end of the bed', 'a pile of cardboard boxes', 'an ironing board', 'a sewing machine under a cover', 'an exercise bike',
  'a suitcase on top of the wardrobe', 'a clothes airer', 'a basket of ironing', 'a box of christmas decorations', 'a pile of old magazines',
  'a spare lamp', 'a stack of board games', 'a rolled-up yoga mat', 'a vacuum cleaner', 'a box of paperwork', 'a set of clean towels',
  'a bare mattress protector', 'a box of old school reports', 'a guitar with a broken string', 'a pile of coats for the charity shop',
  'a wardrobe of out-of-season clothes', 'a framed certificate propped against the wall', 'a broken chair waiting to be fixed', 'a box of old cables',
];

/** Filler that only suits some households: shown only when the household has a child (under 16), an infant (under 3) or an older person (65 or over). */
export const FILLER_TAGS: Readonly<Record<string, 'child' | 'infant' | 'older'>> = {
  'a pushchair folded against the wall': 'infant',
  'a rubber duck': 'child',
  'a pile of homework': 'child',
  'a pile of old toys': 'child',
  'a pill organiser on the windowsill': 'older',
  'a walking frame by the door': 'older',
};
