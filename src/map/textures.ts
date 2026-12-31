// The street view's textures, drawn in code, and the kit that holds them and the materials for as long as a view is
// open. No image files and, but for signs, no document: a surface is a data texture, so it exists in Node too.
import type * as ThreeNs from 'three';
import { makeRng } from '../core/rng';
import { DISPLAY_PX, displayPicture } from './displays';
import type { Display } from './displays';

type Three = typeof ThreeNs;

const hasDocument = (): boolean => typeof document !== 'undefined';

/*
 * A pixel is [r, g, b, a]: a fixed colour (sRGB 0-255) plus `a` (0-1) of whatever colour the material has, so frames
 * and glass keep their own colours and the rest is tinted. The two parts add, so mipmaps average them exactly.
 */
type Px = [number, number, number, number];
/** Colour at (x, y) metres on a w by h metre tile, y upwards; every pattern wraps round the tile. */
type Pattern = (x: number, y: number) => Px;

export type Surface = 'brick' | 'stone' | 'render' | 'metal' | 'slate' | 'tile' | 'flat' | 'grass' | 'tarmac' | 'paving' | 'gravel' | 'leaves';
/** The size in metres of each surface's repeating tile. */
const TILE: Record<Surface, [number, number]> = {
  brick: [1.8, 1.2], stone: [2.4, 1.8], render: [2, 2], metal: [2.4, 2.4], slate: [2, 2], tile: [2, 2], flat: [4, 4],
  grass: [16, 16], tarmac: [4, 4], paving: [2.4, 1.8], gravel: [2, 2], leaves: [1.6, 1.6],
};

const tint = (a: number): Px => [0, 0, 0, a];

