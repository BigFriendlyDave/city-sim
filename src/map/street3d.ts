// Turns a plain-data street-view Scene into three.js objects. This module decides no look detail: every colour, size
// and text comes from the Scene. three is passed in (loaded by a dynamic import on the page), never imported as a value.
import type * as ThreeNs from 'three';
import { projectToPolyline } from '../core/geom';
import type { Vec2 } from '../core/geom';
import { DOOR_W, frontNormal, loadingWidth } from '../street/looks';
import { PAVEMENT_LIFT, RAIL_TRACK, ROAD_LIFT, TRAM_REACH } from '../street/scene';
import type { Scene, SceneCar, SceneBuilding, SceneFence, SceneTree } from '../street/types';
import { offsetLine } from '../street/offset';
import { carMeshes, furnitureMeshes } from './furniture3d';
import { Builder, carriageways, centreLine, crossingGaps, lerp, mid, ribbon, unjoined } from './roads3d';
import type { Square } from './roads3d';
import { makeKit, PLAIN_V, SIGN_ASPECT, WINDOW } from './textures';
import type { Hold, Kit } from './textures';
import { bridgeMeshes } from './bridges3d';
import { depotMeshes } from './depot3d';
import { deckMeshes } from './decks3d';
import { hallMeshes } from './hall3d';
import { overNameMeshes } from './overnames3d';
import { platformMeshes } from './stations3d';
import { footbridgeMeshes } from './footbridge3d';
import { pitMeshes } from './pits3d';
import { wireMeshes } from './wires3d';
import { trackMeshes } from './tracks3d';
import { shopMeshes } from './shops3d';

export type Three = typeof ThreeNs;

/*
 * Coordinates. City x,y are metres with y pointing south on the map. They go to three.js as X = x, Y = height,
 * Z = y: east is +X, up is +Y, south is +Z. That is a right-handed system, so the view is not mirrored and north on
 * the map is -Z in the view.
 */

/** Triangulates a (possibly concave) polygon with three's ShapeUtils and adds it flat at height `z`. */
function flatPolygon(THREE: Three, b: Builder, g: number, poly: Vec2[], z: number, origin: Vec2): void {
  const tris = THREE.ShapeUtils.triangulateShape(poly.map((p) => new THREE.Vector2(p.x, p.y)), []);
  const ids = poly.map((p) => b.vert(p.x, p.y, z, p.x - origin.x, p.y - origin.y));
  for (const t of tris) b.tri(g, ids[t[0]], ids[t[1]], ids[t[2]]);
}

const BLANK_UNDER = 2; // a wall shorter than this has no windows
const FOOTING = 0.5; // walls go this far below their lowest corner: the drawn ground can dip under it along a wall
const ROOF_PITCH = 0.3; // ridge height as a share of the span across the ridge, 1-4 m
const ROOF_MAX = 4; // a big shed gets a shallow roof, not one taller than its walls
const DOOR_H = 2.1, LOADING_H = 4;
const KERB_TOP = 0.15, KERB_RISE = PAVEMENT_LIFT - ROAD_LIFT;
/** The tile of the ground's UVs: they are counted from a multiple of it, to keep them small. */
const UV_ORIGIN = 64;
/** Material groups of a building's mesh. */
const WALL = 0, ROOF = 1, DOORWAY = 2, SURROUND = 3, PLAIN = 4, STEP = 5, LOADING = 6, DOOR = 7;
/** A station's way in: the widest it is on its own building and on a host's front. */
/** The width of an open doorway where a footpath runs through a station. */
const PASSAGE_W = 2.4;
const ENTRANCE_W = 4.4, HOST_ENTRANCE_W = 3.2;

