// Turns a plain-data street-view Scene into three.js objects. This module decides no look detail: every colour, size
// and text comes from the Scene. three is passed in (loaded by a dynamic import on the page), never imported as a value.
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { DOOR_W, frontNormal, loadingWidth } from '../street/looks';
import { PAVEMENT_LIFT, ROAD_LIFT } from '../street/scene';
import type { Scene, SceneBuilding } from '../street/types';

export type Three = typeof ThreeNs;

/*
 * Coordinates. City x,y are metres with y pointing south on the map. They go to three.js as X = x, Y = height,
 * Z = y: east is +X, up is +Y, south is +Z. That is a right-handed system, so the view is not mirrored and north on
 * the map is -Z in the view.
 */

const hasDocument = (): boolean => typeof document !== 'undefined';

/** One window of one storey: pale wall with a dark pane, repeated along a wall. White-ish so the wall colour tints it. */
export function windowTexture(THREE: Three): ThreeNs.Texture | null {
  if (!hasDocument()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 48;
  canvas.height = 96;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, 48, 96);
  g.fillStyle = '#4a5666';
  g.fillRect(12, 22, 24, 44);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Sign text on a plain panel. Null when there is no document (Node). */
export function textTexture(THREE: Three, text: string, fg = '#1b1b1b', bg = '#f3efe2'): ThreeNs.Texture | null {
  if (!hasDocument()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 64;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.fillStyle = bg;
  g.fillRect(0, 0, 256, 64);
  g.fillStyle = fg;
  g.font = 'bold 28px sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 128, 34, 240);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** The word over a station's way in, its name under it. Colours: the subway loop's orange, the map's station blue. */
const ENTRANCE_COLOUR = { SUBWAY: '#e8731a', RAILWAY: '#2f5d8c' } as const;
const SIGN_ASPECT = 8 / 3;

function entranceTexture(THREE: Three, label: keyof typeof ENTRANCE_COLOUR, name: string): ThreeNs.Texture | null {
  if (!hasDocument()) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512 / SIGN_ASPECT;
  const g = canvas.getContext('2d');
  if (!g) return null;
  g.fillStyle = ENTRANCE_COLOUR[label];
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 96px sans-serif';
  g.fillText(label, 256, 76, 480);
  g.font = 'bold 48px sans-serif';
  g.fillText(name.replace(/\s(subway station|Station)$/, ''), 256, 154, 480);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

// ---- geometry accumulation (city coordinates in, three.js coordinates out) ----

class Builder {
  pos: number[] = [];
  uv: number[] = [];
  idx: number[][] = [];
  vert(x: number, y: number, z: number, u = 0, v = 0): number {
    this.pos.push(x, z, y);
    this.uv.push(u, v);
    return this.pos.length / 3 - 1;
  }
  tri(g: number, a: number, b: number, c: number): void {
    (this.idx[g] ??= []).push(a, b, c);
  }
  quad(g: number, a: number, b: number, c: number, d: number): void {
    this.tri(g, a, b, c);
    this.tri(g, a, c, d);
  }
  get empty(): boolean { return this.pos.length === 0; }
  build(THREE: Three): ThreeNs.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    const all: number[] = [];
    this.idx.forEach((ix, g) => {
      const list = ix ?? [];
      geo.addGroup(all.length, list.length, g);
      for (const i of list) all.push(i);
    });
    geo.setIndex(all);
    geo.computeVertexNormals();
    return geo;
  }
}

const mid = (a: Vec2, b: Vec2): Vec2 => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const lerp = (a: Vec2, b: Vec2, t: number): Vec2 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** Liang–Barsky: the part of segment a→b inside the box, as parameters, or null. */
function clipSegment(a: Vec2, b: Vec2, x0: number, y0: number, x1: number, y1: number): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return null; if (r > t0) t0 = r; } else { if (r < t0) return null; if (r < t1) t1 = r; }
  }
  return t1 > t0 ? [t0, t1] : null;
}