/** Noise that wraps: `n` by `m` random values over the unit square, blended smoothly. */
function noise(seed: number, n: number, m = n): (u: number, v: number) => number {
  const rng = makeRng(seed);
  const t = Array.from({ length: n * m }, () => rng.next() * 2 - 1);
  const ease = (f: number): number => f * f * (3 - 2 * f);
  return (u, v) => {
    const x = (u - Math.floor(u)) * n, y = (v - Math.floor(v)) * m;
    const i = Math.floor(x) % n, j = Math.floor(y) % m, a = ease(x - Math.floor(x)), b = ease(y - Math.floor(y));
    const at = (p: number, q: number): number => t[(q % m) * n + (p % n)];
    return (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
  };
}

/** One random value in [-1, 1) for each unit of a pattern. */
function units(seed: number): (i: number, j: number) => number {
  const rng = makeRng(seed);
  const t = Array.from({ length: 4096 }, () => rng.next() * 2 - 1);
  return (i, j) => t[((j & 63) << 6) | (i & 63)];
}

const wrap = (i: number, n: number): number => ((i % n) + n) % n;

/** Courses of blocks about `bw` by `bh` metres, every other course half a block along, with a joint round each. */
function courses(w: number, h: number, bw: number, bh: number, joint: number, seed: number): (x: number, y: number) => { joint: boolean; v: number; up: number } {
  // whole blocks, and an even number of courses, so that the tile wraps
  const n = Math.max(1, Math.round(w / bw)), m = 2 * Math.max(1, Math.round(h / bh / 2));
  const u = units(seed);
  return (x, y) => {
    const row = Math.floor((y / h) * m), up = (y / h) * m - row;
    const at = (x / w) * n + (row & 1 ? 0.5 : 0), col = Math.floor(at);
    return { joint: up * (h / m) < joint || (at - col) * (w / n) < joint, v: u(wrap(col, n), wrap(row, m)), up };
  };
}

function pattern(kind: Surface, w: number, h: number): Pattern {
  const fine = noise(11, 64), broad = noise(12, 8), mid = noise(13, 24);
  switch (kind) {
    case 'brick': {
      const at = courses(w, h, 0.225, 0.075, 0.012, 21);
      return (x, y) => {
        const c = at(x, y);
        return c.joint ? [72, 70, 66, 0.82] : tint(0.945 + 0.055 * c.v);
      };
    }
    case 'stone': {
      const at = courses(w, h, 0.6, 0.3, 0.012, 22);
      return (x, y) => {
        const c = at(x, y);
        return tint(c.joint ? 0.8 : 0.955 + 0.035 * c.v + 0.02 * fine(x / w, y / h));
      };
    }
    case 'render':
      return (x, y) => tint(0.96 + 0.025 * fine(x / w, y / h) + 0.015 * broad(x / w, y / h));
    case 'metal': {
      const ribs = Math.max(1, Math.round(w / 0.3));
      return (x, y) => {
        const f = (x / w) * ribs - Math.floor((x / w) * ribs);
        return tint((f < 0.12 ? 0.84 : f < 0.24 ? 1 : 0.95) + 0.012 * broad(x / w, y / h));
      };
    }
    case 'slate': case 'tile': {
      const at = courses(w, h, kind === 'slate' ? 0.3 : 0.25, kind === 'slate' ? 0.25 : 0.32, 0.015, 23);
      return (x, y) => {
        const c = at(x, y);
        // the lower edge of each course casts a little shadow on the one below
        return tint(c.joint ? 0.78 : (c.up > 0.85 ? 0.84 : 0.95) + 0.05 * c.v);
      };
    }
    case 'flat':
      return (x, y) => tint(0.93 + 0.05 * broad(x / w, y / h) + 0.02 * fine(x / w, y / h));
    case 'grass': {
      const tufts = noise(14, 128);
      return (x, y) => tint(0.91 + 0.04 * broad(x / w, y / h) + 0.03 * mid(x / w, y / h) + 0.05 * tufts(x / w, y / h));
    }
    case 'tarmac': {
      const grit = noise(15, 128);
      return (x, y) => tint(0.93 + 0.06 * grit(x / w, y / h) + 0.02 * broad(x / w, y / h));
    }
    case 'paving': {
      const at = courses(w, h, 0.8, 0.6, 0.012, 24);
      return (x, y) => {
        const c = at(x, y);
        return tint(c.joint ? 0.84 : 0.965 + 0.025 * c.v + 0.01 * fine(x / w, y / h));
      };
    }
    case 'leaves': {
      // clumps of leaves, with darker gaps between
      const clumps = noise(17, 12), leaf = noise(18, 40);
      return (x, y) => {
        const n = 0.6 * clumps(x / w, y / h) + 0.7 * leaf(x / w, y / h);
        return tint(n < -0.3 ? 0.66 : Math.min(1, 0.9 + 0.2 * n));
      };
    }
    case 'gravel': {
      const stones = noise(16, 64);
      return (x, y) => tint(0.91 + 0.09 * stones(x / w, y / h));
    }
  }
}

/**
 * The pixels drawn so far, the longest unused first. They are always the same, and drawing them is much of the time a
 * view takes to open, so they are kept for the page's life, up to KEEP bytes; each kit makes and frees its own textures.
 */
const drawn = new Map<string, Uint8Array>();
const KEEP = 10 * 1024 * 1024;
let kept = 0;
export const keptPixels = (): number => kept;

function keep(key: string, draw: () => Uint8Array): Uint8Array {
  let data = drawn.get(key);
  if (data) drawn.delete(key);
  else {
    data = draw();
    kept += data.length;
  }
  drawn.set(key, data);
  for (const [k, d] of drawn) {
    if (kept <= KEEP) break;
    drawn.delete(k);
    kept -= d.length;
  }
  return data;
}

function pixels(width: number, height: number, at: (u: number, v: number) => Px): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  // row 0 is v = 0, the bottom
  for (let j = 0; j < height; j++) for (let i = 0; i < width; i++) {
    const [r, g, b, a] = at((i + 0.5) / width, (j + 0.5) / height);
    const k = (j * width + i) * 4;
    data[k] = r;
    data[k + 1] = g;
    data[k + 2] = b;
    data[k + 3] = Math.round(255 * Math.min(1, a));
  }
  return data;
}

function dataTexture(THREE: Three, key: string, width: number, height: number, at: () => (u: number, v: number) => Px): ThreeNs.DataTexture {
  const data = keep(key, () => pixels(width, height, at()));
  const t = new THREE.DataTexture(data, width, height);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.colorSpace = THREE.SRGBColorSpace;
  t.userData = { kit: true };
  t.needsUpdate = true;
  return t;
}

