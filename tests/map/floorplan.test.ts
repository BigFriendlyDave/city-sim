import { describe, expect, it } from 'vitest';
import { floorSvg, ROOM_LABELS, roomLabels } from '../../src/map/floorplan';
import type { HomeView } from '../../src/homes/types';

const view = (over: Partial<HomeView> = {}): HomeView => ({
  outline: { x: 0, y: 0, w: 6, h: 8 },
  floors: [0],
  rooms: [
    { id: 'r0', kind: 'kitchen_living', floor: 0, rect: { x: 0, y: 0, w: 6, h: 4 }, sleeps: [] },
    { id: 'r1', kind: 'bedroom', floor: 0, rect: { x: 0, y: 4, w: 6, h: 4 }, sleeps: [0] },
  ],
  doors: [{ floor: 0, x: 3, y: 4, between: ['r0', 'r1'] }, { floor: 0, x: 0, y: 2, between: ['r0', 'stair'] }],
  kind: 'flat', frontage: 'close',
  furniture: [{ room: 'r1', kind: 'bed', rect: { x: 1, y: 5, w: 2, h: 2 }, occupants: [0] }, { room: 'r0', kind: 'sofa', rect: { x: 1, y: 1, w: 2, h: 1 } }],
  things: [],
  label: '1 Test Street, Flat 1', plotId: 'p1', dwelling: 0,
  people: [{ index: 0, id: 'p1.0.0', name: 'A <B> & C', age: 30 }],
  mentionLabels: {},
  ...over,
});

describe('floorSvg', () => {
  it('draws one rect per room with labels, furniture and door gaps', () => {
    const s = floorSvg(view(), 0, {});
    expect(s.match(/<rect data-room="r\d+"/g)).toHaveLength(2);
    expect(s).toContain('Kitchen / living');
    expect(s).toContain('Bedroom');
    expect(s.match(/class="furn"/g)).toHaveLength(2);
    expect(s.match(/class="door"/g)).toHaveLength(2);
  });
  it('draws only the rooms of the floor asked for', () => {
    const v = view({ floors: [0, 1], rooms: [...view().rooms, { id: 'r2', kind: 'bathroom', floor: 1, rect: { x: 0, y: 0, w: 3, h: 3 }, sleeps: [] }] });
    expect(floorSvg(v, 1, {}).match(/data-room="/g)).toHaveLength(1);
    expect(floorSvg(v, 0, {}).match(/data-room="/g)).toHaveLength(2);
  });
  it('scales a 6 x 8 m flat to fit a 360 px box', () => {
    const s = floorSvg(view(), 0, {});
    const w = Number(/<svg[^>]* width="([\d.]+)"/.exec(s)![1]), h = Number(/<svg[^>]* height="([\d.]+)"/.exec(s)![1]);
    expect(Math.max(w, h)).toBeLessThanOrEqual(360);
    expect(Math.max(w, h)).toBeGreaterThan(300);
    expect(w / h).toBeCloseTo(6 / 8, 1);
  });
  it('highlights the selected room only', () => {
    const s = floorSvg(view(), 0, { selectedRoom: 'r1' });
    expect(s.match(/class="room sel"/g)).toHaveLength(1);
    expect(/data-room="r1"[^>]*class="room sel"/.test(s)).toBe(true);
    expect(floorSvg(view(), 0, {})).not.toContain('room sel');
  });
  it('escapes text', () => {
    const s = floorSvg(view(), 0, {});
    expect(s).toContain('A &lt;B&gt; &amp; C');
    expect(s).not.toContain('<B>');
  });
  it('numbers rooms of a kind that occurs more than once (Bedroom 1, Bedroom 2), in plan order', () => {
    const v = view({ rooms: [
      { id: 'r0', kind: 'kitchen_living', floor: 0, rect: { x: 0, y: 0, w: 6, h: 4 }, sleeps: [] },
      { id: 'r1', kind: 'bedroom', floor: 0, rect: { x: 0, y: 4, w: 3, h: 4 }, sleeps: [0] },
      { id: 'r2', kind: 'bedroom', floor: 0, rect: { x: 3, y: 4, w: 3, h: 4 }, sleeps: [] },
    ] });
    expect(roomLabels(v)).toEqual({ r0: ROOM_LABELS.kitchen_living, r1: 'Bedroom 1', r2: 'Bedroom 2' });
    const svg = floorSvg(v, 0, {});
    expect(svg).toContain('>Bedroom 1</text>');
    expect(svg).toContain('>Bedroom 2</text>');
    expect(roomLabels(view())).toEqual({ r0: ROOM_LABELS.kitchen_living, r1: 'Bedroom' });
  });
});