interface Square { x0: number; y0: number; x1: number; y1: number }

/** Whether p is on the carriageway of a street other than `own` (not of a bridge, which is at another height). */
type Covered = (p: Vec2, own: number, within?: number) => boolean;
const PIECE = 1.25, CELL = 10;
/** No point of a pavement quad is further than this from its middle. */
const REACH = 4;

const cellKey = (x: number, y: number): number => x * 1e6 + y;

function carriageways(roads: Scene['roads']): Covered {
  const cells = new Map<number, { road: number; a: Vec2; b: Vec2; half: number }[]>();
  roads.forEach((r, road) => {
    if (r.bridge || r.cls === 'footpath') return;
    const half = r.width / 2;
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      const reach = half + REACH;
      for (let x = Math.floor((Math.min(a.x, b.x) - reach) / CELL); x <= Math.floor((Math.max(a.x, b.x) + reach) / CELL); x++) {
        for (let y = Math.floor((Math.min(a.y, b.y) - reach) / CELL); y <= Math.floor((Math.max(a.y, b.y) + reach) / CELL); y++) {
          const key = cellKey(x, y);
          let list = cells.get(key);
          if (!list) { list = []; cells.set(key, list); }
          list.push({ road, a, b, half });
        }
      }
    }
  });
  return (p, own, within = 0) => (cells.get(cellKey(Math.floor(p.x / CELL), Math.floor(p.y / CELL))) ?? []).some((s) => {
    if (s.road === own) return false;
    const dx = s.b.x - s.a.x, dy = s.b.y - s.a.y, l2 = dx * dx + dy * dy;
    const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.a.x) * dx + (p.y - s.a.y) * dy) / l2));
    return Math.hypot(p.x - s.a.x - dx * t, p.y - s.a.y - dy * t) < s.half + within;
  });
}

/**
 * Adds a ribbon along a polyline (clipped to the square) between the side offsets `off0` and `off1` (+ is left), each
 * side at its own per-point height, all `lift` above it. Where `cut` says so, pieces are left out.
 */
function ribbon(b: Builder, g: number, pts: Vec2[], sq: Square, off0: number, z0: number[], off1: number, z1: number[], lift: number, cut?: (p: Vec2, within?: number) => boolean): void {
  const cl = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const c = pts[i + 1];
    const t = clipSegment(a, c, sq.x0, sq.y0, sq.x1, sq.y1);
    if (!t) continue;
    const len = Math.hypot(c.x - a.x, c.y - a.y);
    if (len < 1e-6) continue;
    const nx = -(c.y - a.y) / len;
    const ny = (c.x - a.x) / len;
    // most quads are whole: no need to work out points along and across them
    const corner = (k: number, off: number, z: number[]): number => {
      const p = lerp(a, c, t[k]);
      return b.vert(cl(p.x + nx * off, sq.x0, sq.x1), cl(p.y + ny * off, sq.y0, sq.y1), z[i] + (z[i + 1] - z[i]) * t[k] + lift);
    };
    const whole = (): void => b.quad(g, corner(0, off0, z0), corner(1, off0, z0), corner(1, off1, z1), corner(0, off1, z1));
    const half = (t[0] + t[1]) / 2, across = (off0 + off1) / 2;
    // nothing near enough to cover any of it
    if (!cut?.({ x: a.x + (c.x - a.x) * half + nx * across, y: a.y + (c.y - a.y) * half + ny * across }, REACH)) { whole(); continue; }
    /** The point `u` of the way along the drawn part and `w` of the way across. */
    const at = (u: number, w: number): { p: Vec2; z: number } => {
      const s = t[0] + (t[1] - t[0]) * u;
      const p = lerp(a, c, s);
      const off = off0 + (off1 - off0) * w;
      const za = z0[i] + (z0[i + 1] - z0[i]) * s, zb = z1[i] + (z1[i + 1] - z1[i]) * s;
      return { p: { x: cl(p.x + nx * off, sq.x0, sq.x1), y: cl(p.y + ny * off, sq.y0, sq.y1) }, z: za + (zb - za) * w + lift };
    };
    const quad = (u0: number, u1: number, w0: number, w1: number): void => {
      const [q0, q1, q2, q3] = [at(u0, w0), at(u1, w0), at(u1, w1), at(u0, w1)].map((q) => b.vert(q.p.x, q.p.y, q.z));
      b.quad(g, q0, q1, q2, q3);
    };
    const along = Math.max(1, Math.ceil((len * (t[1] - t[0])) / PIECE));
    const keep: [number, number][] = [];
    for (let k = 0; k < along; k++) for (let w = 0; w < 2; w++) if (!cut(at((k + 0.5) / along, (w + 0.5) / 2).p)) keep.push([k, w]);
    // only a quad that something covers is cut into pieces
    if (keep.length === 2 * along) whole();
    else for (const [k, w] of keep) quad(k / along, (k + 1) / along, w / 2, (w + 1) / 2);
  }
}