function buildingMesh(THREE: Three, kit: Kit, hold: Hold, bd: SceneBuilding): ThreeNs.Mesh[] {
  const F = bd.footprint;
  const n = F.length;
  const top0 = bd.base + bd.plinth;
  const eaves = top0 + bd.height;
  const b = new Builder();
  const cx = F.reduce((s, p) => s + p.x, 0) / n;
  const cy = F.reduce((s, p) => s + p.y, 0) / n;
  const foot = bd.base - FOOTING;
  const storeyH = bd.height / bd.storeys;
  let cell = 0; // the width of a window cell: the front's, or the first other wall's if the front is too narrow
  let windowless = false; // whether some wall is

  // doors stand just proud of the front wall (footprint edge 0→1)
  const front = frontNormal(F);
  const fdx = F[1].x - F[0].x;
  const fdy = F[1].y - F[0].y;
  const flen = Math.hypot(fdx, fdy) || 1;
  const doorW = bd.loading ? loadingWidth(flen) : DOOR_W, doorH = bd.loading ? LOADING_H : DOOR_H;
  const along = (p: Vec2): number => ((p.x - F[0].x) * fdx + (p.y - F[0].y) * fdy) / flen;
  // a station's way in: how far along the front, and half its width, kept on the front and clear of other doors
  let way: { at: Vec2; t: number; half: number } | null = null;
  if (bd.entrance) {
    const t = along(bd.entrance.at);
    let half = Math.min((bd.storeys === 1 ? ENTRANCE_W : HOST_ENTRANCE_W) / 2, t - 0.1, flen - t - 0.1);
    for (const d of bd.doors) {
      const gap = Math.abs(along(d.at) - t);
      if (gap > doorW) half = Math.min(half, gap - doorW / 2 - 0.1);
    }
    way = { at: bd.entrance.at, t, half: Math.max(half, 0.8) };
  }
  const passages = bd.passages ?? [];
  // the ground at the door: the doorway stands on it, however high the plinth
  const sill = bd.entrance?.z ?? top0;
  // a house door where the station now is has gone into it
  const doors = bd.doors.filter((d) => (!way || Math.abs(along(d.at) - way.t) > doorW) && !passages.some((p) => p.wall === 0 && Math.abs(along(d.at) - along(p.at)) < doorW / 2 + PASSAGE_W / 2));
  /** What stands in front of the ground floor: how far along the front, and how high. */
  const hiding = doors.map((d) => ({ from: along(d.at) - doorW / 2, to: along(d.at) + doorW / 2, top: top0 + doorH }));
  if (way) hiding.push({ from: way.t - way.half, to: way.t + way.half, top: sill + DOOR_H + 0.2 });
  if (bd.office) for (const o of [bd.office.way, bd.office.plate, ...bd.office.fronts]) hiding.push({ from: o.from, to: o.to, top: top0 + storeyH });

  for (let i = 0; i < n; i++) {
    const p = F[i];
    const q = F[(i + 1) % n];
    // each wall has its own count of windows; the texture repeats that many times along it
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const count = bd.windows.spacing > 0 && len >= BLANK_UNDER ? Math.max(1, Math.round(len / bd.windows.spacing)) : 0;
    /** A piece of this wall between two shares of its length and two heights. */
    const piece = (g: number, t0: number, t1: number, y0: number, y1: number, u0: number, u1: number, v0: number, v1: number): void => {
      const a = lerp(p, q, t0), c = lerp(p, q, t1);
      b.quad(g, b.vert(a.x, a.y, y0, u0, v0), b.vert(c.x, c.y, y0, u1, v0), b.vert(c.x, c.y, y1, u1, v1), b.vert(a.x, a.y, y1, u0, v1));
    };
    if (count === 0) {
      windowless = true;
      piece(PLAIN, 0, 1, foot, eaves, 0, len, 0, eaves - foot);
      continue;
    }
    cell ||= len / count;
    /** Plain wall from the plain bottom of the window cell, in bands, so that it is never stretched. */
    const blank = (t0: number, t1: number, y0: number, y1: number): void => {
      const bands = Math.ceil((y1 - y0) / (PLAIN_V * storeyH) - 1e-9);
      for (let k = 0; k < bands; k++) {
        const from = y0 + k * PLAIN_V * storeyH, to = Math.min(y1, from + PLAIN_V * storeyH);
        piece(WALL, t0, t1, from, to, t0 * count, t1 * count, 0, (to - from) / storeyH);
      }
    };
    blank(0, 1, foot, top0);
    // the ground floor in runs: windows, or plain wall behind a shop front or where one would peep out from behind a door
    const ways = passages.filter((w) => w.wall === i).map((w) => { const t = Math.hypot(w.at.x - p.x, w.at.y - p.y); return { from: t - PASSAGE_W / 2, to: t + PASSAGE_W / 2, top: w.z + DOOR_H + 0.2 }; });
    const behind = (h: { from: number; to: number; top: number }, k: number): boolean =>
      h.from < ((k + WINDOW.u1) * len) / count && h.to > ((k + WINDOW.u0) * len) / count && h.top > top0 + WINDOW.v0 * storeyH;
    const hidden = (k: number): boolean => ways.some((h) => behind(h, k)) || (i === 0 && (bd.shop !== null || hiding.some((h) => behind(h, k))));
    let k0 = 0;
    for (let k = 1; k <= count; k++) {
      if (k < count && hidden(k) === hidden(k0)) continue;
      const t0 = k0 / count, t1 = k / count;
      if (hidden(k0)) blank(t0, t1, top0, top0 + storeyH);
      else piece(WALL, t0, t1, top0, top0 + storeyH, k0, k, 0, 1);
      k0 = k;
    }
    if (bd.storeys > 1) piece(WALL, 0, 1, top0 + storeyH, eaves, 0, count, 1, bd.storeys);
  }

  /** A face of the roof from its eave edge p→q up: u runs along the eaves and v up the slope, both in metres. */
  const face = (pts: { x: number; y: number; z: number }[]): void => {
    const [p, q] = pts;
    const l = Math.hypot(q.x - p.x, q.y - p.y) || 1;
    const ux = (q.x - p.x) / l, uy = (q.y - p.y) / l;
    const ids = pts.map((r) => {
      const u = (r.x - p.x) * ux + (r.y - p.y) * uy, off = (r.x - p.x) * -uy + (r.y - p.y) * ux;
      return b.vert(r.x, r.y, r.z, u, Math.hypot(off, r.z - p.z));
    });
    if (ids.length === 4) b.quad(ROOF, ids[0], ids[1], ids[2], ids[3]);
    else b.tri(ROOF, ids[0], ids[1], ids[2]);
  };
  const at = (p: Vec2, z: number): { x: number; y: number; z: number } => ({ x: p.x, y: p.y, z });
  if (bd.roof === 'flat' || n < 3) {
    flatPolygon(THREE, b, ROOF, F, eaves, { x: cx, y: cy });
  } else if (n === 4) {
    // the ridge runs parallel to the front edge (0→1), so the roof spans edge 1→2
    const span = Math.hypot(F[2].x - F[1].x, F[2].y - F[1].y);
    const ridge = eaves + Math.min(ROOF_MAX, Math.max(1, span * ROOF_PITCH));
    const ma = mid(F[1], F[2]);
    const mb = mid(F[3], F[0]);
    const A = at(bd.roof === 'hipped' ? lerp(ma, mb, 0.25) : ma, ridge);
    const B = at(bd.roof === 'hipped' ? lerp(mb, ma, 0.25) : mb, ridge);
    const e = F.map((p) => at(p, eaves));
    face([e[0], e[1], A, B]);
    face([e[2], e[3], B, A]);
    face([e[1], e[2], A]);
    face([e[3], e[0], B]);
  } else {
    const apex = at({ x: cx, y: cy }, eaves + 2);
    for (let i = 0; i < n; i++) face([at(F[i], eaves), at(F[(i + 1) % n], eaves), apex]);
  }

  /** An upright panel on the front, or on the wall that faces `out`: `half` wide each side of `at`, from y0 to y1, `proud` of the wall, in group g. */
  const panel = (to: Builder, g: number, at: Vec2, half: number, y0: number, y1: number, proud: number, out: Vec2 = front): void => {
    // left to right as seen from outside: along the viewer's right, (front.y, -front.x) in map coordinates
    const ux = out.y * half, uy = -out.x * half;
    const ox = out.x * proud, oy = out.y * proud;
    to.quad(g, to.vert(at.x - ux + ox, at.y - uy + oy, y0, 0, 0), to.vert(at.x + ux + ox, at.y + uy + oy, y0, 1, 0),
      to.vert(at.x + ux + ox, at.y + uy + oy, y1, 1, 1), to.vert(at.x - ux + ox, at.y - uy + oy, y1, 0, 1));
  };
  if (way) {
    // the surround covers the window or shop front behind, with the open doorway in it; both run down to the lowest
    // ground, so nothing floats (what is below the ground is hidden by it)
    panel(b, SURROUND, way.at, way.half, bd.base, sill + DOOR_H + 0.2, 0.04);
    panel(b, DOORWAY, way.at, way.half * 0.7, bd.base, sill + DOOR_H, 0.05);
  }
  for (const w of passages) {
    panel(b, SURROUND, w.at, PASSAGE_W / 2, bd.base, w.z + DOOR_H + 0.2, 0.04, w.out);
    panel(b, DOORWAY, w.at, PASSAGE_W / 2 - 0.2, bd.base, w.z + DOOR_H, 0.05, w.out);
  }
  if (bd.shop) {
    // its own door is in its front; the one to the flats is at street level
    const f = bd.shop.flat;
    if (f) {
      const z = Math.max(bd.base, f.z);
      panel(b, DOOR, f.at, doorW / 2, z, z + doorH, 0.03);
    }
  } else if (!bd.centre && !bd.office) for (const d of doors) {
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

  const windows = cell > 0 ? hold.windows(bd.surface, bd.wall, cell, storeyH, bd.office?.glazing) : null;
  // a group that nothing is drawn with takes the other's material, so that no material is made for nothing
  const plain = windowless || !windows ? hold.wall(bd.surface, bd.wall) : windows;
  const materials = [
    windows ?? plain, hold.roof(bd.roofSurface, bd.roofColour), kit.plain('#3a2a22'),
    kit.plain('#d9d6cc'), plain, kit.plain('#b4afa4'), kit.shutter('#565a60'), kit.door(bd.doorColour),
  ];
  const mesh: ThreeNs.Mesh = new THREE.Mesh(b.build(THREE), materials);
  mesh.userData = { kind: 'building', plotId: bd.plotId, storeys: bd.storeys, windows: bd.windows, doors: bd.doors, roof: bd.roof, };
  const meshes = [mesh];

  if (bd.sign && bd.entrance && way) {
    const s = new Builder();
    const y0 = sill + DOOR_H + 0.2;
    panel(s, 0, way.at, way.half, y0, y0 + (2 * way.half) / SIGN_ASPECT, 0.07);
    const sm: ThreeNs.Mesh = new THREE.Mesh(s.build(THREE), hold.entrance(bd.entrance.label, bd.sign));
    sm.userData = { kind: 'marker', plotId: bd.plotId, text: bd.sign, label: bd.entrance.label };
    meshes.push(sm);
  }
  return meshes;
}

const MARKER: Record<string, { size: [number, number, number]; colour: string }> = {
  station: { size: [8, 0.4, 9.2], colour: '#8c8f96' },
  island: { size: [14, 0.3, 4.8], colour: '#8c8f96' },
  station_post: { size: [0.16, 3, 0.16], colour: '#1d3f72' },
  tram_stop: { size: [0.12, 3, 0.12], colour: '#b8452f' },
  bus_stop: { size: [0.12, 3, 0.12], colour: '#2f6fb8' },
  street_sign: { size: [0.08, 2.4, 0.08], colour: '#5a5f66' },
};
/** From one name plate on a post to the next (m). */
const PLATE = 1.05;
const FLAT = new Set(['ground', 'paving', 'road', 'water', 'line']);
/** Leaves in three greens, by a tree's tone, and its trunk. */
const CROWNS = ['#5f8a40', '#769a45', '#4a7544'] as const;
const TRUNK = '#6b5543';
/** A crown's lowest leaves are never nearer the ground than this (m); it is at most this wide each side of the trunk. */
const CROWN_CLEAR = 2.2, CROWN_MOST = 2;
/** A trunk goes this far into the ground, and a fence's foot: the drawn ground can dip under the height given (m). */
const ROOT = 1, FENCE_ROOT = 0.6;

/** The clumps a crown is made of: centre and radius, the first the heart of it. */
const CLUMPS = [[0, 0, 0, 0.78], [0.45, -0.3, 0.2, 0.52], [-0.45, -0.15, -0.15, 0.55], [0.1, 0.1, -0.48, 0.48], [-0.15, 0.2, 0.45, 0.5], [0.08, 0.62, 0.02, 0.5]] as const;

/** A rounded, uneven crown: 1 to each side of its axis at most, from height 0 to 1. UVs are about metres. */
function crownGeometry(THREE: Three): ThreeNs.BufferGeometry {
  const b = new Builder();
  const ball = new THREE.SphereGeometry(1, 8, 6);
  const pos = ball.getAttribute('position'), uv = ball.getAttribute('uv'), idx = ball.getIndex()!;
  const v = new THREE.Vector3();
  for (const [cx, cy, cz, r] of CLUMPS) {
    const first = b.pos.length / 3;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      // lumps that depend only on the direction, so that the seam stays closed
      const lump = r * (1 + 0.16 * Math.sin(4.3 * v.x + 7 * cx + 1.1) * Math.sin(3.7 * v.y + 5 * cz + 2) + 0.12 * Math.sin(5.1 * v.z + 4 * v.y + 9 * cy));
      b.vert(cx + v.x * lump, cz + v.z * lump, cy + v.y * lump, uv.getX(i) * 8 * r, uv.getY(i) * 4 * r);
    }
    for (let i = 0; i < idx.count; i += 3) b.tri(0, first + idx.getX(i), first + idx.getX(i + 1), first + idx.getX(i + 2));
  }
  ball.dispose();
  let wide = 0, low = 0, high = 0;
  for (let i = 0; i < b.pos.length; i += 3) {
    wide = Math.max(wide, Math.hypot(b.pos[i], b.pos[i + 2]));
    low = Math.min(low, b.pos[i + 1]);
    high = Math.max(high, b.pos[i + 1]);
  }
  for (let i = 0; i < b.pos.length; i += 3) {
    b.pos[i] /= wide;
    b.pos[i + 1] = (b.pos[i + 1] - low) / (high - low);
    b.pos[i + 2] /= wide;
  }
  return b.build(THREE);
}

