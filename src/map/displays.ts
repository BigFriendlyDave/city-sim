// What is in the shop windows: one picture for each sort of shop, drawn in code from simple shapes, two panes wide. A
// picture is made only when a shop of its sort is in view, and every shop of that sort shares it.
import { makeRng } from '../core/rng';
import type { Rng } from '../core/rng';

export type Display = 'plain' | 'bread' | 'fruit' | 'tins' | 'papers' | 'flowers' | 'meat' | 'fish' | 'bottles' | 'chemist' | 'books' | 'shoes'
  | 'clothes' | 'rail' | 'cafe' | 'takeaway' | 'salon' | 'frosted' | 'posters' | 'glasses' | 'electrical' | 'tools' | 'furniture' | 'jewels' | 'toys'
  | 'bank' | 'homes' | 'travel'
  /** Not a shop's: what is seen through the entrance of a shopping centre and of an office. */
  | 'hall' | 'lobby';

/** What each trade shows. */
export const DISPLAYS: Record<string, Display> = {
  newsagent: 'papers', takeaway: 'takeaway', grocer: 'tins', hairdresser: 'salon', cafe: 'cafe', baker: 'bread', chemist: 'chemist', butcher: 'meat',
  'off-licence': 'bottles', pub: 'frosted', bookmaker: 'posters', florist: 'flowers', opticians: 'glasses', greengrocer: 'fruit', 'clothes shop': 'clothes',
  'hardware shop': 'tools', boutique: 'clothes', fishmonger: 'fish', 'dry cleaner': 'rail', 'electrical shop': 'electrical', 'shoe shop': 'shoes',
  bookshop: 'books', jeweller: 'jewels', 'toy shop': 'toys', 'furniture shop': 'furniture', 'department store': 'clothes',
  bank: 'bank', 'estate agents': 'homes', 'travel agents': 'travel',
};
export const displayOf = (trade: string): Display => DISPLAYS[trade] ?? 'plain';

type Rgb = [number, number, number];
/** A pane's size as drawn (m), and the picture's in pixels: two panes side by side. */
const W = 1.4, H = 1.9;
export const DISPLAY_PX = { width: 384, height: 256 };
/** Each pixel is drawn as this many each way, then averaged, so that edges are smooth. */
const FINE = 2;

