// The raised stations' names on their bridges over streets: a blue board in a white frame, with an arrow to the entrance.
import type * as ThreeNs from 'three';
import { OVERNAME } from '../street/overnames';
import type { Scene } from '../street/types';
import { Builder } from './roads3d';
import type { Three } from './street3d';
import type { Hold, Kit } from './textures';

/** How far the board stands out, its white edge, and the picture of the name on it: that is eight times as long as high (m). */
const OUT = 0.1, EDGE = 0.05, WORDS = 6;
/** An arrow that points up, from its middle, for half a metre each way: its shaft and its head. */
const SHAFT = 0.1, HEAD = 0.34, NECK = 0.05;
const TURN = Math.PI / 4;

export function overNameMeshes(THREE: Three, kit: Kit, hold: Hold, scene: Scene): ThreeNs.Mesh[] {
  const board = new Builder(), white = new Builder(), out: ThreeNs.Mesh[] = [], { long, foot, top } = OVERNAME, half = long / 2, mid = (foot + top) / 2, high = top - foot;
  for (const n of (scene.decks ?? []).flatMap((d) => d.names)) {
    if (Math.hypot(n.at.x - scene.centre.x, n.at.y - scene.centre.y) > scene.radius) continue;
    // x to the right of who reads it, y up and o towards them
    const right = { x: n.out.y, y: -n.out.x };
    const v = (b: Builder, x: number, y: number, o: number): number => b.vert(n.at.x + right.x * x + n.out.x * o, n.at.y + right.y * x + n.out.y * o, n.z + mid + y + n.slope * x, x, y);
    const flat = (b: Builder, o: number, p: [number, number][]): void => { const [a, c, d, e] = p.map(([x, y]) => v(b, x, y, o)); b.quad(0, a, c, d, e); };
    const box = (x: number, y: number): [number, number][] => [[-x, -y], [x, -y], [x, y], [-x, y]];
    flat(white, OUT - 0.01, box(half, high / 2));
    flat(board, OUT, box(half - EDGE, high / 2 - EDGE));
    for (const [x0, y0, x1, y1] of [[-half, -high / 2, half, -high / 2], [half, -high / 2, half, high / 2], [half, high / 2, -half, high / 2], [-half, high / 2, -half, -high / 2]]) {
      white.quad(0, v(white, x0, y0, -0.02), v(white, x1, y1, -0.02), v(white, x1, y1, OUT - 0.01), v(white, x0, y0, OUT - 0.01));
    }
    // the arrow is at the end that it points to, and the name beside it
    const end = n.arrow < 0 ? -1 : 1, at = end * (half - high / 2 - 0.15), turn = n.arrow * TURN, c = Math.cos(turn), s = Math.sin(turn), size = high * 0.72;
    const arrow = (p: [number, number][]): void => flat(white, OUT + 0.012, p.map(([x, y]) => [at + (x * c + y * s) * size, (y * c - x * s) * size]));
    arrow([[-SHAFT, -0.5], [SHAFT, -0.5], [SHAFT, NECK], [-SHAFT, NECK]]);
    arrow([[-HEAD, NECK], [HEAD, NECK], [0, 0.5], [0, 0.5]]);
    const words = new THREE.Mesh(new THREE.PlaneGeometry(WORDS, WORDS / 8), hold.board(n.name, '#1d3f72', '#ffffff', false)), x = -end * (half - WORDS / 2 - 0.2);
    words.position.set(n.at.x + right.x * x + n.out.x * (OUT + 0.01), n.z + mid + n.slope * x, n.at.y + right.y * x + n.out.y * (OUT + 0.01));
    words.rotation.set(0, Math.atan2(n.out.x, n.out.y), Math.atan(n.slope), 'YXZ');
    words.userData = { kind: 'overname', part: 'words', text: n.name, arrow: n.arrow, board: true };
    out.push(words);
  }
  for (const [b, part, colour] of [[white, 'white', '#f2f2ee'], [board, 'board', '#1d3f72']] as const) {
    if (b.empty) continue;
    const m = new THREE.Mesh(b.build(THREE), kit.plain(colour));
    m.userData = { kind: 'overname', part };
    out.push(m);
  }
  return out;
}