/** Trees as instances: one mesh of trunks, and one of crowns for each tone. */
function treeMeshes(THREE: Three, kit: Kit, trees: SceneTree[]): ThreeNs.InstancedMesh[] {
  if (!trees.length) return [];
  const dummy = new THREE.Object3D();
  const crownBase = (t: SceneTree): number => Math.max(CROWN_CLEAR, 0.34 * t.height);
  const instances = (part: string, geo: ThreeNs.BufferGeometry, material: ThreeNs.Material, of: SceneTree[], place: (t: SceneTree) => void): ThreeNs.InstancedMesh => {
    const m = new THREE.InstancedMesh(geo, material, of.length);
    of.forEach((t, i) => {
      // turned by where it stands, so that no two neighbours show the same side
      dummy.rotation.set(0, t.at.x * 1.7 + t.at.y * 2.3, 0);
      place(t);
      dummy.updateMatrix();
      m.setMatrixAt(i, dummy.matrix);
    });
    m.userData = { kind: 'tree', part };
    return m;
  };
  const trunk = new THREE.CylinderGeometry(0.65, 1, 1, 6, 1, true).translate(0, 0.5, 0);
  const out = [instances('trunk', trunk, kit.plain(TRUNK), trees, (t) => {
    const thick = 0.07 + 0.015 * t.height, base = crownBase(t);
    dummy.position.set(t.at.x, t.z - ROOT, t.at.y);
    dummy.scale.set(thick, ROOT + base + 0.35 * (t.height - base), thick);
  })];
  const crown = crownGeometry(THREE);
  CROWNS.forEach((colour, tone) => {
    const of = trees.filter((t) => t.tone === tone);
    if (!of.length) return;
    out.push(instances('crown', crown, kit.plain(colour, { surface: 'leaves' }), of, (t) => {
      const wide = Math.min(CROWN_MOST, 1.45 + 0.12 * (t.height - 5)), base = crownBase(t);
      dummy.position.set(t.at.x, t.z + base, t.at.y);
      dummy.scale.set(wide, t.height - base, wide);
    }));
  });
  return out;
}