/** Triangulates a (possibly concave) polygon with three's ShapeUtils and adds it flat at height `z`. */
function flatPolygon(THREE: Three, b: Builder, g: number, poly: Vec2[], z: number): void {
  const tris = THREE.ShapeUtils.triangulateShape(poly.map((p) => new THREE.Vector2(p.x, p.y)), []);
  const ids = poly.map((p) => b.vert(p.x, p.y, z));
  for (const t of tris) b.tri(g, ids[t[0]], ids[t[1]], ids[t[2]]);
}

// ---- shared materials ----

function materialCache(THREE: Three) {
  const cache = new Map<string, ThreeNs.Material>();
  const get = (key: string, make: () => ThreeNs.Material): ThreeNs.Material => {
    let m = cache.get(key);
    if (!m) { m = make(); cache.set(key, m); }
    return m;
  };
  const textures = new Map<string, ThreeNs.Texture | null>();
  const tex = (key: string, make: () => ThreeNs.Texture | null): ThreeNs.Texture | null => {
    if (!textures.has(key)) textures.set(key, make());
    return textures.get(key) ?? null;
  };
  return {
    /** Plain lit material keyed by colour (and flags). */
    plain: (colour: string, opts: { offset?: boolean } = {}): ThreeNs.Material =>
      get(`p|${colour}|${opts.offset ? 1 : 0}`, () => new THREE.MeshLambertMaterial({
        color: colour, side: THREE.DoubleSide,
        ...(opts.offset ? { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 } : {}),
      })),
    /** Wall colour tints the one window texture. */
    wall: (colour: string): ThreeNs.Material => {
      const t = tex('w', () => windowTexture(THREE));
      return get(`w|${colour}`, () => new THREE.MeshLambertMaterial({ color: colour, side: THREE.DoubleSide, ...(t ? { map: t } : {}) }));
    },
    sign: (text: string): ThreeNs.Material => {
      const t = tex(`t${text}`, () => textTexture(THREE, text));
      return get(`s|${t ? text : ''}`, () => new THREE.MeshBasicMaterial({ color: t ? '#ffffff' : '#f3efe2', side: THREE.DoubleSide, ...(t ? { map: t } : {}) }));
    },
    entrance: (label: keyof typeof ENTRANCE_COLOUR, name: string): ThreeNs.Material => {
      const t = tex(`e${label}${name}`, () => entranceTexture(THREE, label, name));
      // lit from inside: unaffected by the sun
      return get(`e|${label}|${t ? name : ''}`, () => new THREE.MeshBasicMaterial({ color: t ? '#ffffff' : ENTRANCE_COLOUR[label], side: THREE.DoubleSide, ...(t ? { map: t } : {}) }));
    },
    textTex: (text: string): ThreeNs.Texture | null => tex(`t${text}`, () => textTexture(THREE, text)),
  };
}