/** A plain surface, repeating: its UVs are metres. */
function surfaceTexture(THREE: Three, kind: Surface): ThreeNs.DataTexture {
  const [w, h] = TILE[kind];
  const t = dataTexture(THREE, kind, 256, 256, () => {
    const at = pattern(kind, w, h);
    return (u, v) => at(u * w, v * h);
  });
  t.repeat.set(1 / w, 1 / h);
  return t;
}

/** Where a window is in its cell, as shares of the cell: a cell is one window's width of wall, one storey high. */
export const WINDOW = { u0: 0.25, u1: 0.75, v0: 0.31, v1: 0.77 };
/** The share of a cell, from the bottom, that is plain wall: what plinths and walls behind doors are drawn with. */
export const PLAIN_V = 0.25;
/** Cell sizes a window texture is drawn for; a wall takes the nearest, so it is stretched only a little. */
const CELL_W = [2, 2.5, 3, 3.75, 5, 6.5], CELL_H = [3, 3.5, 4.2, 5, 11];
const nearest = (list: number[], v: number): number => list.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));
const FRAME: Px = [214, 210, 198, 0], SILL: Px = [190, 186, 174, 0];
const glass = (f: number): Px => [Math.round(40 + 92 * f), Math.round(52 + 104 * f), Math.round(66 + 112 * f), 0];

/** How a wall is glazed: a window a cell, or (offices) a band of glass from end to end, or glass from floor to floor. */
export type Glazing = 'single' | 'bands' | 'grid';

/** One cell of a wall of glass, w by h metres: panes between thin bars over a strip of wall. */
function glazedTexture(THREE: Three, kind: Surface, glazing: 'bands' | 'grid', w: number, h: number): ThreeNs.DataTexture {
  const v0 = glazing === 'grid' ? 0.27 : WINDOW.v0, v1 = glazing === 'grid' ? 0.985 : WINDOW.v1 + 0.03, panes = Math.max(1, Math.round(w / 1.4)), bar = 0.03 / w, rail = 0.05 / h;
  const t = dataTexture(THREE, `${kind}|${glazing}|${w}|${h}`, 256, 256, () => {
    const wall = pattern(kind, w, h);
    const bars: Px = glazing === 'grid' ? [104, 112, 118, 0] : FRAME;
    return (u, v) => {
      if (glazing === 'bands' && v >= v0 - 0.1 / h && v < v0) return SILL;
      if (v < v0 || v >= v1) {
        const px = wall(u * w, v * h);
        return v >= v1 && v < v1 + 0.08 / h ? [px[0], px[1], px[2], px[3] * 0.84] : px;
      }
      const x = (u * panes) % 1, edge = Math.min(x, 1 - x) / panes;
      if (edge < bar || v < v0 + rail || v >= v1 - rail) return bars;
      const g = glass((v - v0) / (v1 - v0)), k = 0.88 + 0.12 * ((Math.floor(u * panes) * 7) % 3) / 2;
      return [Math.round(g[0] * k), Math.round(g[1] * k), Math.round(g[2] * k), 0];
    };
  });
  t.userData.windows = true;
  return t;
}

/** One window cell, w by h metres: the surface, and in it a window with its frame, sill and glass. */
function windowTexture(THREE: Three, kind: Surface, w: number, h: number): ThreeNs.DataTexture {
  const { u0, u1, v0, v1 } = WINDOW;
  const fu = 0.07 / w, fv = 0.07 / h, sill = 0.1 / h, lip = 0.07 / w, bar = 0.025;
  const panes = (u1 - u0) * w > 0.9;
  const t = dataTexture(THREE, `${kind}|${w}|${h}`, 256, 256, () => {
    const wall = pattern(kind, w, h);
    return (u, v) => {
    if (u >= u0 - lip && u < u1 + lip && v >= v0 - sill && v < v0) return SILL;
    if (u >= u0 && u < u1 && v >= v0 && v < v1) {
      if (u < u0 + fu || u >= u1 - fu || v < v0 + fv || v >= v1 - fv) return FRAME;
      if (panes && Math.abs(u - (u0 + u1) / 2) < bar / w) return FRAME;
      if (Math.abs(v - (v0 + (v1 - v0) * 0.68)) < bar / h) return FRAME;
      return glass((v - v0) / (v1 - v0));
    }
    const px = wall(u * w, v * h);
    // the lintel's shadow
    if (u >= u0 && u < u1 && v >= v1 && v < v1 + 0.08 / h) return [px[0], px[1], px[2], px[3] * 0.84];
    return px;
    };
  });
  t.userData.windows = true;
  return t;
}

