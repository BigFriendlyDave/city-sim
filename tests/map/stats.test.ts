import { describe, expect, it } from 'vitest';
import { makeStatsLine, TRANSIT_FAILED_NOTE } from '../../src/map/stats';
import type { City } from '../../src/model/types';

const stats = { residents: 1234.4, dwellings: 600, plots: 300, genMs: 2500 } as City['stats'];

describe('stats line', () => {
  it('keeps "timetables unavailable" when the line is rewritten later (the people register arriving)', () => {
    const s = makeStatsLine();
    expect(s.text(stats)).toBe('1,234 residents · 600 dwellings · 300 plots · generated in 2.5 s');
    s.fail('network failed');
    expect(s.failed()).toBe(true);
    expect(s.text(stats).endsWith(TRANSIT_FAILED_NOTE)).toBe(true);
    expect(s.text(stats)).toContain('timetables unavailable');
    expect(s.title()).toBe('network failed');
    // a second rewrite still carries it, once
    expect(s.text(stats).split('timetables unavailable').length).toBe(2);
  });
  it('forgets the failure when a new city starts', () => {
    const s = makeStatsLine();
    s.fail('');
    expect(s.failed()).toBe(true);
    s.reset();
    expect(s.failed()).toBe(false);
    expect(s.text(stats)).not.toContain('timetables unavailable');
    expect(s.title()).toBe('');
  });
});