const BLANK_V = 0.1; // the plinth shows the blank bottom of a window cell
const BLANK_UNDER = 2; // a wall shorter than this has no windows
const FOOTING = 0.5; // walls go this far below their lowest corner: the drawn ground can dip under it along a wall
const ROOF_PITCH = 0.3; // ridge height as a share of the span across the ridge, 1-4 m
const ROOF_MAX = 4; // a big shed gets a shallow roof, not one taller than its walls
const DOOR_H = 2.1, LOADING_H = 4;
/** Material groups of a building's mesh. */
const WALL = 0, ROOF = 1, DOOR = 2, SURROUND = 3, PLAIN = 4, STEP = 5, LOADING = 6;
/** A station's way in: the widest it is on its own building and on a host's front. */
const ENTRANCE_W = 4.4, HOST_ENTRANCE_W = 3.2;

function buildingMesh(THREE: Three, mats: ReturnType<typeof materialCache>, bd: SceneBuilding): ThreeNs.Mesh[] {
  const F = bd.footprint;
  const n = F.length;
  const top0 = bd.base + bd.plinth;
  const eaves = top0 + bd.height;
  const b = new Builder();
  const cx = F.reduce((s, p) => s + p.x, 0) / n;
  const cy = F.reduce((s, p) => s + p.y, 0) / n;

  for (let i = 0; i < n; i++) {
    const p = F[i];
    const q = F[(i + 1) % n];
    // each wall has its own count of windows; the texture repeats that many times along it
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const count = bd.windows.spacing > 0 && len >= BLANK_UNDER ? Math.max(1, Math.round(len / bd.windows.spacing)) : 0;
    const g = count > 0 ? WALL : PLAIN;
    const foot = bd.base - FOOTING;
    b.quad(g, b.vert(p.x, p.y, foot, 0, 0), b.vert(q.x, q.y, foot, count, 0), b.vert(q.x, q.y, top0, count, BLANK_V), b.vert(p.x, p.y, top0, 0, BLANK_V));
    b.quad(g, b.vert(p.x, p.y, top0, 0, 0), b.vert(q.x, q.y, top0, count, 0), b.vert(q.x, q.y, eaves, count, bd.storeys), b.vert(p.x, p.y, eaves, 0, bd.storeys));
  }

  if (bd.roof === 'flat' || n < 3) {
    flatPolygon(THREE, b, ROOF, F, eaves);
  } else if (n === 4) {
    // the ridge runs parallel to the front edge (0→1), so the roof spans edge 1→2
    const span = Math.hypot(F[2].x - F[1].x, F[2].y - F[1].y);
    const ridge = eaves + Math.min(ROOF_MAX, Math.max(1, span * ROOF_PITCH));
    const ma = mid(F[1], F[2]);
    const mb = mid(F[3], F[0]);
    const ra = bd.roof === 'hipped' ? lerp(ma, mb, 0.25) : ma;
    const rb = bd.roof === 'hipped' ? lerp(mb, ma, 0.25) : mb;
    const e = F.map((p) => b.vert(p.x, p.y, eaves));
    const A = b.vert(ra.x, ra.y, ridge);
    const B = b.vert(rb.x, rb.y, ridge);
    b.quad(ROOF, e[0], e[1], A, B);
    b.quad(ROOF, e[2], e[3], B, A);
    b.tri(ROOF, e[1], e[2], A);
    b.tri(ROOF, e[3], e[0], B);
  } else {
    const apex = b.vert(cx, cy, eaves + 2);
    const e = F.map((p) => b.vert(p.x, p.y, eaves));
    for (let i = 0; i < n; i++) b.tri(ROOF, e[i], e[(i + 1) % n], apex);
  }

  // doors stand just proud of the front wall (footprint edge 0→1)
  const front = frontNormal(F);
  const fdx = F[1].x - F[0].x;
  const fdy = F[1].y - F[0].y;
  const flen = Math.hypot(fdx, fdy) || 1;
  const doorW = bd.loading ? loadingWidth(flen) : DOOR_W, doorH = bd.loading ? LOADING_H : DOOR_H;
  // a station's way in: how far along the front, and half its width, kept on the front and clear of other doors
  let way: { at: Vec2; t: number; half: number } | null = null;
  if (bd.entrance) {
    const along = (p: Vec2): number => ((p.x - F[0].x) * fdx + (p.y - F[0].y) * fdy) / flen;
    const t = along(bd.entrance.at);
    let half = Math.min((bd.storeys === 1 ? ENTRANCE_W : HOST_ENTRANCE_W) / 2, t - 0.1, flen - t - 0.1);
    for (const d of bd.doors) {
      const gap = Math.abs(along(d.at) - t);
      if (gap > doorW) half = Math.min(half, gap - doorW / 2 - 0.1);
    }
    way = { at: bd.entrance.at, t, half: Math.max(half, 0.8) };
  }
  /** An upright panel on the front, `half` wide each side of `at`, from y0 to y1, `proud` of the wall, in group g. */
  const panel = (to: Builder, g: number, at: Vec2, half: number, y0: number, y1: number, proud: number): void => {
    // left to right as seen from outside: along the viewer's right, (front.y, -front.x) in map coordinates
    const ux = front.y * half, uy = -front.x * half;
    const ox = front.x * proud, oy = front.y * proud;
    to.quad(g, to.vert(at.x - ux + ox, at.y - uy + oy, y0, 0, 0), to.vert(at.x + ux + ox, at.y + uy + oy, y0, 1, 0),
      to.vert(at.x + ux + ox, at.y + uy + oy, y1, 1, 1), to.vert(at.x - ux + ox, at.y - uy + oy, y1, 0, 1));
  };
  // the ground at the door: the doorway stands on it, however high the plinth
  const sill = bd.entrance?.z ?? top0;
  if (way) {
    // the surround covers the window or shop front behind, with the open doorway in it; both run down to the lowest
    // ground, so nothing floats (what is below the ground is hidden by it)
    panel(b, SURROUND, way.at, way.half, bd.base, sill + DOOR_H + 0.2, 0.04);
    panel(b, DOOR, way.at, way.half * 0.7, bd.base, sill + DOOR_H, 0.05);
  }
  for (const d of bd.doors) {
    // a house door where the station now is has gone into it
    if (way && Math.abs(((d.at.x - way.at.x) * fdx + (d.at.y - way.at.y) * fdy) / flen) <= doorW) continue;
    panel(b, bd.loading ? LOADING : DOOR, d.at, doorW / 2, top0, top0 + doorH, 0.03);
  }

  // steps: each tread a block from its top down into the ground, so none floats
  for (const s of bd.steps) {
    const ux = front.y * (s.width / 2), uy = -front.x * (s.width / 2);
    const bottom = Math.min(bd.base, s.z) - 0.5;
    const corner = (side: number, out: number, y: number): number => b.vert(s.at.x + ux * side + front.x * out, s.at.y + uy * side + front.y * out, y);
    for (let k = 0; k < s.count; k++) {
      const y = top0 - k * s.rise, near = k * s.tread, far = near + s.tread;
      b.quad(STEP, corner(-1, near, y), corner(1, near, y), corner(1, far, y), corner(-1, far, y));
      b.quad(STEP, corner(-1, far, bottom), corner(1, far, bottom), corner(1, far, y), corner(-1, far, y));
      for (const side of [-1, 1]) b.quad(STEP, corner(side, near, bottom), corner(side, far, bottom), corner(side, far, y), corner(side, near, y));
    }
  }

  const materials = [mats.wall(bd.wall), mats.plain(bd.roofColour), mats.plain('#3a2a22'), mats.plain('#d9d6cc'), mats.plain(bd.wall), mats.plain('#b4afa4'), mats.plain('#565a60')];
  const mesh: ThreeNs.Mesh = new THREE.Mesh(b.build(THREE), materials);
  mesh.userData = { kind: 'building', plotId: bd.plotId, storeys: bd.storeys, windows: bd.windows, doors: bd.doors, roof: bd.roof, };
  const meshes = [mesh];

  if (bd.sign && bd.entrance && way) {
    const s = new Builder();
    const y0 = sill + DOOR_H + 0.2;
    panel(s, 0, way.at, way.half, y0, y0 + (2 * way.half) / SIGN_ASPECT, 0.07);
    const sm: ThreeNs.Mesh = new THREE.Mesh(s.build(THREE), mats.entrance(bd.entrance.label, bd.sign));
    sm.userData = { kind: 'marker', plotId: bd.plotId, text: bd.sign, label: bd.entrance.label };
    meshes.push(sm);
  } else if (bd.sign) {
    const m = mid(F[0], F[1]);
    const w = Math.min(flen * 0.8, 6);
    // text runs left to right as seen from outside, facing the wall: along the viewer's right, (front.y, -front.x) in map
    // coordinates (the front edge may run either way round the footprint)
    const ux = front.y * (w / 2);
    const uy = -front.x * (w / 2);
    const ox = front.x * 0.06;
    const oy = front.y * 0.06;
    const y0 = top0 + doorH + 0.2;
    const s = new Builder();
    s.quad(0, s.vert(m.x - ux + ox, m.y - uy + oy, y0, 0, 0), s.vert(m.x + ux + ox, m.y + uy + oy, y0, 1, 0), s.vert(m.x + ux + ox, m.y + uy + oy, y0 + w / 4, 1, 1), s.vert(m.x - ux + ox, m.y - uy + oy, y0 + w / 4, 0, 1));
    const sm: ThreeNs.Mesh = new THREE.Mesh(s.build(THREE), mats.sign(bd.sign));
    sm.userData = { kind: 'marker', plotId: bd.plotId, text: bd.sign };
    meshes.push(sm);
  }
  return meshes;
}