/** A front door: a pale frame round a panelled door of the material's colour, with a light over it. */
function doorTexture(THREE: Three): ThreeNs.DataTexture {
  return dataTexture(THREE, 'door', 64, 128, () => (u, v) => {
    if (u < 0.08 || u >= 0.92 || v >= 0.96) return FRAME;
    if (v >= 0.82) return v < 0.85 ? FRAME : glass((v - 0.85) / 0.11);
    if (u >= 0.72 && u < 0.82 && v >= 0.45 && v < 0.49) return [196, 170, 110, 0];
    const panel = u >= 0.2 && u < 0.8 && ((v >= 0.08 && v < 0.38) || (v >= 0.54 && v < 0.75));
    return tint(panel ? 0.72 : 1);
  });
}

/** A loading door: a pale frame round a roller shutter of the material's colour. */
function shutterTexture(THREE: Three): ThreeNs.DataTexture {
  return dataTexture(THREE, 'shutter', 128, 128, () => (u, v) => {
    if (u < 0.03 || u >= 0.97 || v >= 0.96) return SILL;
    return tint(v * 20 - Math.floor(v * 20) < 0.2 ? 0.7 : 1);
  });
}

/** A shop's window with its display. */
function displayTexture(THREE: Three, kind: Display): ThreeNs.DataTexture {
  return dataTexture(THREE, `display|${kind}`, DISPLAY_PX.width, DISPLAY_PX.height, () => {
    const at = displayPicture(kind);
    return (u, v) => { const [r, g, b] = at(u, v); return [Math.min(255, r), Math.min(255, g), Math.min(255, b), 0]; };
  });
}

/** The word over a station's way in, its name under it. Colours: the subway loop's orange, the map's station blue. */
export const ENTRANCE_COLOUR = { SUBWAY: '#e8731a', RAILWAY: '#2f5d8c' } as const;
export const SIGN_ASPECT = 8 / 3;

function canvasTexture(THREE: Three, width: number, height: number, draw: (g: CanvasRenderingContext2D) => void): ThreeNs.Texture | null {
  if (!hasDocument()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) return null;
  draw(g);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData = { kit: true };
  return tex;
}

/** Sign text on a plain panel. Null when there is no document (Node). */
function textTexture(THREE: Three, text: string): ThreeNs.Texture | null {
  return canvasTexture(THREE, 256, 64, (g) => {
    g.fillStyle = '#f3efe2';
    g.fillRect(0, 0, 256, 64);
    g.fillStyle = '#1b1b1b';
    g.font = 'bold 28px sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 128, 34, 240);
  });
}

/** A shop's name in `ink` on a board painted `paint`. */
function boardTexture(THREE: Three, text: string, paint: string, ink: string, serif: boolean): ThreeNs.Texture | null {
  const t = canvasTexture(THREE, 512, 64, (g) => {
    g.fillStyle = paint;
    g.fillRect(0, 0, 512, 64);
    g.fillStyle = ink;
    g.font = `bold 46px ${serif ? 'Georgia, serif' : 'sans-serif'}`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(text, 256, 34, 500);
  });
  if (t) t.anisotropy = 4;
  return t;
}

function plateTexture(THREE: Three, firms: readonly { name: string; trade: string }[], paint: string, ink: string): ThreeNs.Texture | null {
  const line = 99, t = canvasTexture(THREE, 512, 16 + firms.length * line, (g) => {
    g.fillStyle = paint;
    g.fillRect(0, 0, 512, 16 + firms.length * line);
    g.textAlign = 'left';
    g.textBaseline = 'middle';
    firms.forEach((f, k) => {
      g.fillStyle = ink;
      g.font = 'bold 50px sans-serif';
      g.fillText(f.name, 18, 38 + k * line, 476);
      g.globalAlpha = 0.8;
      g.font = '32px sans-serif';
      g.fillText(f.trade[0].toUpperCase() + f.trade.slice(1), 18, 81 + k * line, 476);
      g.globalAlpha = 1;
    });
  });
  if (t) t.anisotropy = 4;
  return t;
}

