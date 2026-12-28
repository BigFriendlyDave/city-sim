// What a shop's front looks like: its paint, its lettering and where its door and windows go. Its own seed, so that no
// other draw for the building changes.
import { deriveSeed, makeRng } from '../core/rng';
import type { Rng } from '../core/rng';
import { dist } from '../core/geom';
import type { Vec2 } from '../core/geom';
import type { City, Plot } from '../model/types';
import type { ShopFront } from './types';

const GREENS = ['#234a38', '#2f5d45', '#4a6b4f'], REDS = ['#7a2424', '#8e3430', '#5e1f2a'], BLUES = ['#1f3a5f', '#2d5878', '#3f6f8f'];
const DARKS = ['#23262b', '#2e2a28', '#1f2d2b'], PALES = ['#e6e0cf', '#d5dcd8', '#cfd8df'], WARM = ['#b5652b', '#a8452f', '#c08a2e'];
const PLUMS = ['#4a2a4f', '#6b3a55', '#8a4d63'], PASTELS = ['#a9c4b4', '#d8b7b0', '#e3cf9d'];

/** The paint colours that suit each trade. */
export const SHOP_PAINTS: Record<string, readonly string[]> = {
  newsagent: [...REDS, ...BLUES, WARM[2]], takeaway: [...REDS, ...WARM, ...BLUES], grocer: [...GREENS, ...REDS, WARM[2]],
  hairdresser: [...PLUMS, ...PASTELS, ...DARKS], cafe: [...PASTELS, ...GREENS, ...DARKS, PALES[0]], baker: [...WARM, ...PASTELS, ...BLUES],
  chemist: [...GREENS, ...PALES], butcher: [...REDS, ...PALES, DARKS[0]], 'off-licence': [...PLUMS, ...DARKS, ...REDS],
  pub: [...DARKS, GREENS[0], REDS[2], BLUES[0]], bookmaker: [...BLUES, GREENS[1], REDS[1]], florist: [...PASTELS, ...GREENS, PLUMS[2]],
  opticians: [...BLUES, ...PALES, DARKS[0]], greengrocer: GREENS, 'clothes shop': [...DARKS, ...PALES, ...PLUMS],
  'hardware shop': [...BLUES, ...WARM, GREENS[0]], boutique: [...PASTELS, ...PALES, ...PLUMS], fishmonger: [...BLUES, PALES[2]],
  'dry cleaner': [...BLUES, PALES[1]], 'electrical shop': [...DARKS, ...BLUES, WARM[1]], 'shoe shop': [...DARKS, ...REDS, PALES[0]],
  bookshop: [...GREENS, ...BLUES, REDS[2], DARKS[1]], jeweller: [DARKS[0], BLUES[0], GREENS[0], PLUMS[0]], 'toy shop': [...WARM, BLUES[2], REDS[1]],
  'furniture shop': [...DARKS, ...GREENS, PALES[0]], 'department store': [DARKS[0], GREENS[0], BLUES[0]],
  // offices that serve the public
  bank: [...BLUES, ...GREENS, REDS[2]], 'estate agents': [...BLUES, ...PLUMS, GREENS[1], PALES[0]], 'travel agents': [BLUES[1], BLUES[2], WARM[0], REDS[1], WARM[2]],
};
const ANY = [...DARKS, ...BLUES, ...GREENS];
const PALE_INK = '#f5ecd2', GOLD_INK = '#e2bd62', DARK_INK = '#23262b';

/** How bright a colour looks, 0-255: it needs dark lettering from PALE up, and gold shows only on one below DEEP. */
function brightness(colour: string): number {
  const n = parseInt(colour.slice(1), 16);
  return 0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255);
}
const PALE = 135, DEEP = 75;

/** A shop's paint and its lettering. */
export function paintFor(trade: string, rng: Rng): Pick<ShopFront, 'paint' | 'ink' | 'serif'> {
  const paint = rng.pick(SHOP_PAINTS[trade] ?? ANY);
  const gilt = rng.next() < 0.3, serif = rng.next() < 0.45, bright = brightness(paint);
  return { paint, ink: bright >= PALE ? DARK_INK : gilt && bright < DEEP ? GOLD_INK : PALE_INK, serif };
}

/** The end of the front given over to the door of the flats, and that door's middle from the end (m). */
const FLAT_BAY = 1.5, FLAT_AT = 0.78, EDGE = 0.08;

/** One in how many shops of a trade have an awning. */
const AWNINGS: Record<string, number> = { greengrocer: 1.5, baker: 2, florist: 2, cafe: 2, butcher: 2, fishmonger: 2, grocer: 3, boutique: 4, 'toy shop': 4, newsagent: 5 };
const STRIPE = '#efe9da', STRIPE_ON_PALE = ['#a5423a', '#3f6f5a', '#35597d'];

/** A shop's front. The door is in the middle, where the building's one door is. */
export function shopFrontOf(city: City, plot: Plot, trade: string): Omit<ShopFront, 'flat'> & { flat: { at: Vec2 } | null } {
  const rng = makeRng(deriveSeed(plot.seed ^ deriveSeed(city.seed, 'street'), 'shopfront'));
  const [a, b] = plot.footprint, len = dist(a, b);
  const colours = paintFor(trade, rng), last = rng.next() < 0.5;
  const turn = rng.int(0, 3), awned = rng.next() * (AWNINGS[trade] ?? Infinity) < 1, second = rng.pick(STRIPE_ON_PALE), hung = rng.next();
  const at = last ? len - FLAT_AT : FLAT_AT;
  return {
    trade, ...colours, door: len / 2,
    from: plot.dwellings > 0 && !last ? FLAT_BAY : EDGE,
    to: plot.dwellings > 0 && last ? len - FLAT_BAY : len - EDGE,
    flat: plot.dwellings > 0 ? { at: { x: a.x + ((b.x - a.x) * at) / len, y: a.y + ((b.y - a.y) * at) / len } } : null,
    turn, awning: !awned ? null : brightness(colours.paint) >= PALE ? second : STRIPE,
    hangs: trade === 'hairdresser' && hung < 0.45 ? 'pole' : trade === 'chemist' && hung < 0.8 ? 'cross' : null,
  };
}