const MARKER: Record<string, { size: [number, number, number]; colour: string }> = {
  station: { size: [8, 0.4, 6], colour: '#8c8f96' },
  tram_stop: { size: [0.12, 3, 0.12], colour: '#b8452f' },
  bus_stop: { size: [0.12, 3, 0.12], colour: '#2f6fb8' },
  street_sign: { size: [0.08, 2.4, 0.08], colour: '#5a5f66' },
};
/** A surface station's marker is a canopy this high (m) on posts: its node is on the track, and is walked through. */
const CANOPY_AT = 3.2, CANOPY_POST = 0.2;
/** Half the drawn width (m) of a railway or tram line. */
const HALF_LINE = { rail: 1.2, tram: 0.7 } as const;

/**
 * A station canopy's heading (along its track, from +x towards +y) and its posts, in its own axes. Each corner's post
 * moves along the canopy's edge to the nearest spot clear of every line and road drawn; a corner with none has no post.
 */
export function canopy(scene: Pick<Scene, 'roads' | 'lines'>, at: Vec2, w: number, d: number): { heading: number; posts: Vec2[] } {
  let heading = 0, best = Infinity;
  for (const l of scene.lines) {
    if (l.kind !== 'rail') continue;
    for (let i = 1; i < l.pts.length; i++) {
      const gap = projectToPolyline([l.pts[i - 1], l.pts[i]], at).dist;
      if (gap < best - 1e-9) { best = gap; heading = Math.atan2(l.pts[i].y - l.pts[i - 1].y, l.pts[i].x - l.pts[i - 1].x); }
    }
  }
  const c = Math.cos(heading), s = Math.sin(heading);
  const room = CANOPY_POST; // the post's own half diagonal, and a little more
  const near = [
    ...scene.lines.map((l) => ({ pts: l.pts, r: HALF_LINE[l.kind] + room })),
    ...scene.roads.map((e) => ({ pts: e.pts, r: e.width / 2 + e.pavement + room })),
  ].filter((o) => projectToPolyline(o.pts, at).dist < o.r + w);
  const clear = (q: Vec2): boolean => {
    const p = { x: at.x + q.x * c - q.y * s, y: at.y + q.x * s + q.y * c };
    return near.every((o) => projectToPolyline(o.pts, p).dist >= o.r);
  };
  const hw = (w - CANOPY_POST) / 2, hd = (d - CANOPY_POST) / 2;
  const posts: Vec2[] = [];
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    for (let off = 0; off <= hw; off += 0.25) {
      const spots = [{ x: sx * (hw - off), y: sy * hd }];
      if (off > 0 && off <= hd) spots.push({ x: sx * hw, y: sy * (hd - off) });
      const spot = spots.find(clear);
      if (!spot) continue;
      if (!posts.some((q) => Math.hypot(q.x - spot.x, q.y - spot.y) < 1)) posts.push(spot);
      break;
    }
  }
  return { heading, posts };
}