function entranceTexture(THREE: Three, label: keyof typeof ENTRANCE_COLOUR, name: string): ThreeNs.Texture | null {
  const t = canvasTexture(THREE, 512, 512 / SIGN_ASPECT, (g) => {
    g.fillStyle = ENTRANCE_COLOUR[label];
    g.fillRect(0, 0, 512, 512 / SIGN_ASPECT);
    g.fillStyle = '#ffffff';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = 'bold 96px sans-serif';
    g.fillText(label, 256, 76, 480);
    g.font = 'bold 48px sans-serif';
    g.fillText(name.replace(/\s(subway station|Station)$/, ''), 256, 154, 480);
  });
  if (t) t.anisotropy = 4;
  return t;
}

/** Makes a material show a texture's fixed colour plus its share of the material's colour. */
function tinted(m: ThreeNs.Material): void {
  m.onBeforeCompile = (shader): void => {
    shader.fragmentShader = shader.fragmentShader.replace('#include <map_fragment>', '#ifdef USE_MAP\n  vec4 t = texture2D( map, vMapUv );\n  diffuseColor.rgb = t.rgb + t.a * diffuseColor.rgb;\n#endif');
  };
  m.customProgramCacheKey = (): string => 'tinted';
}

/** A lit board whose words change: `paint` draws them again. */
export interface Screen { material: ThreeNs.Material; paint(draw: (g: CanvasRenderingContext2D, w: number, h: number) => void): void }

/** What one scene uses of a kit that belongs to it alone: a building's own colours and its signs. */
export interface Hold {
  wall(surface: Surface, colour: string): ThreeNs.Material;
  /** A wall with windows, `cw` by `ch` metres a cell; its UVs count cells. */
  windows(surface: Surface, colour: string, cw: number, ch: number, glazing?: Glazing): ThreeNs.Material;
  roof(surface: Surface, colour: string): ThreeNs.Material;
  /** A shop's name on its board. */
  board(text: string, paint: string, ink: string, serif: boolean): ThreeNs.Material;
  /** The firms in an office, a line each with its trade under it. */
  plate(firms: readonly { name: string; trade: string }[], paint: string, ink: string): ThreeNs.Material;
  entrance(label: keyof typeof ENTRANCE_COLOUR, name: string): ThreeNs.Material;
  /** The same one for the same key. */
  screen(key: string, width: number, height: number, paint: string): Screen;
  /** A name floating over a marker; null without a document. */
  sprite(text: string): ThreeNs.SpriteMaterial | null;
  /** The scene has gone: what nothing else holds is freed. */
  release(): void;
}

export interface Kit {
  /** A lit material that every scene shares. */
  /** `above`: seen from its front only. */
  plain(colour: string, opts?: { offset?: number; surface?: Surface; above?: boolean }): ThreeNs.Material;
  /** Panes to see through, in a big roof. */
  glass(): ThreeNs.Material;
  /** A lit material that takes its colours from the shape's corners. */
  painted(): ThreeNs.Material;
  /** A thin dark line, for wires. */
  wire(): ThreeNs.Material;
  door(colour: string): ThreeNs.Material;
  shutter(colour: string): ThreeNs.Material;
  /** A shop's window: its UVs are the picture's, two panes wide. */
  display(kind: Display): ThreeNs.Material;
  hold(): Hold;
  /** Textures alive: those every view shares, and the signs held for scenes. */
  counts(): { shared: number; held: number };
  dispose(): void;
}