/** A fence's cross-section, left to right: how far to the side, how high above its ground, and the group of the face to the next. */
type Profile = [off: number, up: number, group: number][];
const HEDGE_H = 1.1, HEDGE_T = 0.5, WALL_H = 0.7, WALL_T = 0.25, COPING = 0.08;
/** A hedge has its shoulders cut off; a wall has a coping (group 1) on it. */
const PROFILE: Record<SceneFence['kind'], Profile> = {
  hedge: [[-HEDGE_T / 2, -FENCE_ROOT, 0], [-HEDGE_T / 2, HEDGE_H - 0.18, 0], [-HEDGE_T * 0.3, HEDGE_H, 0], [HEDGE_T * 0.3, HEDGE_H, 0], [HEDGE_T / 2, HEDGE_H - 0.18, 0], [HEDGE_T / 2, -FENCE_ROOT, 0]],
  wall: [[-WALL_T / 2, -FENCE_ROOT, 0], [-WALL_T / 2, WALL_H - COPING, 1], [-WALL_T / 2, WALL_H, 1], [WALL_T / 2, WALL_H, 1], [WALL_T / 2, WALL_H - COPING, 0], [WALL_T / 2, -FENCE_ROOT, 0]],
};

/** Adds a run of hedge or wall to `b`, mitred at its bends, with its ends closed. UVs are metres. */
function fenceRun(b: Builder, f: SceneFence, origin: Vec2): void {
  const profile = PROFILE[f.kind];
  const sides = profile.map(([off]) => offsetLine(f.pts, off));
  const along = [0];
  for (let i = 1; i < f.pts.length; i++) along.push(along[i - 1] + Math.hypot(f.pts[i].x - f.pts[i - 1].x, f.pts[i].y - f.pts[i - 1].y));
  const vert = (p: Vec2, i: number, up: number, u: number, v: number): number => b.vert(p.x, p.y, f.z[i] + up, u, v);
  /** The faces between the cross-section at points p of vertex i and at points q of vertex k. */
  const span = (p: (k: number) => Vec2, i: number, q: (k: number) => Vec2, k: number): void => {
    let across = 0;
    for (let j = 0; j + 1 < profile.length; j++) {
      const [o0, h0, g] = profile[j], [o1, h1] = profile[j + 1];
      const next = across + Math.hypot(o1 - o0, h1 - h0);
      b.quad(g, vert(p(j), i, h0, along[i], across), vert(q(j), k, h0, along[k], across), vert(q(j + 1), k, h1, along[k], next), vert(p(j + 1), i, h1, along[i], next));
      across = next;
    }
  };
  const into = (i: number) => (k: number): Vec2 => sides[k].into[i], out = (i: number) => (k: number): Vec2 => sides[k].out[i];
  const last = f.pts.length - 1;
  for (let i = 0; i <= last; i++) {
    if (i > 0 && i < last && sides.some((s) => s.into[i] !== s.out[i])) span(into(i), i, out(i), i);
    if (i < last) span(out(i), i, into(i + 1), i + 1);
  }
  for (const [i, at] of [[0, out(0)], [last, into(last)]] as const) {
    const ids = profile.map(([off, up], k) => vert(at(k), i, up, off + (at(k).x - origin.x), up));
    for (let k = 1; k + 1 < ids.length; k++) b.tri(0, ids[0], ids[k], ids[k + 1]);
  }
}

