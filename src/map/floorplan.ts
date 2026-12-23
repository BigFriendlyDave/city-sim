import type { HomeView, Rect, RoomKind } from '../homes/types';

/** Side of the square the plan is scaled to fit, in px. */
export const PLAN_BOX = 360;

export const ROOM_LABELS: Readonly<Record<RoomKind, string>> = {
  living: 'Living room', kitchen: 'Kitchen', kitchen_living: 'Kitchen / living', bedroom: 'Bedroom', study_bedroom: 'Study bedroom',
  bathroom: 'Bathroom', hall: 'Hall', dining: 'Dining room', utility: 'Utility', box_room: 'Box room',
};

/** Each room's label; a kind that occurs more than once in the home is numbered in plan order ("Bedroom 1", "Bedroom 2"). */
export function roomLabels(view: Pick<HomeView, 'rooms'>): Record<string, string> {
  const total = new Map<RoomKind, number>(), seen = new Map<RoomKind, number>();
  for (const r of view.rooms) total.set(r.kind, (total.get(r.kind) ?? 0) + 1);
  const out: Record<string, string> = {};
  for (const r of view.rooms) {
    const base = ROOM_LABELS[r.kind] ?? r.kind;
    const k = (seen.get(r.kind) ?? 0) + 1;
    seen.set(r.kind, k);
    out[r.id] = (total.get(r.kind) ?? 0) > 1 ? `${base} ${k}` : base;
  }
  return out;
}

const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const n = (v: number): string => String(Math.round(v * 100) / 100);

/** A furniture kind as shown: "double_bed" -> "double bed". */
export const furnitureLabel = (kind: string): string => kind.replace(/_/g, ' ');

/** One floor of a home as an SVG string, scaled to fit a PLAN_BOX square. Rooms carry `data-room`; furniture and doors are drawn over them. */
export function floorSvg(view: HomeView, floor: number, opts: { selectedRoom?: string; labels?: Record<string, string> }): string {
  const o = view.outline;
  const s = Math.min(PLAN_BOX / o.w, PLAN_BOX / o.h);
  const X = (x: number): number => (x - o.x) * s, Y = (y: number): number => (y - o.y) * s;
  const box = (r: Rect): string => `x="${n(X(r.x))}" y="${n(Y(r.y))}" width="${n(r.w * s)}" height="${n(r.h * s)}"`;
  const rooms = view.rooms.filter((r) => r.floor === floor);
  const ids = new Set(rooms.map((r) => r.id));
  const labels = opts.labels ?? roomLabels(view);
  const out: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${n(o.w * s)}" height="${n(o.h * s)}" viewBox="0 0 ${n(o.w * s)} ${n(o.h * s)}" font-family="sans-serif">`];
  for (const r of rooms) {
    const sel = opts.selectedRoom === r.id;
    out.push(`<rect data-room="${esc(r.id)}" class="room${sel ? ' sel' : ''}" ${box(r.rect)} fill="${sel ? '#fff1b8' : '#f6f2e4'}" stroke="#555" stroke-width="2"/>`);
  }
  for (const f of view.furniture) {
    if (!ids.has(f.room)) continue;
    const who = (f.occupants ?? []).map((i) => view.people.find((p) => p.index === i)?.name).filter((x): x is string => !!x);
    const title = furnitureLabel(f.kind) + (who.length ? ` — ${who.join(', ')}` : '');
    out.push(`<rect class="furn" data-kind="${esc(f.kind)}" ${box(f.rect)} fill="#d9cfb4" stroke="#8a7f62" stroke-width="1" pointer-events="none"><title>${esc(title)}</title></rect>`);
  }
  for (const d of view.doors) {
    if (d.floor !== floor) continue;
    // the wall the door is in runs vertically when the point sits on a room's left or right edge
    const vertical = rooms.some((r) => (Math.abs(d.x - r.rect.x) < 0.01 || Math.abs(d.x - r.rect.x - r.rect.w) < 0.01) && d.y > r.rect.y && d.y < r.rect.y + r.rect.h);
    const half = 0.45 * s, cx = X(d.x), cy = Y(d.y);
    const [x1, y1, x2, y2] = vertical ? [cx, cy - half, cx, cy + half] : [cx - half, cy, cx + half, cy];
    out.push(`<line class="door" x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" stroke="#fffdf7" stroke-width="4" pointer-events="none"/>`);
  }
  for (const r of rooms) {
    const fs = Math.max(9, Math.min(12, r.rect.h * s / 4));
    out.push(`<text x="${n(X(r.rect.x + r.rect.w / 2))}" y="${n(Y(r.rect.y) + fs + 3)}" font-size="${n(fs)}" text-anchor="middle" fill="#333" pointer-events="none">${esc(labels[r.id])}</text>`);
  }
  out.push('</svg>');
  return out.join('');
}