/** Every material and texture of one street view. Nothing is made until a scene asks for it. */
export function makeKit(THREE: Three): Kit {
  const textures = new Map<string, ThreeNs.Texture>();
  const materials = new Map<string, ThreeNs.Material>();
  interface Held { material: ThreeNs.Material; texture: ThreeNs.Texture | null; uses: number }
  const held = new Map<string, Held>();

  const texture = (key: string, make: () => ThreeNs.Texture): ThreeNs.Texture => {
    let t = textures.get(key);
    if (!t) { t = make(); textures.set(key, t); }
    return t;
  };
  const surface = (s: Surface): ThreeNs.Texture => texture(s, () => surfaceTexture(THREE, s));
  /** Words on a painted board, or the bare paint without a document to draw them. */
  const daylit = (t: ThreeNs.Texture | null, paint: string): { material: ThreeNs.Material; texture: ThreeNs.Texture | null } => {
    const m = new THREE.MeshLambertMaterial({ color: t ? '#ffffff' : paint, side: THREE.DoubleSide, ...(t ? { map: t } : {}) });
    m.userData = { kit: true };
    return { material: m, texture: t };
  };
  const lambert = (colour: string, map: ThreeNs.Texture | null, offset = 0): ThreeNs.Material => {
    const m = new THREE.MeshLambertMaterial({
      color: colour, side: THREE.DoubleSide, ...(map ? { map } : {}),
      ...(offset ? { polygonOffset: true, polygonOffsetFactor: -offset, polygonOffsetUnits: -offset } : {}),
    });
    if (map) tinted(m);
    m.userData = { kit: true };
    return m;
  };
  const shared = (key: string, make: () => ThreeNs.Material): ThreeNs.Material => {
    let m = materials.get(key);
    if (!m) { m = make(); materials.set(key, m); }
    return m;
  };
  const flat = (map: ThreeNs.Texture | null, colour: string): ThreeNs.MeshBasicMaterial => {
    const m = new THREE.MeshBasicMaterial({ toneMapped: false, color: map ? '#ffffff' : colour, side: THREE.DoubleSide, ...(map ? { map } : {}) });
    m.userData = { kit: true };
    return m;
  };

  const hold = (): Hold => {
    const mine = new Map<string, Held>();
    const get = (key: string, make: () => Omit<Held, 'uses'>): Held => {
      let h = mine.get(key);
      if (h) return h;
      h = held.get(key);
      if (!h) { h = { ...make(), uses: 0 }; held.set(key, h); }
      h.uses++;
      mine.set(key, h);
      return h;
    };
    const lit = (key: string, colour: string, map: () => ThreeNs.Texture): ThreeNs.Material => get(key, () => ({ material: lambert(colour, map()), texture: null })).material;
    return {
      wall: (s, colour) => lit(`w|${s}|${colour}`, colour, () => surface(s)),
      windows: (s, colour, cw, ch, glazing = 'single') => {
        const w = nearest(CELL_W, cw), h = nearest(CELL_H, ch);
        if (glazing !== 'single') return lit(`g|${s}|${glazing}|${w}|${h}|${colour}`, colour, () => texture(`g|${s}|${glazing}|${w}|${h}`, () => glazedTexture(THREE, s, glazing, w, h)));
        return lit(`g|${s}|${w}|${h}|${colour}`, colour, () => texture(`g|${s}|${w}|${h}`, () => windowTexture(THREE, s, w, h)));
      },
      roof: (s, colour) => lit(`r|${s}|${colour}`, colour, () => surface(s)),
      // in daylight like the board it is on, so that the two match
      board: (text, paint, ink, serif) => get(`s|${text}|${paint}|${ink}|${serif}`, () => daylit(boardTexture(THREE, text, paint, ink, serif), paint)).material,
      plate: (firms, paint, ink) => get(`f|${paint}|${ink}|${firms.map((f) => `${f.name}|${f.trade}`).join('|')}`, () => daylit(plateTexture(THREE, firms, paint, ink), paint)).material,
      // lit from inside: unaffected by the sun
      entrance: (label, name) => get(`e|${label}|${name}`, () => { const t = entranceTexture(THREE, label, name); return { material: flat(t, ENTRANCE_COLOUR[label]), texture: t }; }).material,
      screen: (key, width, height, paint) => {
        const { material, texture: t } = get(`c|${key}`, () => {
          const t = canvasTexture(THREE, width, height, (g) => { g.fillStyle = paint; g.fillRect(0, 0, width, height); });
          if (t) t.anisotropy = 4;
          return { material: flat(t, paint), texture: t };
        });
        return { material, paint: (draw) => {
          const g = (t?.image as HTMLCanvasElement | undefined)?.getContext('2d');
          if (!g) return;
          draw(g, width, height);
          t!.needsUpdate = true;
        } };
      },
      sprite: (text) => {
        if (!hasDocument()) return null;
        return get(`n|${text}`, () => {
          const t = textTexture(THREE, text);
          const m = new THREE.SpriteMaterial({ toneMapped: false, ...(t ? { map: t } : {}) });
          m.userData = { kit: true };
          return { material: m, texture: t };
        }).material as ThreeNs.SpriteMaterial;
      },
      release: () => {
        for (const [key, h] of mine) {
          // a disposed kit has freed it already
          if (held.get(key) !== h || --h.uses > 0) continue;
          h.material.dispose();
          h.texture?.dispose();
          held.delete(key);
        }
        mine.clear();
      },
    };
  };

  return {
    plain: (colour, opts = {}) => shared(`p|${colour}|${opts.offset ?? 0}|${opts.surface ?? ''}|${opts.above ?? ''}`, () => { const m = lambert(colour, opts.surface ? surface(opts.surface) : null, opts.offset); if (opts.above) m.side = THREE.FrontSide; return m; }),
    glass: () => shared('glass', () => { const m = new THREE.MeshLambertMaterial({ color: '#b9d3dc', side: THREE.DoubleSide, transparent: true, opacity: 0.3, depthWrite: false }); m.userData = { kit: true }; return m; }),
    painted: () => shared('painted', () => {
      const m = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide, vertexColors: true });
      m.userData = { kit: true };
      return m;
    }),
    wire: () => shared('wire', () => { const m = new THREE.LineBasicMaterial({ color: '#33373b' }); m.userData = { kit: true }; return m; }),
    door: (colour) => shared(`d|${colour}`, () => lambert(colour, texture('door', () => doorTexture(THREE)))),
    shutter: (colour) => shared(`l|${colour}`, () => lambert(colour, texture('shutter', () => shutterTexture(THREE)))),
    display: (kind) => shared(`v|${kind}`, () => {
      const map = texture(`display|${kind}`, () => displayTexture(THREE, kind)), m = lambert('#ffffff', map) as ThreeNs.MeshLambertMaterial;
      // the shop's own lights are on
      m.emissive.set('#ffffff');
      m.emissiveMap = map;
      m.emissiveIntensity = 0.3;
      return m;
    }),
    hold,
    counts: () => ({ shared: textures.size, held: [...held.values()].filter((h) => h.texture).length }),
    dispose: () => {
      for (const h of held.values()) { h.material.dispose(); h.texture?.dispose(); }
      for (const m of materials.values()) m.dispose();
      for (const t of textures.values()) t.dispose();
      held.clear();
      materials.clear();
      textures.clear();
    },
  };
}