/** All the hedges as one mesh, and all the walls as another. */
function fenceMeshes(THREE: Three, kit: Kit, fences: SceneFence[], origin: Vec2): ThreeNs.Mesh[] {
  const looks = {
    hedge: () => [kit.plain('#5f8844', { surface: 'leaves' })],
    wall: () => [kit.plain('#a3957d', { surface: 'stone' }), kit.plain('#c3bcab', { surface: 'render' })],
  };
  const out: ThreeNs.Mesh[] = [];
  for (const kind of ['hedge', 'wall'] as const) {
    const b = new Builder();
    for (const f of fences) if (f.kind === kind) fenceRun(b, f, origin);
    if (b.empty) continue;
    const m: ThreeNs.Mesh = new THREE.Mesh(b.build(THREE), looks[kind]());
    m.userData = { kind };
    out.push(m);
  }
  return out;
}

/** A surface station's marker is a canopy this high (m) on posts: its node is between the tracks, and trains go through it. */
const CANOPY_AT = 5.6, CANOPY_POST = 0.2;
/** One on an island platform is this far over the platform, on posts down its middle, this far along it from its own (m). */
const ISLAND_AT = 3.9, ISLAND_POSTS = [-5.6, 0, 5.6];
/** No centre line is painted within this of the middle of a tram street (m). */
const TRAM_MIDDLE = 0.7;
/** Half the drawn width (m) of a railway or tram line. */
const HALF_LINE = { rail: RAIL_TRACK + 1.2, tram: TRAM_REACH } as const;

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

