import { describe, expect, it } from 'vitest';
import { LIST_COLLAPSE_OVER, OCCUPATION_LABELS, mergeResults, occupationLabel, plotIdOfPerson, staffLabel, workplaceLabel } from '../../src/map/peoplepanel';
import { OCCUPATIONS } from '../../src/people/types';
import type { SearchResult } from '../../src/map/search';

const r = (label: string, personId?: string): SearchResult => ({ label, at: { x: 0, y: 0 }, personId });

describe('peoplepanel helpers', () => {
  it('finds the plot of a person id', () => {
    expect(plotIdOfPerson('p12.3.1')).toBe('p12');
    expect(plotIdOfPerson('a.b.0.2')).toBe('a.b');
    expect(plotIdOfPerson('odd')).toBe('odd');
  });
  it('puts people after places and caps them at 8', () => {
    const places = [r('A'), r('B')];
    const people = Array.from({ length: 12 }, (_, i) => r(`P${i}`, `x.${i}.0`));
    const out = mergeResults(places, people);
    expect(out.length).toBe(10);
    expect(out.slice(0, 2)).toEqual(places);
    expect(out[2].label).toBe('P0');
    expect(mergeResults(places, [])).toEqual(places);
  });
  it('collapses lists over 12, as flats do', () => { expect(LIST_COLLAPSE_OVER).toBe(12); });
  it('labels a staff count', () => { expect(staffLabel(1)).toBe('1 staff'); expect(staffLabel(1234)).toBe('1,234 staff'); });
  it('labels every occupation in plain words', () => {
    expect(occupationLabel('worker')).toBe('Working');
    expect(occupationLabel('pupil')).toBe('Pupil');
    expect(occupationLabel('student')).toBe('Student');
    expect(occupationLabel('retired')).toBe('Retired');
    expect(occupationLabel('not_working')).toBe('Not working');
    expect(occupationLabel('infant')).toBe('Pre-school');
    expect(Object.keys(OCCUPATION_LABELS).sort()).toEqual([...OCCUPATIONS].sort());
  });
  it('labels a workplace: the university for a campus building, else the trade', () => {
    const w = { businessId: 'b', name: 'Main Building', trade: 'university', plotId: 'p', jobTitle: 'lecturer' };
    expect(workplaceLabel({ ...w, university: 'University of Kelvinbrae' })).toBe('University of Kelvinbrae — Main Building');
    expect(workplaceLabel({ ...w, name: 'Reid & Co', trade: 'solicitors' })).toBe('Reid & Co (solicitors)');
  });
});