const ZENITH = '#5b92cb';
/** The sky about the sun. */
const GLOW = '#fff3da';
/** Beyond the far corner of a scene, inside the camera's far plane. */
const SKY_RADIUS = 390;

/**
 * The sky: a sphere to be kept centred on the camera, blue overhead, fading to `horizon` (the fog's colour), and paler
 * about the sun, which stands in the direction `sun`.
 */
export function makeSky(THREE: Three, horizon: string, sun?: { x: number; y: number; z: number }): ThreeNs.Mesh<ThreeNs.BufferGeometry, ThreeNs.MeshBasicMaterial> {
  const geo = new THREE.SphereGeometry(SKY_RADIUS, 48, 32);
  const pos = geo.getAttribute('position');
  const low = new THREE.Color(horizon), high = new THREE.Color(ZENITH), glow = new THREE.Color(GLOW), c = new THREE.Color();
  const colours: number[] = [];
  for (let i = 0; i < pos.count; i++) {
    c.copy(low).lerp(high, Math.pow(Math.max(0, pos.getY(i)) / SKY_RADIUS, 0.6));
    if (sun) {
      const near = (pos.getX(i) * sun.x + pos.getY(i) * sun.y + pos.getZ(i) * sun.z) / (SKY_RADIUS * Math.hypot(sun.x, sun.y, sun.z));
      c.lerp(glow, 0.75 * Math.pow(Math.max(0, near), 12));
    }
    colours.push(c.r, c.g, c.b);
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colours, 3));
  const sky = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, toneMapped: false, side: THREE.BackSide, depthWrite: false }));
  // after the solid things, so only the pixels of sky that show are shaded
  sky.renderOrder = 1;
  sky.frustumCulled = false;
  return sky;
}