/**
 * `kit` holds the materials and textures; without one the scene makes its own, which goes when the scene is disposed.
 * `on` is the street the viewer is on: the sign at a junction names the others there.
 */
export function sceneToObject(THREE: Three, scene: Scene, kit?: Kit, on: string | null = null): ThreeNs.Group {
  const own = kit ? null : makeKit(THREE);
  const mats = kit ?? own!;
  const hold = mats.hold();
  const root = new THREE.Group();
  root.userData = { centre: scene.centre, radius: scene.radius, release: own ? own.dispose : hold.release };
  const origin = { x: Math.floor(scene.centre.x / UV_ORIGIN) * UV_ORIGIN, y: Math.floor(scene.centre.y / UV_ORIGIN) * UV_ORIGIN };
  const sq: Square = { x0: scene.centre.x - scene.radius, y0: scene.centre.y - scene.radius, x1: scene.centre.x + scene.radius, y1: scene.centre.y + scene.radius };

  // ground, facing up: of a surface with two sides, single dots at the edges of small triangles can be lit as its underside
  {
    const { x0, y0, step, n, z, fine = [] } = scene.ground;
    const b = new Builder(), finer = new Map(fine.map((f) => [f.j * n + f.i, f.z])), split = fine.length ? Math.round(Math.sqrt(fine[0].z.length)) - 1 : 1;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) b.vert(x0 + i * step, y0 + j * step, z[j * n + i], x0 + i * step - origin.x, y0 + j * step - origin.y);
    // cells that meet share the points along their edge, or hairline gaps would show between them
    const points = new Map<number, number>(), wide = n * split;
    const point = (i: number, j: number, h: number): number => {
      if (i % split === 0 && j % split === 0) return (j / split) * n + i / split;
      let id = points.get(j * wide + i);
      if (id === undefined) { const x = x0 + (i / split) * step, y = y0 + (j / split) * step; id = b.vert(x, y, h, x - origin.x, y - origin.y); points.set(j * wide + i, id); }
      return id;
    };
    for (const f of fine) {
      const ids = [...f.z].map((h, k) => point(f.i * split + (k % (split + 1)), f.j * split + Math.floor(k / (split + 1)), h)), w = split + 1;
      for (let v = 0; v < split; v++) for (let u = 0; u < split; u++) { const a = v * w + u; b.quad(0, ids[a], ids[a + w], ids[a + w + 1], ids[a + 1]); }
    }
    /** A triangle between two sides, by their points from the corner they share. */
    const fill = (p: number[], q: number[]): void => {
      b.tri(0, p[0], p[1], q[1]);
      for (let i = 1, k = 1; i + 1 < p.length || k + 1 < q.length;) {
        if (k + 1 >= q.length || (i + 1 < p.length && i <= k)) { b.tri(0, q[k], p[i], p[i + 1]); i++; } else { b.tri(0, q[k], p[i], q[k + 1]); k++; }
      }
    };
    for (let j = 0; j + 1 < n; j++) for (let i = 0; i + 1 < n; i++) {
      const a = j * n + i;
      if (finer.has(a)) continue;
      const left = i > 0 && finer.has(a - 1), right = finer.has(a + 1) && i + 2 < n, low = j > 0 && finer.has(a - n), high = finer.has(a + n);
      if (!left && !right && !low && !high) { b.quad(0, a, a + n, a + n + 1, a + 1); continue; }
      const side = (cut: boolean, i0: number, j0: number, di: number, dj: number): number[] => (cut ? Array.from({ length: split + 1 }, (_, k) => point(i0 * split + di * k, j0 * split + dj * k, 0)) : [j0 * n + i0, (j0 + dj) * n + i0 + di]);
      fill(side(low, i + 1, j, -1, 0), side(right, i + 1, j, 0, 1));
      fill(side(high, i, j + 1, 1, 0), side(left, i, j + 1, 0, -1));
    }
    const m = new THREE.Mesh(b.build(THREE), mats.plain('#62804a', { surface: 'grass', above: true }));
    m.userData = { kind: 'ground' };
    root.add(m);
  }

  // water, flat at its level
  for (const w of scene.water) {
    const b = new Builder();
    flatPolygon(THREE, b, 0, w.polygon, w.level, origin);
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), mats.plain('#3d6f9e'));
    m.userData = { kind: 'water', id: w.id, level: w.level };
    root.add(m);
  }

  // roads: carriageways, pavements, kerbs, centre lines and bridge decks, merged into one mesh each
  {
    const road = new Builder();
    const pave = new Builder();
    const path = new Builder();
    const deck = new Builder();
    const kerbs = new Builder();
    const lines = new Builder();
    const covered = carriageways(scene.roads);
    const trams = scene.lines.filter((l) => l.kind === 'tram');
    for (const [index, r] of scene.roads.entries()) {
      // the roads that this one shares a corner with
      const joined: number[] = [];
      r.ends?.forEach((c, k) => {
        if (!c) return;
        const at = r.pts[k === 0 ? 0 : r.pts.length - 1];
        scene.roads.forEach((o, j) => {
          if (j !== index && !o.bridge && o.cls !== 'footpath' && [o.pts[0], o.pts[o.pts.length - 1]].some((q) => q.x === at.x && q.y === at.y)) joined.push(j);
        });
      });
      const hidden = (p: Vec2, within?: number): boolean => covered(p, index, joined, within);
      // a pavement stops where it would lie over another street's carriageway
      const cut = r.bridge ? undefined : hidden;
      const half = r.width / 2, out = half + r.pavement;
      const edge = r.edgeZ ?? { left: r.z, right: r.z }, kerb = r.kerbZ ?? { left: r.z, right: r.z };
      // across the carriageway: right edge, centre, left edge, so that it follows the ground
      const to = r.bridge ? deck : r.cls === 'footpath' ? path : road;
      ribbon(to, 0, r.pts, sq, -half, edge.right, 0, r.z, ROAD_LIFT, undefined, 0, r.ends);
      ribbon(to, 0, r.pts, sq, 0, r.z, half, edge.left, ROAD_LIFT, undefined, 0, r.ends);
      if (r.pavement > 0) {
        ribbon(pave, 0, r.pts, sq, half, edge.left, out, kerb.left, PAVEMENT_LIFT, cut, 0, r.ends);
        ribbon(pave, 0, r.pts, sq, -out, kerb.right, -half, edge.right, PAVEMENT_LIFT, cut, 0, r.ends);
        // the kerb: a face up from the carriageway's edge and a strip on top, going where the pavement beside it goes
        const lip = Math.min(KERB_TOP, r.pavement), t = lip / r.pavement;
        for (const [side, e, k] of [[1, edge.left, kerb.left], [-1, edge.right, kerb.right]] as const) {
          const inner = e.map((z, i) => z + (k[i] - z) * t);
          ribbon(kerbs, 0, r.pts, sq, side * half, e, side * half, e, ROAD_LIFT, cut, KERB_RISE, r.ends);
          ribbon(kerbs, 0, r.pts, sq, side * half, e, side * (half + lip), inner, PAVEMENT_LIFT + 0.004, cut, 0, r.ends);
        }
      }
      if (r.cls === 'main') {
        const crossed = r.bridge ? undefined : unjoined(scene.roads, r);
        // no line under a tram track down the middle of the road
        const tracked = (p: Vec2, within = 0): boolean => trams.some((l) => projectToPolyline(l.pts, p).dist < TRAM_MIDDLE + within);
        centreLine(lines, r, sq, crossingGaps(scene.roads, r), (p, within) => tracked(p, within) || (crossed?.(p, within) ?? false));
      }
    }
    for (const [bld, colour, part, surface, offset] of [
      [road, '#4b4d52', 'carriageway', 'tarmac', 2], [path, '#b9ad94', 'footpath', 'gravel', 2], [pave, '#a7a49b', 'pavement', 'paving', 2],
      [deck, '#5d5f64', 'bridge', 'tarmac', 2], [kerbs, '#bfbcb2', 'kerb', undefined, 3], [lines, '#d9d8d0', 'centreline', undefined, 4],
    ] as const) {
      if (bld.empty) continue;
      const m = new THREE.Mesh(bld.build(THREE), mats.plain(colour, { offset, surface }));
      m.userData = { kind: 'road', part };
      root.add(m);
    }
  }

  // rail and tram lines
  const tracks = [...trackMeshes(THREE, mats, scene, sq), ...bridgeMeshes(THREE, mats, scene, sq), ...platformMeshes(THREE, mats, hold, scene, sq), ...footbridgeMeshes(THREE, mats, scene), ...pitMeshes(THREE, mats, scene, sq), ...deckMeshes(THREE, mats, scene, sq), ...overNameMeshes(THREE, mats, hold, scene), ...hallMeshes(THREE, mats, hold, scene), ...depotMeshes(THREE, mats, hold, scene, sq), ...wireMeshes(THREE, mats, scene, sq)];
  if (tracks.length) root.add(...tracks);

  // buildings
  for (const bd of scene.buildings) for (const m of buildingMesh(THREE, mats, hold, bd)) root.add(m);

  const greenery = [...fenceMeshes(THREE, mats, scene.fences, origin), ...treeMeshes(THREE, mats, scene.trees), ...furnitureMeshes(THREE, mats, scene), ...shopMeshes(THREE, scene.buildings, mats, hold, scene.centre)];
  if (greenery.length) root.add(...greenery);

  // markers: a post (or a canopy for a station) at the stated x, y, with the text kept in userData and drawn as a sprite in the browser
  const geos = new Map<string, ThreeNs.BufferGeometry>();
  const junctions = new Map<string, string[]>();
  const spot = (p: Vec2): string => `${p.x}|${p.y}`;
  for (const mk of scene.markers) {
    if (mk.kind !== 'street_sign') continue;
    const names = junctions.get(spot(mk.at));
    if (names) names.push(mk.text); else junctions.set(spot(mk.at), [mk.text]);
  }
  for (const mk of scene.markers) {
    let names = [mk.text];
    if (mk.kind === 'street_sign') {
      // one post to a junction, with a plate for each street but the viewer's own (unless there is no other)
      const all = junctions.get(spot(mk.at));
      if (!all) continue;
      junctions.delete(spot(mk.at));
      const others = all.filter((n) => n !== on);
      names = others.length ? others : all;
    }
    // an underground station's entrance is its building, with its sign: a marker box would stand in the doorway
    if (mk.entrance) {
      const o = new THREE.Object3D();
      o.position.set(mk.at.x, mk.z, mk.at.y);
      o.userData = { kind: 'marker', marker: mk.kind, text: mk.text };
      root.add(o);
      continue;
    }
    const key = mk.below ? 'station_post' : mk.island ? 'island' : mk.kind, spec = MARKER[key];
    let geo = geos.get(key);
    if (!geo) { geo = new THREE.BoxGeometry(...spec.size); geos.set(key, geo); }
    const m = new THREE.Mesh(geo, mats.plain(spec.colour));
    const stand = mk.post ?? { at: mk.at, z: mk.z };
    m.position.set(stand.at.x, stand.z + (key === 'station' ? CANOPY_AT : mk.island ? ISLAND_AT : 0) + spec.size[1] / 2, stand.at.y);
    m.userData = { kind: 'marker', marker: mk.kind, text: names.join(', '), ...(mk.kind === 'street_sign' ? { names } : {}) };
    if (key === 'station') {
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
    if (mk.island) {
      let post = geos.get('island_post');
      if (!post) { post = new THREE.BoxGeometry(0.24, ISLAND_AT, 0.24); geos.set('island_post', post); }
      m.rotation.y = -Math.atan2(mk.island.y, mk.island.x);
      for (const x of ISLAND_POSTS) {
        const leg = new THREE.Mesh(post, mats.plain(spec.colour));
        leg.position.set(x, -(spec.size[1] + ISLAND_AT) / 2, 0);
        leg.userData = { kind: 'marker' };
        m.add(leg);
      }
    }
    for (const [k, name] of names.entries()) {
      const label = hold.sprite(name);
      if (!label) continue;
      const sp = new THREE.Sprite(label);
      sp.scale.set(4, 1, 1);
      sp.position.set(0, spec.size[1] / 2 + 0.8 + k * PLATE, 0);
      sp.userData = { kind: 'marker', text: name };
      m.add(sp);
    }
    root.add(m);
  }
  shade(root);
  return root;
}

