// Station platforms: a raised slab with a pale edge and a yellow line along it, and the station's name on a board.
import type * as ThreeNs from 'three';
import { dist } from '../core/geom';
import { PLATFORM, SLOPE } from '../street/platforms';
import type { Scene, ScenePlatform } from '../street/types';
import { Builder, ribbon } from './roads3d';
import type { Square } from './roads3d';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';

/** The pale slabs along the edge, and the yellow line behind them, from the platform's edge (m). */
const COPING = 0.35, YELLOW = [0.75, 0.87] as const;
/** The board: its width and height, its foot above the platform, and how far in from the back it stands (m). */
const BOARD = { wide: 3.6, tall: 0.45, foot: 1.75, back: 0.5 } as const;
/** The slab's back and ends go this far into the ground (m). */
const INTO = 0.3;

/** The platform's line and heights with its slopes on: the points at each end lie on the ground. */
function sloped(f: ScenePlatform): { pts: ScenePlatform['pts']; top: number[]; foot: number[] } {
  const n = f.pts.length, top = f.z.map((z) => z + PLATFORM.top);
  const beyond = (a: number, b: number): ScenePlatform['pts'][number] => { const p = f.pts[a], q = f.pts[b], l = dist(p, q); return { x: p.x + ((p.x - q.x) * SLOPE) / l, y: p.y + ((p.y - q.y) * SLOPE) / l }; };
  return {
    pts: [beyond(0, 1), ...f.pts, beyond(n - 1, n - 2)],
    top: [f.foot[0] - INTO, ...top, f.foot[n - 1] - INTO], foot: [f.foot[0], ...f.foot, f.foot[n - 1]].map((z) => z - INTO),
  };
}

export function platformMeshes(THREE: Three, kit: Kit, hold: Hold, scene: Scene, sq: Square): ThreeNs.Mesh[] {
  const slab = new Builder(), walls = new Builder(), coping = new Builder(), yellow = new Builder(), posts = new Builder();
  const out: ThreeNs.Mesh[] = [];
  for (const f of scene.platforms ?? []) {
    const { pts, top, foot } = sloped(f), { near, far } = PLATFORM, back = f.to ?? far;
    const strip = (b: Builder, from: number, to: number, lift: number): void => {
      if (f.side > 0) ribbon(b, 0, pts, sq, from, top, to, top, lift);
      else ribbon(b, 0, pts, sq, -to, top, -from, top, lift);
    };
    strip(slab, near + COPING, back, 0);
    strip(coping, near, near + COPING, 0);
    strip(yellow, near + YELLOW[0], near + YELLOW[1], 0.012);
    for (const off of [near, back]) ribbon(walls, 0, pts, sq, f.side * off, foot, f.side * off, top.map((z) => z - 1), 0, undefined, 1);

    // the name, to be read from both sides
    const i = f.board?.at ?? Math.floor(f.pts.length / 2), a = f.pts[i - 1], b = f.pts[i], l = dist(a, b), u = { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
    const off = f.side * (far - (f.board?.back ?? BOARD.back)), at = { x: b.x - u.y * off, y: b.y + u.x * off }, z = f.z[i] + PLATFORM.top;
    if (at.x < sq.x0 || at.x > sq.x1 || at.y < sq.y0 || at.y > sq.y1) continue;
    for (const s of [1, -1]) {
      const p = { x: at.x + (u.x * s * BOARD.wide) / 2, y: at.y + (u.y * s * BOARD.wide) / 2 }, r = 0.05;
      const ring = [[-r, -r], [r, -r], [r, r], [-r, r]].map(([x, y]) => [z - 0.1, z + BOARD.foot + BOARD.tall + 0.1].map((h) => posts.vert(p.x + x, p.y + y, h, 0, 0)));
      ring.forEach((c, k) => { const d = ring[(k + 1) % 4]; posts.quad(0, c[0], d[0], d[1], c[1]); });
    }
    const material = hold.board(f.name, '#1d3f72', '#ffffff', false);
    for (const s of [1, -1]) {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(BOARD.wide, BOARD.tall), material);
      // a plane faces +z, which is south on the map: turned to look across the track, or away from it
      const face = { x: -u.y * s, y: u.x * s };
      m.position.set(at.x + face.x * 0.03, z + BOARD.foot + BOARD.tall / 2, at.y + face.y * 0.03);
      m.rotation.y = Math.atan2(face.x, face.y);
      m.userData = { kind: 'platform', part: 'name', text: f.name, board: true };
      out.push(m);
    }
  }
  for (const [b, part, material] of [
    [slab, 'top', kit.plain('#a3a099', { surface: 'paving' })], [walls, 'side', kit.plain('#7f7a72', { surface: 'stone' })], [coping, 'edge', kit.plain('#d5d2c8')],
    [yellow, 'line', kit.plain('#e0b93a', { offset: 3 })], [posts, 'post', kit.plain('#3d4348')],
  ] as const) {
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), material);
    m.userData = { kind: 'platform', part, ...(part === 'line' ? { board: true } : {}) };
    out.push(m);
  }
  return out;
}