const rgb = (hex: string): Rgb => { const n = parseInt(hex.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const times = (c: Rgb, f: number): Rgb => [c[0] * f, c[1] * f, c[2] * f];

/** Shapes painted one over another, in metres, x from the left pane's edge and y from the sill. */
class Painter {
  readonly w = DISPLAY_PX.width * FINE;
  readonly h = DISPLAY_PX.height * FINE;
  readonly px = new Float32Array(this.w * this.h * 3);
  private kx = this.w / (2 * W);
  private ky = this.h / H;
  private fill(x0: number, x1: number, y0: number, y1: number, c: Rgb, inside: (x: number, y: number) => boolean): void {
    const i0 = Math.max(0, Math.round(x0 * this.kx)), i1 = Math.min(this.w, Math.round(x1 * this.kx));
    const j0 = Math.max(0, Math.round(y0 * this.ky)), j1 = Math.min(this.h, Math.round(y1 * this.ky));
    for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) {
      if (!inside((i + 0.5) / this.kx, (j + 0.5) / this.ky)) continue;
      const k = (j * this.w + i) * 3;
      this.px[k] = c[0]; this.px[k + 1] = c[1]; this.px[k + 2] = c[2];
    }
  }
  box(x: number, y: number, w: number, h: number, c: Rgb): void { this.fill(x, x + w, y, y + h, c, () => true); }
  /** An ellipse about (x, y). */
  oval(x: number, y: number, rx: number, ry: number, c: Rgb): void {
    this.fill(x - rx, x + rx, y - ry, y + ry, c, (a, b) => ((a - x) / rx) ** 2 + ((b - y) / ry) ** 2 <= 1);
  }
  /** Standing on y, `w0` wide at its foot and `w1` at its top. */
  taper(x: number, y: number, w0: number, w1: number, h: number, c: Rgb): void {
    const m = Math.max(w0, w1) / 2;
    this.fill(x - m, x + m, y, y + h, c, (a, b) => Math.abs(a - x) <= (w0 + ((w1 - w0) * (b - y)) / h) / 2);
  }
}

const WOOD = rgb('#8a6a48'), PALE = rgb('#e9e4d8'), DARK = rgb('#2b2724'), STEEL = rgb('#aeb4b8');
const BRIGHT = ['#c23b32', '#2f66a8', '#e0b030', '#3f8a4d', '#d9772e', '#7a4a92', '#e8e2d2', '#2d8c93'].map(rgb);
const SOFT = ['#c9a6a0', '#8fa5b8', '#d9c9a3', '#96ab90', '#ab8fa8', '#e4ddd0', '#5c6470'].map(rgb);

/** Shelves across both panes at these heights; `put` fills each from left to right and says how far it got. */
function shelves(p: Painter, ys: number[], c: Rgb, put: (x: number, y: number, room: number) => number): void {
  ys.forEach((y, k) => {
    p.box(0, y - 0.035, 2 * W, 0.035, c);
    const room = (ys[k + 1] ?? H) - y - 0.06;
    for (let x = 0.04; x < 2 * W - 0.06;) x += put(x, y, room);
  });
}

/** The things on show; the wall and floor are there already. */
const DRAW: Record<Display, (p: Painter, r: Rng) => void> = {
  plain: () => {},
  bread: (p, r) => shelves(p, [0.12, 0.68, 1.2], WOOD, (x, y) => {
    const w = r.range(0.16, 0.34), c = times(rgb('#c58a45'), r.range(0.8, 1.15));
    if (r.next() < 0.22) { // a cake on a stand
      p.box(x + 0.12, y, 0.03, 0.1, STEEL); p.box(x, y + 0.1, 0.27, 0.02, PALE);
      p.box(x + 0.03, y + 0.12, 0.21, 0.12, r.pick(['#f0dcd4', '#6b432c', '#f3ead0'].map(rgb))); p.oval(x + 0.135, y + 0.26, 0.025, 0.025, BRIGHT[0]);
      return 0.33;
    }
    p.oval(x + w / 2, y + 0.07, w / 2, 0.075, c);
    for (let k = 1; k < 4; k++) p.box(x + (w * k) / 4 - 0.008, y + 0.08, 0.016, 0.045, times(c, 1.25));
    return w + 0.03;
  }),
  fruit: (p, r) => {
    for (const [row, y] of [0.95, 0.5, 0.08].entries()) for (let k = 0; k < 6; k++) {
      const x = (k * W) / 3 + 0.02, w = W / 3 - 0.04, c = r.pick(['#c8372d', '#e08a24', '#e3c33a', '#6d9b3a', '#3f6e33', '#7b3a5c', '#d9d2b0'].map(rgb));
      p.box(x, y, w, 0.4, times(c, 0.5));
      for (let j = 0; j < 4; j++) for (let i = 0; i < 5; i++) p.oval(x + ((i + (j & 1 ? 0.8 : 0.4)) * w) / 5.3, y + 0.15 + j * 0.075, 0.048, 0.05, times(c, r.range(0.85, 1.12)));
      p.box(x, y, w, 0.13, times(WOOD, 0.9 + 0.08 * row));
      p.box(x + w / 2 - 0.06, y + 0.02, 0.12, 0.09, PALE);
    }
  },
  tins: (p, r) => shelves(p, [0.1, 0.52, 0.94, 1.36], PALE, (x, y, room) => {
    const c = r.pick(BRIGHT), n = r.int(2, 4), tin = r.next() < 0.5, w = tin ? 0.085 : r.range(0.1, 0.16), h = tin ? 0.13 : Math.min(room, r.range(0.2, 0.3));
    for (let k = 0; k < n; k++) for (let j = 0; j < (tin ? 2 : 1); j++) {
      p.box(x + k * w, y + j * h, w - 0.008, h - 0.008, c);
      p.box(x + k * w, y + (j + 0.35) * h, w - 0.008, h * 0.3, PALE);
    }
    return n * w + 0.03;
  }),
  papers: (p, r) => shelves(p, [0.1, 0.5, 0.9, 1.3], times(WOOD, 0.7), (x, y, room) => {
    const w = 0.2, h = Math.min(room, 0.29);
    p.box(x, y, w, h, r.pick([...BRIGHT, ...SOFT]));
    p.box(x + 0.015, y + h - 0.065, w - 0.03, 0.045, r.next() < 0.5 ? PALE : BRIGHT[0]);
    p.oval(x + 0.1, y + 0.1, 0.055, 0.07, r.pick(SOFT));
    return w + 0.025;
  }),
  flowers: (p, r) => {
    for (const [y, d] of [[0.62, 0.8], [0.02, 1]]) for (let x = 0.2; x < 2 * W; x += 0.35) {
      const at = x + r.range(-0.04, 0.04), c = r.pick(['#d8465a', '#f0c23c', '#f2eee4', '#b26bb8', '#ee8b52', '#e79ab4'].map(rgb));
      for (let k = 0; k < 16; k++) p.oval(at + r.range(-0.16, 0.16), y + r.range(0.3, 0.6), 0.05, 0.035, times(rgb('#3f7a3c'), r.range(0.6, 1.1) * d));
      for (let k = 0; k < 13; k++) { const u = at + r.range(-0.15, 0.15), v = y + r.range(0.38, 0.7); p.oval(u, v, 0.042, 0.044, times(c, d)); p.oval(u, v, 0.014, 0.015, times(c, 0.6)); }
      p.taper(at, y, 0.17, 0.25, 0.32, times(STEEL, d));
    }
  },
  meat: (p, r) => {
    p.box(0, 1.6, 2 * W, 0.03, STEEL);
    for (let x = 0.16; x < 2 * W; x += r.range(0.2, 0.32)) {
      const c = times(rgb('#a8443c'), r.range(0.8, 1.2));
      p.box(x - 0.005, 1.5, 0.01, 0.12, STEEL);
      if (r.next() < 0.5) { p.oval(x, 1.3, 0.08, 0.22, c); p.oval(x + 0.02, 1.2, 0.035, 0.08, rgb('#ead2c4')); }
      else for (let k = 0; k < 5; k++) p.oval(x, 1.46 - k * 0.1, 0.035, 0.055, times(c, 1.15));
    }
    p.box(0, 0.05, 2 * W, 0.5, PALE);
    for (let x = 0.05; x < 2 * W - 0.2; x += 0.35) {
      p.box(x, 0.36, 0.31, 0.12, rgb('#f7f7f4'));
      for (let k = 0; k < 4; k++) p.oval(x + 0.05 + k * 0.07, 0.45, 0.045, 0.05, times(rgb('#b84a43'), r.range(0.8, 1.15)));
      p.box(x + 0.1, 0.24, 0.1, 0.08, BRIGHT[3]);
    }
  },
  fish: (p, r) => {
    p.box(0, 0.05, 2 * W, 0.9, rgb('#dfe9ee'));
    for (let k = 0; k < 160; k++) p.oval(r.range(0, 2 * W), r.range(0.1, 0.95), 0.03, 0.025, times(rgb('#f4f9fb'), r.range(0.86, 1)));
    for (const y of [0.76, 0.5, 0.24]) for (let x = 0.2; x < 2 * W; x += r.range(0.33, 0.42)) {
      const c = r.pick(['#8fa3ad', '#6f8796', '#d58f77', '#a9b0a4'].map(rgb));
      p.oval(x, y, 0.14, 0.05, c); p.oval(x, y - 0.02, 0.11, 0.025, times(c, 1.25)); p.oval(x + 0.15, y, 0.035, 0.055, times(c, 0.8)); p.oval(x - 0.1, y + 0.01, 0.01, 0.012, DARK);
    }
    p.box(0.3, 1.25, 0.8, 0.35, rgb('#24506e')); p.oval(0.7, 1.42, 0.22, 0.08, PALE); p.taper(0.95, 1.36, 0.1, 0.16, 0.13, PALE);
  },
  bottles: (p, r) => shelves(p, [0.1, 0.68, 1.24], times(WOOD, 0.75), (x, y) => {
    const c = r.pick(['#2f5a35', '#5a2030', '#7a4b1e', '#b9c7bd', '#c79a3a'].map(rgb)), n = r.int(2, 4), h = r.range(0.24, 0.3);
    for (let k = 0; k < n; k++) {
      const m = x + 0.045 + k * 0.095;
      p.box(m - 0.038, y, 0.076, h, c); p.taper(m, y + h, 0.076, 0.026, 0.06, c); p.box(m - 0.013, y + h + 0.06, 0.026, 0.09, times(c, 0.8));
      p.box(m - 0.034, y + 0.07, 0.068, 0.1, PALE);
    }
    return n * 0.095 + 0.03;
  }),
  chemist: (p, r) => {
    shelves(p, [0.1, 0.55, 1.0], PALE, (x, y) => {
      const c = r.pick(['#ffffff', '#cfe3ea', '#dcead9', '#5b9ab5', '#4f9d74', '#e6b8b8'].map(rgb)), w = r.range(0.07, 0.15), h = r.range(0.12, 0.28);
      p.box(x, y, w, h, times(c, 0.94)); p.box(x, y + h * 0.4, w, h * 0.18, r.pick([BRIGHT[1], BRIGHT[3], BRIGHT[7]]));
      return w + 0.02;
    });
    p.box(0, 1.41, 2 * W, 0.035, PALE);
    // the old coloured jars
    for (const [k, c] of ['#c0392f', '#2f7fb0', '#3b9a5c', '#d9a52c'].entries()) {
      const x = 0.35 + k * 0.7;
      p.oval(x, 1.56, 0.1, 0.12, rgb(c)); p.box(x - 0.025, 1.66, 0.05, 0.08, rgb(c)); p.oval(x, 1.77, 0.035, 0.04, PALE); p.oval(x - 0.035, 1.59, 0.018, 0.04, PALE);
    }
  },
  books: (p, r) => {
    shelves(p, [0.62, 1.02, 1.42], WOOD, (x, y, room) => {
      const w = r.range(0.025, 0.055), h = Math.min(room, r.range(0.2, 0.3)), c = times(r.pick([...BRIGHT, ...SOFT]), r.range(0.65, 1));
      p.box(x, y, w, h, c); p.box(x, y + h * 0.7, w, 0.018, times(c, 1.4));
      return w + 0.004;
    });
    for (let x = 0.08; x < 2 * W - 0.2; x += 0.3) {
      const c = r.pick(BRIGHT);
      p.box(x, 0.12, 0.23, 0.33, c); p.box(x + 0.03, 0.33, 0.17, 0.05, times(PALE, 0.95)); p.oval(x + 0.115, 0.22, 0.05, 0.06, r.pick(SOFT));
    }
  },
  shoes: (p, r) => {
    for (const y of [1.12, 0.62, 0.12]) {
      p.box(0, y - 0.05, 2 * W, 0.05, PALE);
      for (let x = 0.08; x < 2 * W - 0.25; x += 0.33) {
        const c = r.pick(['#2a2422', '#6b3d22', '#8a2f2f', '#c9a477', '#33475e', '#e6e0d4'].map(rgb));
        if (r.next() < 0.3) { p.box(x, y + 0.02, 0.1, 0.3, c); p.oval(x + 0.13, y + 0.055, 0.12, 0.05, c); p.box(x, y, 0.24, 0.02, DARK); continue; }
        for (const d of [0.05, 0]) {
          const k = times(c, d ? 0.75 : 1);
          p.oval(x + 0.13 + d, y + 0.05 + d / 2, 0.12, 0.045, k); p.taper(x + 0.06 + d, y + 0.04 + d / 2, 0.12, 0.09, 0.08, k);
          p.box(x + 0.01 + d, y + d / 2, 0.24, 0.018, DARK);
        }
      }
    }
  },
  clothes: (p, r) => {
    for (let k = 0; k < 4; k++) {
      const x = 0.35 + k * 0.7, c = times(r.pick([...BRIGHT, ...SOFT]), 0.95), skin = rgb('#d9cdbd'), y = 0.12;
      p.box(x - 0.015, y, 0.03, 0.4, STEEL); p.oval(x, y, 0.14, 0.03, STEEL);
      p.oval(x, y + 1.46, 0.07, 0.095, skin); p.box(x - 0.03, y + 1.3, 0.06, 0.1, skin);
      if (r.next() < 0.5) { p.taper(x, y + 0.35, 0.46, 0.2, 0.55, c); p.taper(x, y + 0.88, 0.2, 0.36, 0.46, c); }
      else { const t = r.pick(SOFT); p.box(x - 0.13, y + 0.1, 0.115, 0.8, times(t, 0.6)); p.box(x + 0.015, y + 0.1, 0.115, 0.8, times(t, 0.6)); p.taper(x, y + 0.75, 0.32, 0.4, 0.58, c); }
      for (const s of [-1, 1]) p.box(x + s * 0.2 - 0.035, y + 0.75, 0.07, 0.55, times(c, 0.85));
      p.box(x - 0.1, y + 0.86, 0.2, 0.03, times(c, 0.6));
    }
  },
  rail: (p, r) => {
    for (const y of [1.62, 0.86]) {
      p.box(0, y, 2 * W, 0.025, STEEL);
      for (let x = 0.08; x < 2 * W; x += 0.115) { const c = times(r.pick([...SOFT, rgb('#2f3440'), PALE]), r.range(0.8, 1)); p.box(x - 0.004, y - 0.03, 0.008, 0.05, STEEL); p.taper(x, y - 0.62, 0.105, 0.07, 0.6, c); }
    }
  },
  cafe: (p, r) => {
    p.box(0, 1.05, 2 * W, 0.4, times(DARK, 1.3));
    for (let x = 0.1; x < 2 * W; x += 0.7) { p.box(x, 1.12, 0.5, 0.27, DARK); for (let k = 0; k < 4; k++) p.box(x + 0.05, 1.17 + k * 0.05, r.range(0.2, 0.38), 0.014, PALE); }
    for (const x of [0.35, 1.05, 1.75, 2.45]) { p.box(x - 0.005, 1.65, 0.01, 0.25, DARK); p.taper(x, 1.52, 0.2, 0.06, 0.14, rgb('#d8a43a')); p.oval(x, 1.52, 0.05, 0.025, rgb('#fff0c0')); }
    for (const x of [0.7, 2.1]) {
      for (const s of [-1, 1]) { const c = times(WOOD, 0.8); p.box(x + s * 0.44 - 0.02, 0.05, 0.04, 0.85, c); p.box(x + s * 0.36 - 0.1, 0.42, 0.2, 0.04, c); p.box(x + s * 0.28 - 0.015, 0.05, 0.03, 0.4, c); }
      p.box(x - 0.02, 0.05, 0.04, 0.6, DARK); p.box(x - 0.3, 0.65, 0.6, 0.035, times(WOOD, 1.25));
      p.taper(x - 0.12, 0.685, 0.05, 0.08, 0.07, PALE); p.taper(x + 0.13, 0.685, 0.05, 0.08, 0.07, PALE); p.box(x - 0.02, 0.685, 0.03, 0.12, BRIGHT[3]); p.oval(x - 0.005, 0.83, 0.035, 0.035, BRIGHT[0]);
    }
  },
  takeaway: (p, r) => {
    for (let k = 0; k < 4; k++) {
      const x = 0.04 + k * 0.7;
      p.box(x, 1.2, 0.62, 0.55, rgb('#f3d98a')); p.box(x, 1.64, 0.62, 0.11, BRIGHT[0]);
      for (let j = 0; j < 5; j++) { p.box(x + 0.05, 1.25 + j * 0.075, r.range(0.2, 0.36), 0.025, DARK); p.box(x + 0.49, 1.25 + j * 0.075, 0.08, 0.025, BRIGHT[0]); }
    }
    p.box(0, 0.05, 2 * W, 0.65, STEEL); p.box(0, 0.7, 2 * W, 0.05, times(STEEL, 1.25)); p.box(0, 0.75, 2 * W, 0.24, rgb('#f2c470'));
    for (let x = 0.12; x < 2 * W; x += 0.19) p.oval(x, 0.82, 0.08, 0.05, times(rgb('#b9772f'), r.range(0.8, 1.15)));
    p.box(0, 0.98, 2 * W, 0.03, STEEL);
  },
  salon: (p) => {
    for (const x of [0.7, 2.1]) {
      p.box(x - 0.32, 0.8, 0.64, 0.92, PALE); p.box(x - 0.28, 0.84, 0.56, 0.84, rgb('#a9c0cc')); p.taper(x - 0.1, 0.84, 0.1, 0.24, 0.84, rgb('#c4d6de'));
      p.box(x - 0.4, 0.72, 0.8, 0.05, WOOD);
      for (let k = 0; k < 5; k++) p.box(x + 0.02 + k * 0.07, 0.77, 0.045, 0.1 + 0.03 * (k % 3), BRIGHT[(k * 3) % 7]);
      p.box(x - 0.03, 0.05, 0.06, 0.3, STEEL); p.oval(x, 0.06, 0.2, 0.035, STEEL); p.box(x - 0.25, 0.32, 0.5, 0.12, times(DARK, 1.5)); p.box(x - 0.21, 0.42, 0.42, 0.48, times(DARK, 1.2));
    }
  },
  frosted: (p) => {
    p.box(0, 0, 2 * W, H, rgb('#c9c4ae'));
    for (let k = 0; k < 2; k++) {
      const x = k * W + W / 2, edge = rgb('#8f8b78');
      for (const [m, c] of [[0.1, edge], [0.13, rgb('#d8d3be')]] as [number, Rgb][]) p.box(k * W + m, m, W - 2 * m, H - 2 * m, c);
      p.oval(x, H / 2, 0.36, 0.5, edge); p.oval(x, H / 2, 0.33, 0.47, rgb('#b8b39d'));
      p.taper(x, H / 2 - 0.2, 0.2, 0.26, 0.34, rgb('#e6dfc4')); p.box(x + 0.12, H / 2 - 0.12, 0.09, 0.2, rgb('#e6dfc4')); p.box(x + 0.12, H / 2 - 0.08, 0.05, 0.12, rgb('#b8b39d')); p.oval(x, H / 2 + 0.15, 0.15, 0.05, rgb('#f5f0de'));
    }
  },
  posters: (p, r) => {
    p.box(0, 0, 2 * W, H, rgb('#33506b'));
    for (let k = 0; k < 4; k++) {
      const x = 0.05 + k * 0.7, c = BRIGHT[[3, 1, 0, 2][k]];
      p.box(x, 0.2, 0.6, 1.5, c); p.box(x + 0.05, 1.35, 0.5, 0.25, PALE); p.box(x + 0.09, 1.43, 0.42, 0.09, times(c, 0.7));
      if (k % 2) { p.oval(x + 0.3, 0.95, 0.19, 0.2, PALE); p.oval(x + 0.3, 0.95, 0.07, 0.075, DARK); for (const [a, b] of [[-0.13, 0.08], [0.13, 0.08], [0, -0.16]]) p.oval(x + 0.3 + a, 0.95 + b, 0.035, 0.04, DARK); }
      else { p.oval(x + 0.3, 0.95, 0.2, 0.085, rgb('#5a3420')); p.taper(x + 0.47, 0.96, 0.09, 0.06, 0.2, rgb('#5a3420')); p.oval(x + 0.5, 1.17, 0.08, 0.04, rgb('#5a3420')); for (const a of [0.14, 0.21, 0.39, 0.45]) p.box(x + a, 0.7, 0.03, 0.22, rgb('#5a3420')); }
      for (let j = 0; j < 3; j++) p.box(x + 0.08, 0.3 + j * 0.09, r.range(0.3, 0.44), 0.04, PALE);
    }
  },
  glasses: (p, r) => {
    p.box(0, 0, 2 * W, H, rgb('#dfe5e6'));
    for (const y of [1.3, 0.98, 0.66, 0.34]) {
      p.box(0.05, y - 0.07, 2 * W - 0.1, 0.02, STEEL);
      for (let x = 0.2; x < 2 * W; x += 0.27) {
        const c = r.pick(['#2a2422', '#7a4a28', '#8a2f3f', '#2f4a6b'].map(rgb));
        for (const s of [-1, 1]) { p.oval(x + s * 0.05, y, 0.046, 0.04, c); p.oval(x + s * 0.05, y, 0.035, 0.03, rgb('#bfd3dc')); }
        p.box(x - 0.012, y + 0.004, 0.024, 0.01, c);
      }
    }
    for (const [k, h] of [0.07, 0.05, 0.035].entries()) p.box(2.3 + k * 0.12, 1.55, h, h * 1.6, DARK);
  },
  electrical: (p, r) => {
    p.box(0, 0.66, 2 * W, 0.04, STEEL);
    for (const x of [0.08, 0.98, 1.92]) { p.box(x, 0.86, 0.8, 0.5, DARK); p.box(x + 0.03, 0.89, 0.74, 0.44, r.pick(['#3f7fae', '#4f9d74', '#c98a4a'].map(rgb))); p.taper(x + 0.4, 0.89, 0.6, 0.1, 0.24, times(PALE, 0.8)); p.box(x + 0.36, 0.7, 0.08, 0.16, DARK); }
    for (let k = 0; k < 4; k++) { const x = 0.06 + k * 0.7; p.box(x, 0.06, 0.52, 0.56, rgb('#eceeee')); if (k % 2) { p.oval(x + 0.26, 0.29, 0.17, 0.18, STEEL); p.oval(x + 0.26, 0.29, 0.12, 0.13, times(DARK, 1.8)); } else { p.box(x + 0.05, 0.12, 0.42, 0.3, DARK); p.box(x + 0.07, 0.44, 0.38, 0.02, STEEL); } p.box(x + 0.06, 0.53, 0.2, 0.05, STEEL); }
  },
  tools: (p, r) => {
    p.box(0, 0.72, 2 * W, 1.1, rgb('#b99a68'));
    for (let x = 0.14, k = 0; x < 2 * W; x += 0.22, k++) {
      const h = r.range(0.35, 0.7);
      p.box(x - 0.015, 1.62 - h, 0.03, h, times(WOOD, 0.7));
      if (k % 3 === 0) p.box(x - 0.08, 1.6, 0.16, 0.06, DARK); else if (k % 3 === 1) p.taper(x, 1.62 - h - 0.16, 0.12, 0.15, 0.2, STEEL); else p.box(x - 0.08, 1.62 - h - 0.05, 0.16, 0.07, STEEL);
    }
    shelves(p, [0.08], times(WOOD, 0.7), (x, y) => { const c = r.pick(BRIGHT); p.box(x, y, 0.22, 0.24, STEEL); p.box(x, y + 0.05, 0.22, 0.13, c); p.box(x + 0.01, y + 0.26, 0.2, 0.22, times(STEEL, 0.85)); p.box(x + 0.01, y + 0.3, 0.2, 0.12, r.pick(BRIGHT)); return 0.26; });
  },
  furniture: (p) => {
    for (const [x, c] of [[0.05, rgb('#4f6f6a')], [1.45, rgb('#a5604a')]] as [number, Rgb][]) {
      p.box(x, 0.15, 0.95, 0.35, c); p.box(x + 0.06, 0.45, 0.83, 0.32, times(c, 0.85)); p.box(x, 0.3, 0.12, 0.32, times(c, 1.12)); p.box(x + 0.83, 0.3, 0.12, 0.32, times(c, 1.12));
      p.box(x + 0.16, 0.46, 0.24, 0.2, rgb('#d9c17a')); for (const a of [0.06, 0.83]) p.box(x + a, 0.05, 0.05, 0.1, DARK);
      p.box(x + 1.13, 0.05, 0.025, 1.15, DARK); p.oval(x + 1.14, 0.06, 0.12, 0.025, DARK); p.taper(x + 1.14, 1.15, 0.34, 0.2, 0.26, rgb('#f6e3ae'));
      p.box(x + 0.15, 1.1, 0.62, 0.45, times(WOOD, 0.8)); p.box(x + 0.19, 1.14, 0.54, 0.37, rgb('#9db4b0')); p.taper(x + 0.46, 1.14, 0.5, 0.02, 0.2, rgb('#56705c'));
    }
  },
  jewels: (p, r) => {
    const velvet = rgb('#3a2340');
    p.box(0, 0, 2 * W, H, times(velvet, 0.8));
    for (const y of [0.1, 0.55, 1.0]) {
      p.box(0, y - 0.03, 2 * W, 0.04, rgb('#c9a858'));
      for (let x = 0.2; x < 2 * W; x += 0.36) {
        if (r.next() < 0.5) { p.taper(x, y, 0.13, 0.24, 0.24, PALE); p.box(x - 0.04, y + 0.24, 0.08, 0.1, PALE); for (let k = -3; k <= 3; k++) p.oval(x + k * 0.027, y + 0.11 + k * k * 0.012, 0.013, 0.014, rgb('#d9b548')); }
        else { p.box(x - 0.11, y + 0.01, 0.22, 0.15, times(velvet, 1.6)); for (let k = 0; k < 3; k++) { p.oval(x - 0.07 + k * 0.07, y + 0.08, 0.024, 0.026, rgb('#e2c15a')); p.oval(x - 0.07 + k * 0.07, y + 0.11, 0.012, 0.013, rgb('#f4fbff')); } }
      }
    }
  },
  toys: (p, r) => {
    for (const y of [0.1, 0.72, 1.28]) {
      p.box(0, y - 0.04, 2 * W, 0.04, BRIGHT[2]);
      for (let x = 0.18, k = r.int(0, 3); x < 2 * W - 0.05; x += 0.36, k++) {
        const c = r.pick(BRIGHT), fur = rgb('#a9763f');
        if (k % 4 === 0) { p.oval(x, y + 0.12, 0.1, 0.12, fur); p.oval(x, y + 0.29, 0.08, 0.08, fur); for (const s of [-1, 1]) { p.oval(x + s * 0.065, y + 0.355, 0.03, 0.032, fur); p.oval(x + s * 0.03, y + 0.31, 0.01, 0.012, DARK); } p.oval(x, y + 0.27, 0.035, 0.028, times(fur, 1.4)); }
        else if (k % 4 === 1) { for (let j = 0; j < 3; j++) p.box(x - 0.07 + (j % 2) * 0.02, y + j * 0.13, 0.13, 0.125, BRIGHT[(k + j * 2) % 6]); }
        else if (k % 4 === 2) { p.oval(x, y + 0.13, 0.12, 0.13, c); p.oval(x - 0.03, y + 0.16, 0.05, 0.055, PALE); }
        else { p.box(x - 0.13, y + 0.06, 0.26, 0.1, c); p.box(x - 0.13, y + 0.16, 0.1, 0.11, times(c, 0.75)); p.box(x + 0.06, y + 0.16, 0.04, 0.09, DARK); for (const a of [-0.08, 0.08]) p.oval(x + a, y + 0.05, 0.045, 0.048, DARK); }
      }
    }
  },
  bank: (p) => {
    p.box(0, 0, 2 * W, H, rgb('#cfd4d6'));
    for (const [k, c] of [BRIGHT[1], BRIGHT[3]].entries()) {
      const x = 0.12 + k * W;
      // a poster with a rising line of coins, and a cash desk under it
      p.box(x, 0.72, 0.62, 0.98, c); p.box(x + 0.06, 1.5, 0.5, 0.1, PALE); p.box(x + 0.06, 1.38, 0.34, 0.05, PALE);
      for (let j = 0; j < 4; j++) for (let i = 0; i <= j; i++) p.oval(x + 0.12 + j * 0.13, 0.82 + i * 0.075, 0.055, 0.032, times(rgb('#e8c04a'), 1 - 0.07 * (i % 2)));
      p.box(x + 0.72, 0.05, 0.46, 0.78, rgb('#8a6a48')); p.box(x + 0.68, 0.83, 0.54, 0.05, PALE); p.box(x + 0.72, 0.88, 0.46, 0.5, rgb('#b9d0d8')); p.box(x + 0.93, 0.88, 0.02, 0.5, STEEL);
      p.box(x, 0.05, 0.62, 0.52, times(DARK, 1.3)); p.box(x + 0.08, 0.32, 0.46, 0.18, rgb('#3f7fae')); p.box(x + 0.14, 0.14, 0.34, 0.1, STEEL);
    }
  },
  homes: (p, r) => {
    p.box(0, 0, 2 * W, H, rgb('#eceae2'));
    for (const y of [1.3, 0.76, 0.22]) for (let k = 0; k < 6; k++) {
      const x = 0.05 + k * 0.465, wall = r.pick(['#a35c45', '#d8cfb4', '#c9a46a', '#b0694d'].map(rgb));
      p.box(x, y, 0.38, 0.46, rgb('#ffffff')); p.box(x + 0.02, y + 0.17, 0.34, 0.27, rgb('#a9cbe2')); p.box(x + 0.02, y + 0.17, 0.34, 0.06, rgb('#6f9a55'));
      p.box(x + 0.09, y + 0.2, 0.2, 0.12, wall); p.taper(x + 0.19, y + 0.32, 0.25, 0.08, 0.07, rgb('#5a4a48')); p.box(x + 0.17, y + 0.2, 0.04, 0.07, DARK);
      for (const a of [0.11, 0.24]) p.box(x + a, y + 0.25, 0.035, 0.04, rgb('#33475e'));
      p.box(x + 0.03, y + 0.1, r.range(0.18, 0.3), 0.035, BRIGHT[1]); p.box(x + 0.03, y + 0.04, 0.26, 0.02, rgb('#9a9a94'));
    }
  },
  travel: (p, r) => {
    p.box(0, 0, 2 * W, H, rgb('#e8eef0'));
    for (let k = 0; k < 4; k++) {
      const x = 0.05 + k * 0.7;
      p.box(x, 0.62, 0.6, 1.15, rgb('#6db6dc'));
      if (k % 2 === 0) { // a beach with a palm
        p.box(x, 0.62, 0.6, 0.24, rgb('#ecd59a')); p.box(x, 0.86, 0.6, 0.16, rgb('#2d8fb0')); p.oval(x + 0.45, 1.5, 0.08, 0.085, rgb('#f7d64a'));
        p.box(x + 0.17, 0.74, 0.035, 0.5, rgb('#7a5a38')); for (const [a, b] of [[-0.12, 0], [0.12, 0], [-0.07, 0.07], [0.08, 0.07]]) p.oval(x + 0.19 + a, 1.24 + b, 0.11, 0.03, rgb('#3f8a4d'));
      } else { // mountains
        p.taper(x + 0.2, 0.62, 0.4, 0.02, 0.62, rgb('#5d6f86')); p.taper(x + 0.2, 1.06, 0.12, 0.02, 0.18, PALE); p.taper(x + 0.42, 0.62, 0.36, 0.02, 0.45, rgb('#46586e')); p.box(x, 0.62, 0.6, 0.12, rgb('#4f7d4a'));
      }
      p.box(x + 0.06, 1.58, 0.48, 0.1, PALE);
      for (let j = 0; j < 4; j++) { p.box(x + j * 0.155, 0.1, 0.13, 0.36, r.pick(BRIGHT)); p.box(x + 0.02 + j * 0.155, 0.36, 0.09, 0.04, PALE); }
    }
    p.box(0, 0.06, 2 * W, 0.04, WOOD);
  },
  lobby: (p) => {
    p.box(0, 0, 2 * W, H, rgb('#d9cfba')); p.box(0, 0, 2 * W, 0.3, rgb('#a89c88')); p.box(0, 0.02, 2 * W, 0.05, rgb('#8f8472'));
    p.box(0, 1.68, 2 * W, 0.22, rgb('#efeadd'));
    for (const x of [0.4, 1.1, 1.8, 2.5]) p.oval(x, 1.74, 0.12, 0.025, rgb('#fff6d8'));
    // two lifts, a desk with someone at it, a picture and plants
    for (const x of [1.95, 2.35]) { p.box(x, 0.3, 0.32, 0.95, rgb('#7d868b')); p.box(x + 0.02, 0.3, 0.13, 0.92, STEEL); p.box(x + 0.17, 0.3, 0.13, 0.92, STEEL); p.box(x + 0.1, 1.29, 0.12, 0.05, BRIGHT[2]); }
    p.box(0.72, 1.0, 0.62, 0.44, rgb('#5f7f8f')); p.oval(0.95, 1.2, 0.14, 0.12, rgb('#d9a05a')); p.box(1.05, 1.06, 0.2, 0.26, rgb('#ece4d0'));
    p.oval(1.02, 0.9, 0.05, 0.065, rgb('#c99c7c')); p.taper(1.02, 0.58, 0.22, 0.16, 0.26, rgb('#33475e'));
    p.box(0.6, 0.2, 0.86, 0.46, rgb('#7a5a40')); p.box(0.56, 0.64, 0.94, 0.05, PALE); p.box(1.2, 0.69, 0.14, 0.12, DARK);
    for (const x of [0.28, 1.72]) { p.taper(x, 0.16, 0.14, 0.2, 0.2, rgb('#ece4d0')); for (let k = 0; k < 12; k++) p.oval(x + ((k * 7) % 5 - 2) * 0.045, 0.42 + k * 0.035, 0.05, 0.05, times(rgb('#3f7a3c'), 0.75 + 0.1 * (k % 4))); }
  },
  hall: (p, r) => {
    // two galleries of lit shops, one behind the other up the hall, a moving staircase between them, and the floor's shine
    p.box(0, 0, 2 * W, H, rgb('#cfc8b6'));
    p.box(0, 0, 2 * W, 0.34, rgb('#b8ad98'));
    for (let k = 0; k < 9; k++) p.box(0, 0.03 + k * k * 0.004, 2 * W, 0.006, rgb('#a2967f'));
    p.box(0, 1.62, 2 * W, 0.28, rgb('#e9eef0'));
    for (let x = 0.1; x < 2 * W; x += 0.3) p.box(x, 1.62, 0.02, 0.28, rgb('#9aa3a8'));
    for (const y of [0.34, 1.0]) {
      for (let k = 0; k < 7; k++) {
        const x = 0.04 + k * 0.395, c = r.pick(BRIGHT);
        p.box(x, y, 0.36, 0.5, rgb('#fff1cf')); p.box(x, y + 0.4, 0.36, 0.1, c); p.box(x + 0.08, y + 0.435, 0.2, 0.025, PALE);
        for (let j = 0; j < 4; j++) p.box(x + 0.03 + j * 0.08, y, 0.055, r.range(0.12, 0.3), times(r.pick([...BRIGHT, ...SOFT]), 0.85));
      }
    }
    p.box(0, 0.86, 2 * W, 0.12, rgb('#e6e1d4')); p.box(0, 0.98, 2 * W, 0.12, rgb('#a8c3c9')); p.box(0, 1.1, 2 * W, 0.02, STEEL);
    for (let k = 0; k < 60; k++) { const x = 0.95 + k * 0.0125, y = 0.12 + k * 0.0125; p.box(x, y - 0.05, 0.2, 0.05, times(DARK, 1.6)); p.box(x + 0.16, y, 0.02, 0.13, rgb('#a8c3c9')); p.box(x + 0.16, y + 0.13, 0.03, 0.02, DARK); }
    for (const [x, h, c] of [[0.42, 0.42, SOFT[1]], [0.55, 0.39, BRIGHT[0]], [2.2, 0.44, SOFT[6]], [2.36, 0.28, BRIGHT[2]], [1.98, 0.4, SOFT[4]]] as [number, number, Rgb][]) {
      p.taper(x, 0.08, h * 0.22, h * 0.3, h * 0.42, times(DARK, 1.4)); p.taper(x, 0.08 + h * 0.4, h * 0.34, h * 0.26, h * 0.4, c); p.oval(x, 0.08 + h * 0.9, h * 0.085, h * 0.1, rgb('#c99c7c'));
    }
    for (const x of [0.16, 2.6]) { p.taper(x, 0.05, 0.14, 0.2, 0.16, rgb('#8a5a40')); for (let k = 0; k < 14; k++) p.oval(x + r.range(-0.12, 0.12), r.range(0.25, 0.6), 0.06, 0.04, times(rgb('#3f7a3c'), r.range(0.7, 1.2))); }
  },
};

/** The picture for a sort of shop: its colour (0-255) at u, v, two panes from left to right and the sill to the top. */
export function displayPicture(kind: Display): (u: number, v: number) => Rgb {
  const p = new Painter();
  const open = kind === 'frosted' ? 0.35 : 1;
  // a lit back wall, a floor to the window, and what stands in it
  const bands = 16;
  for (let k = 0; k < bands; k++) p.box(0, (k * H) / bands, 2 * W, H / bands + 0.01, times(rgb('#8d8069'), 0.55 + (0.5 * k) / bands));
  p.box(0, 0, 2 * W, 0.08, rgb('#6e5a44'));
  DRAW[kind](p, makeRng(7919));
  const { width, height } = DISPLAY_PX;
  return (u, v) => {
    const i = Math.min(width - 1, Math.floor(u * width)) * FINE, j = Math.min(height - 1, Math.floor(v * height)) * FINE;
    const c: Rgb = [0, 0, 0];
    for (let b = 0; b < FINE; b++) for (let a = 0; a < FINE; a++) for (let k = 0; k < 3; k++) c[k] += p.px[((j + b) * p.w + i + a) * 3 + k] / (FINE * FINE);
    // the glass takes a little of the sky, more towards the top, with two streaks of light in each pane
    const x = (u * 2) % 1, streak = Math.abs(x - 0.15 - 0.45 * v) < 0.07 || Math.abs(x - 0.33 - 0.45 * v) < 0.02;
    const sky = (0.05 + 0.13 * v + (streak ? 0.09 : 0)) * open;
    return [c[0] * (1 - sky) + 190 * sky, c[1] * (1 - sky) + 212 * sky, c[2] * (1 - sky) + 232 * sky];
  };
}