/** The sun's shadows: the ground and what lies flat on it take them, everything that stands casts them too. */
function shade(root: ThreeNs.Object3D): void {
  root.traverse((o) => {
    const m = o as ThreeNs.Mesh;
    if (!m.isMesh || (m.material as ThreeNs.Material).type === 'MeshBasicMaterial') return;
    m.receiveShadow = true;
    // a car's shadow is its body's: the wheels and glass add nothing to it; nor does a shop's front to its building's,
    // but for its awning
    const { kind, part, board } = m.userData as { kind: string; part?: string; board?: boolean };
    m.castShadow = !FLAT.has(kind) && (kind !== 'shopfront' || part === 'awning') && !board && !(kind === 'car' && part === 'trim');
  });
}

/** Put these cars in place of those in a scene's object. */
export function replaceCars(THREE: Three, root: ThreeNs.Group, kit: Kit, cars: SceneCar[]): void {
  for (const m of root.children.filter((o) => o.userData.kind === 'car') as ThreeNs.InstancedMesh[]) {
    root.remove(m);
    m.geometry.dispose();
    m.dispose();
  }
  for (const m of carMeshes(THREE, kit, cars)) { shade(m); root.add(m); }
}

/**
 * Frees what `sceneToObject` made for this scene: every geometry, and the materials and textures that nothing else
 * holds. A kit's shared ones stay until the kit goes; a scene that made its own kit takes it along.
 * Call it on the old scene before showing a new one, or the GPU fills up a little on every step.
 */
export function disposeObject(root: ThreeNs.Object3D): void {
  const geos = new Set<{ dispose(): void }>(), mats = new Set<ThreeNs.Material>(), texs = new Set<ThreeNs.Texture>();
  root.traverse((o) => {
    const m = o as ThreeNs.Mesh;
    // the instances' own buffers
    const instanced = o as ThreeNs.InstancedMesh;
    if (instanced.isInstancedMesh) instanced.dispose();
    if (m.geometry) geos.add(m.geometry);
    const list = m.material === undefined ? [] : Array.isArray(m.material) ? m.material : [m.material];
    for (const mat of list) {
      if (mat.userData.kit) continue;
      mats.add(mat);
      for (const v of Object.values(mat)) if (v && typeof v === 'object' && (v as { isTexture?: boolean }).isTexture && !(v as ThreeNs.Texture).userData.kit) texs.add(v as ThreeNs.Texture);
    }
  });
  for (const g of geos) g.dispose();
  for (const t of texs) t.dispose();
  for (const mt of mats) mt.dispose();
  (root.userData.release as (() => void) | undefined)?.();
}
