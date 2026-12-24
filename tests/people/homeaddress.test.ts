import { describe, it, expect } from 'vitest';
import { formatAddress, homeAddress } from '../../src/gen/addressing';
import { dwellingLabel } from '../../src/people/query';
import type { Plot } from '../../src/model/types';

const host = (dwellings: number): Plot => ({
  id: 'h', streetId: 's1', side: 1, s0: 0, s1: 16, districtId: 0, type: 'shop_with_flats', seed: 7, footprint: [],
  address: { street: 'Aberness Street', number: 17, name: 'Aberness Station' }, dwellings, businessUnits: 1,
  entrance: { stop: 'r1', line: 'rail', door: { x: 0, y: 0 } },
});

describe('a home above a station', () => {
  it('is not addressed by the station name, however many homes there are', () => {
    expect(dwellingLabel(host(1), 0)).toBe('17 Aberness Street');
    expect(dwellingLabel(host(2), 1)).toBe('Flat 2, 17 Aberness Street');
    expect(homeAddress(host(1))).toBe('17 Aberness Street');
  });

  it('leaves the station premises and other names alone', () => {
    expect(formatAddress(host(1))).toBe('Aberness Station, 17 Aberness Street');
    const { entrance: _, ...plain } = host(1);
    expect(homeAddress({ ...plain, address: { street: 'Dock Street', number: 3, name: 'Wharf House' } })).toBe('Wharf House, 3 Dock Street');
  });
});