export function sceneToObject(THREE: Three, scene: Scene): ThreeNs.Group {
  const root = new THREE.Group();
  root.userData = { centre: scene.centre, radius: scene.radius };
  const spriteMats = new Map<string, ThreeNs.SpriteMaterial>();
  const mats = materialCache(THREE);
  const sq: Square = { x0: scene.centre.x - scene.radius, y0: scene.centre.y - scene.radius, x1: scene.centre.x + scene.radius, y1: scene.centre.y + scene.radius };

  // ground
  {
    const { x0, y0, step, n, z } = scene.ground;
    const b = new Builder();
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) b.vert(x0 + i * step, y0 + j * step, z[j * n + i]);
    for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i;
      b.quad(0, a, a + 1, a + n + 1, a + n);
    }
    const m = new THREE.Mesh(b.build(THREE), mats.plain('#6f8f4e'));
    m.userData = { kind: 'ground' };
    root.add(m);
  }

  // water, flat at its level
  for (const w of scene.water) {
    const b = new Builder();
    flatPolygon(THREE, b, 0, w.polygon, w.level);
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), mats.plain('#3d6f9e'));
    m.userData = { kind: 'water', id: w.id, level: w.level };
    root.add(m);
  }

  // roads: carriageways, pavements and bridge decks merged into one mesh each
  {
    const road = new Builder();
    const pave = new Builder();
    const path = new Builder();
    const deck = new Builder();
    const covered = carriageways(scene.roads);
    for (const [index, r] of scene.roads.entries()) {
      // a pavement stops where it would lie over another street's carriageway
      const cut = r.bridge ? undefined : (p: Vec2, within?: number): boolean => covered(p, index, within);
      const half = r.width / 2, out = half + r.pavement;
      const edge = r.edgeZ ?? { left: r.z, right: r.z }, kerb = r.kerbZ ?? { left: r.z, right: r.z };
      // across the carriageway: right edge, centre, left edge, so that it follows the ground
      const to = r.bridge ? deck : r.cls === 'footpath' ? path : road;
      ribbon(to, 0, r.pts, sq, -half, edge.right, 0, r.z, ROAD_LIFT);
      ribbon(to, 0, r.pts, sq, 0, r.z, half, edge.left, ROAD_LIFT);
      if (r.pavement > 0) {
        ribbon(pave, 0, r.pts, sq, half, edge.left, out, kerb.left, PAVEMENT_LIFT, cut);
        ribbon(pave, 0, r.pts, sq, -out, kerb.right, -half, edge.right, PAVEMENT_LIFT, cut);
      }
    }
    for (const [bld, colour, part] of [[road, '#4b4d52', 'carriageway'], [path, '#b9ad94', 'footpath'], [pave, '#a7a49b', 'pavement'], [deck, '#5d5f64', 'bridge']] as const) {
      if (bld.empty) continue;
      const m = new THREE.Mesh(bld.build(THREE), mats.plain(colour, { offset: true }));
      m.userData = { kind: 'road', part };
      root.add(m);
    }
  }

  // rail and tram lines
  for (const kind of ['rail', 'tram'] as const) {
    const b = new Builder();
    for (const l of scene.lines) if (l.kind === kind) ribbon(b, 0, l.pts, sq, -HALF_LINE[kind], l.z, HALF_LINE[kind], l.z, 0.14);
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), mats.plain(kind === 'rail' ? '#6b5a4a' : '#7a7d82', { offset: true }));
    m.userData = { kind: 'line', line: kind };
    root.add(m);
  }

  // buildings
  for (const bd of scene.buildings) for (const m of buildingMesh(THREE, mats, bd)) root.add(m);

  // markers: a post (or a canopy for a station) at the stated x, y, with the text kept in userData and drawn as a sprite in the browser
  const geos = new Map<string, ThreeNs.BufferGeometry>();
  for (const mk of scene.markers) {
    // an underground station's entrance is its building, with its sign: a marker box would stand in the doorway
    if (mk.entrance) {
      const o = new THREE.Object3D();
      o.position.set(mk.at.x, mk.z, mk.at.y);
      o.userData = { kind: 'marker', marker: mk.kind, text: mk.text };
      root.add(o);
      continue;
    }
    const spec = MARKER[mk.kind];
    let geo = geos.get(mk.kind);
    if (!geo) { geo = new THREE.BoxGeometry(...spec.size); geos.set(mk.kind, geo); }
    const m = new THREE.Mesh(geo, mats.plain(spec.colour));
    m.position.set(mk.at.x, mk.z + (mk.kind === 'station' ? CANOPY_AT : 0) + spec.size[1] / 2, mk.at.y);
    m.userData = { kind: 'marker', marker: mk.kind, text: mk.text };
    if (mk.kind === 'station') {
      let post = geos.get('canopy_post');
      if (!post) { post = new THREE.BoxGeometry(CANOPY_POST, CANOPY_AT, CANOPY_POST); geos.set('canopy_post', post); }
      const [w, h, d] = spec.size;
      const { heading, posts } = canopy(scene, mk.at, w, d);
      m.rotation.y = -heading;
      for (const q of posts) {
        const leg = new THREE.Mesh(post, mats.plain(spec.colour));
        leg.position.set(q.x, -(h + CANOPY_AT) / 2, q.y);
        leg.userData = { kind: 'marker' };
        m.add(leg);
      }
    }
    const label = mats.textTex(mk.text);
    if (label) {
      let sm = spriteMats.get(mk.text);
      if (!sm) { sm = new THREE.SpriteMaterial({ map: label }); spriteMats.set(mk.text, sm); }
      const sp = new THREE.Sprite(sm);
      sp.scale.set(4, 1, 1);
      sp.position.set(0, spec.size[1] / 2 + 0.8, 0);
      sp.userData = { kind: 'marker', text: mk.text };
      m.add(sp);
    }
    root.add(m);
  }
  return root;
}

/**
 * Frees everything `sceneToObject` made: every geometry, material (including material arrays) and texture, each once.
 * Call it on the old scene before showing a new one, or the GPU fills up a little on every step.
 */
export function disposeObject(root: ThreeNs.Object3D): void {
  const geos = new Set<{ dispose(): void }>(), mats = new Set<ThreeNs.Material>(), texs = new Set<{ dispose(): void }>();
  root.traverse((o) => {
    const m = o as ThreeNs.Mesh;
    if (m.geometry) geos.add(m.geometry);
    const list = m.material === undefined ? [] : Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of list) {
      mats.add(mat);
      for (const v of Object.values(mat)) if (v && typeof v === 'object' && (v as { isTexture?: boolean }).isTexture) texs.add(v as { dispose(): void });
    }
  });
  for (const g of geos) g.dispose();
  for (const t of texs) t.dispose();
  for (const mt of mats) mt.dispose();
}
