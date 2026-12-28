import { describe, expect, it } from 'vitest';
import { dist } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { RETAIL_TRADES } from '../../src/gen/businessdata';
import { DOOR_W, lookOf } from '../../src/street/looks';
import { SHOP_PAINTS } from '../../src/street/shops';

const city = generateCity(4, { size: 4000 });
const shops = city.plots.filter((p) => p.type === 'shop' || p.type === 'shop_with_flats');

const light = (c: string): number => {
  const n = parseInt(c.slice(1), 16);
  const [r, g, b] = [n >> 16, (n >> 8) & 255, n & 255].map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

describe('shop fronts', () => {
  it('has paint for every trade, and lettering that can be read on it', () => {
    for (const t of RETAIL_TRADES) {
      expect(SHOP_PAINTS[t], t).toBeDefined();
      for (const c of SHOP_PAINTS[t]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    }
    const inks = new Set<string>();
    for (const p of shops) {
      const s = lookOf(city, p)!.shop;
      if (!s) continue;
      inks.add(s.ink);
      const [a, b] = [light(s.paint), light(s.ink)];
      expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), `${s.ink} on ${s.paint}`).toBeGreaterThan(3);
    }
    expect(inks.size).toBe(3);
  });

  it('gives every shop a front with its name, trade and one door in the middle, and nothing else one', () => {
    const trades = new Map(city.businesses.map((b) => [b.plotId, b]));
    let both = 0;
    for (const p of city.plots) {
      const look = lookOf(city, p);
      if (!look) continue;
      const is = (p.type === 'shop' || p.type === 'shop_with_flats') && !p.entrance;
      expect(look.shop !== null, p.id).toBe(is);
      if (!look.shop) continue;
      const s = look.shop, [a, b] = p.footprint, len = dist(a, b);
      expect(s.trade).toBe(trades.get(p.id)!.trade);
      expect(look.sign).toBe(trades.get(p.id)!.name);
      expect(look.doors.length).toBe(1);
      expect(dist(look.doors[0].at, a)).toBeCloseTo(s.door, 6);
      // the front stays on the building, with a window's room on each side of its door
      expect(s.from).toBeGreaterThan(0);
      expect(s.to).toBeLessThan(len);
      expect(s.door - DOOR_W / 2 - s.from).toBeGreaterThan(0.5);
      expect(s.to - s.door - DOOR_W / 2).toBeGreaterThan(0.5);
      expect(s.flat !== null).toBe(p.dwellings > 0);
      if (!s.flat) continue;
      both++;
      // the door to the flats is on the front too, clear of the shop's
      const at = dist(s.flat.at, a);
      expect(at + dist(s.flat.at, b)).toBeCloseTo(len, 6);
      expect(at - DOOR_W / 2).toBeGreaterThan(0.1);
      expect(at + DOOR_W / 2).toBeLessThan(len - 0.1);
      expect(at + DOOR_W / 2 < s.from || at - DOOR_W / 2 > s.to).toBe(true);
    }
    expect(both).toBeGreaterThan(100);
  });

  it('hangs a pole only at a hairdresser and a cross only at a chemist, and awnings where goods want shade', () => {
    const n = { pole: 0, cross: 0, awning: 0 };
    for (const p of shops) {
      const s = lookOf(city, p)!.shop;
      if (!s) continue;
      if (s.hangs) { n[s.hangs]++; expect(s.trade).toBe(s.hangs === 'pole' ? 'hairdresser' : 'chemist'); }
      if (s.awning) { n.awning++; expect(s.awning).not.toBe(s.paint); expect(['pub', 'bookmaker', 'chemist', 'hairdresser']).not.toContain(s.trade); }
      expect([0, 1, 2, 3]).toContain(s.turn);
    }
    for (const v of Object.values(n)) expect(v).toBeGreaterThan(5);
    expect(n.awning).toBeLessThan(shops.length / 3);
  });

  it('paints a street in many colours', () => {
    const paints = new Set(shops.slice(0, 60).map((p) => lookOf(city, p)!.shop?.paint));
    expect(paints.size).toBeGreaterThan(15);
  });
});
