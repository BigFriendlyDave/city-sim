// Where one road runs on as another at an angle, the two meet in one mitre: no grass in the outside of the corner.
import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import type { City, GEdge } from '../../src/model/types';
import { lookOf } from '../../src/street/looks';
import { offsetRoad } from '../../src/street/offset';
import { buildScene, standOf } from '../../src/street/scene';
import type { Scene, SceneRoad } from '../../src/street/types';

const PAVEMENT = { motorway: 0, main: 2.5, local: 2, lane: 1.2, footpath: 0 } as const;
/** One road's end at a corner: its points from the node outwards. */
interface End { e: GEdge; pts: Vec2[] }
/** A node where exactly two streets of one width meet, neither a bridge: found from the city's graph alone. */
interface Node { at: Vec2; a: End; b: End; turn: number; half: number; out: number }

function cornersOf(city: City): Node[] {
  const ends = new Map<number, End[]>();
  for (const e of city.roads.edges) {
    if (e.cls === 'footpath') continue;
    for (const [id, pts] of [[e.a, e.pts], [e.b, [...e.pts].reverse()]] as const) {
      const l = ends.get(id);
      if (l) l.push({ e, pts }); else ends.set(id, [{ e, pts }]);
    }
  }
  const out: Node[] = [];
  for (const [, l] of [...ends].sort((p, q) => p[0] - q[0])) {
    if (l.length !== 2 || l.some((x) => x.e.bridge) || l[0].e.width !== l[1].e.width || l[0].e.cls !== l[1].e.cls) continue;
    const [a, b] = l, at = a.pts[0];
    const u = unit(at, a.pts[1]), v = unit(at, b.pts[1]);
    const turn = 180 - (Math.acos(Math.max(-1, Math.min(1, u.x * v.x + u.y * v.y))) * 180) / Math.PI;
    out.push({ at, a, b, turn, half: a.e.width / 2, out: a.e.width / 2 + PAVEMENT[a.e.cls] });
  }
  return out;
}
const unit = (a: Vec2, b: Vec2): Vec2 => { const l = dist(a, b); return { x: (b.x - a.x) / l, y: (b.y - a.y) / l }; };

/** The outside of the corner `off` metres out: from the node to each road's side, and the mitre (or the bevel) between. */
function outside(n: Node, off: number): Vec2[] {
  const u = unit(n.at, n.a.pts[1]), v = unit(n.at, n.b.pts[1]);
  // square to each road, on the side away from the other
  const away = (d: Vec2, other: Vec2): Vec2 => (-d.y * other.x + d.x * other.y > 0 ? { x: d.y, y: -d.x } : { x: -d.y, y: d.x });
  const p = away(u, v), q = away(v, u);
  const step = (d: Vec2, k: number): Vec2 => ({ x: n.at.x + d.x * k, y: n.at.y + d.y * k });
  const poly = [n.at, step(p, off)];
  const along = p.x * q.x + p.y * q.y;
  // mitred up to 120 degrees; beyond, cut off by a straight piece that touches the circle `off` round the node
  if (n.turn <= 120) poly.push(step({ x: p.x + q.x, y: p.y + q.y }, off / (1 + along)));
  else {
    const l = Math.hypot(p.x + q.x, p.y + q.y), b = { x: (p.x + q.x) / l, y: (p.y + q.y) / l };
    for (const [side, dir] of [[p, u], [q, v]] as const) {
      // on past the end of the road as far as the piece
      const run = (1 - (side.x * b.x + side.y * b.y)) / -(dir.x * b.x + dir.y * b.y);
      poly.push(step({ x: side.x - dir.x * run, y: side.y - dir.y * run }, off));
    }
  }
  poly.push(step(q, off));
  return poly;
}

/** Points of a polygon on a grid, none within 8 cm of its edge. */
function inside(poly: Vec2[]): Vec2[] {
  const xs = poly.map((p) => p.x), ys = poly.map((p) => p.y), out: Vec2[] = [];
  const line = [...poly, poly[0]];
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.37) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 0.37) {
    if (pointInPolygon({ x, y }, poly) && projectToPolyline(line, { x, y }).dist > 0.08) out.push({ x, y });
  }
  return out;
}

const roadsOnly = (s: Scene): THREE.Group => {
  const g = sceneToObject(THREE, { ...s, buildings: [], markers: [], trees: [], fences: [], water: [], lines: [] });
  g.updateMatrixWorld(true);
  return g;
};
const ray = new THREE.Raycaster();
function top(g: THREE.Group, p: Vec2): string | null {
  ray.set(new THREE.Vector3(p.x, 2000, p.y), new THREE.Vector3(0, -1, 0));
  const hit = ray.intersectObjects(g.children.filter((m) => m.userData.kind === 'road'))[0];
  return hit ? (hit.object.userData.part as string) : null;
}

interface Case { city: City; bent: Node[] }
const cases: Case[] = [];
beforeAll(() => {
  for (const seed of [1, 1211232]) {
    const city = generateCity(seed, { size: 15000 });
    // (roads that all but double back on themselves, or have a tiny first segment, keep their square ends)
    cases.push({ city, bent: cornersOf(city).filter((n) => n.turn > 5 && n.turn < 168 && [n.a, n.b].every((x) => dist(x.pts[0], x.pts[1]) >= 1)) });
  }
}, 600_000);

/** A spread of the corners, and the sharpest of them. */
const sample = (l: Node[]): Node[] => [...l.filter((_, i) => i % Math.ceil(l.length / 60) === 0), ...[...l].sort((a, b) => b.turn - a.turn).slice(0, 8)];
const near = (n: Node): Scene => buildScene(cases.find((c) => c.bent.includes(n))!.city, { pos: n.at }, 60);
/** The scene's road along an edge: the one with its ends. */
const roadOf = (s: Scene, e: GEdge): SceneRoad => {
  const same = (p: Vec2, q: Vec2): boolean => p.x === q.x && p.y === q.y;
  const at = (l: Vec2[], p: Vec2): boolean => l.some((q) => same(p, q));
  // (two edges can join the same two nodes: every point has to lie on this one)
  return s.roads.find((r) => r.width === e.width && same(r.pts[0], e.pts[0]) && same(r.pts[r.pts.length - 1], e.pts[e.pts.length - 1]) && e.pts.every((p) => at(r.pts, p)) && r.pts.every((p) => projectToPolyline(e.pts, p).dist < 1e-6))!;
};

describe('road corners', () => {
  it('has carriageway, then kerb and pavement, all over the outside of every corner', () => {
    for (const { bent } of cases) {
      expect(bent.length).toBeGreaterThan(200);
      let road = 0, pave = 0;
      const bare: string[] = [];
      for (const n of sample(bent)) {
        const g = roadsOnly(near(n));
        const carriageway = outside(n, n.half);
        // a footpath that ends at the node is drawn over its end, as at any junction
        const onPath = (p: Vec2): boolean => cases.some((c) => c.bent.includes(n) && c.city.roads.edges.some((e) => e.cls === 'footpath' && projectToPolyline(e.pts, p).dist < e.width / 2 + 0.01));
        for (const p of inside(carriageway)) {
          road++;
          const t = top(g, p);
          if (t !== 'carriageway' && !(t === 'footpath' && onPath(p))) bare.push(`carriageway at ${p.x.toFixed(1)},${p.y.toFixed(1)} (${n.turn.toFixed(0)} deg): ${top(g, p)}`);
        }
        const roads = [n.a.e.pts, n.b.e.pts];
        for (const p of inside(outside(n, n.out))) {
          // beyond the carriageway and its edge; a sharp corner's bevel leaves the round of the pavement's mitre out
          if (pointInPolygon(p, carriageway) || projectToPolyline([...carriageway, carriageway[0]], p).dist < 0.08 || roads.some((r) => projectToPolyline(r, p).dist < n.half + 0.05)) continue;
          pave++;
          const t = top(g, p);
          // another street may lie there
          if (t !== 'pavement' && t !== 'kerb' && t !== 'carriageway') bare.push(`pavement at ${p.x.toFixed(1)},${p.y.toFixed(1)} (${n.turn.toFixed(0)} deg): ${t}`);
        }
        disposeObject(g);
      }
    expect(bare.slice(0, 5), `${bare.length} bare of ${road + pave}`).toEqual([]);
      expect(road).toBeGreaterThan(2000);
      expect(pave).toBeGreaterThan(2000);
    }
  }, 120_000);

  // two roads can share a corner at one end and meet again further along, most often at a junction at both their other ends
  it('leaves the other road of a corner clear wherever the two come together again', () => {
    for (const { city, bent } of cases) {
      const over: string[] = [];
      let checked = 0;
      for (const n of bent) for (const [end, other] of [[n.a, n.b], [n.b, n.a]]) {
        const spots: Vec2[] = [];
        for (let i = 1; i < end.pts.length; i++) {
          const a = end.pts[i - 1], u = unit(a, end.pts[i]), l = dist(a, end.pts[i]);
          for (let s = 0; s < l; s++) for (const off of [0.1, 0.5, 1, -0.1, -0.5, -1].map((o) => o + Math.sign(o) * n.half)) {
            const p = { x: a.x + u.x * s - u.y * off, y: a.y + u.y * s + u.x * off };
            // on this road's kerb or pavement, and well inside the other's carriageway
            if (dist(p, n.at) > 14 && projectToPolyline(other.pts, p).dist < n.half - 0.3 && projectToPolyline(end.pts, p).dist > n.half + 0.05) spots.push(p);
          }
        }
        if (!spots.length) continue;
        const g = roadsOnly(buildScene(city, { pos: spots[0] }, 30));
        for (const p of spots.filter((q) => dist(q, spots[0]) < 25)) {
          checked++;
          const t = top(g, p);
          if (t === 'pavement' || t === 'kerb') over.push(`${t} at ${p.x.toFixed(1)},${p.y.toFixed(1)}`);
        }
        disposeObject(g);
      }
      expect(checked).toBeGreaterThan(50);
      expect(over.slice(0, 5), `${over.length} of ${checked}`).toEqual([]);
    }
  }, 120_000);

  it('gives both roads the same points and heights where they meet', () => {
    let points = 0;
    for (const { bent } of cases) for (const n of sample(bent)) {
      const s = near(n);
      /** A road's points and heights at the node, as if it arrived there: its left, centre and right. */
      const meet = (end: End): { p: Vec2; z: number }[] => {
        const r = roadOf(s, end.e);
        const atEnd = dist(r.pts[r.pts.length - 1], n.at) < 1e-9 && dist(end.pts[0], end.e.pts[0]) > 1e-9;
        const i = atEnd ? r.pts.length - 1 : 0, turn = atEnd ? 1 : -1;
        const at = (off: number, z: number[]): { p: Vec2; z: number } => {
          const o = offsetRoad(r.pts, off * turn, r.ends);
          // the seam: where the road leaves off
          return { p: (atEnd ? o.out : o.into)[i], z: z[i] };
        };
        const side = (l: { left: number[]; right: number[] }, k: 1 | -1): number[] => (k * turn > 0 ? l.left : l.right);
        const out = [at(0, r.z)];
        for (const k of [1, -1] as const) out.push(at(k * n.half, side(r.edgeZ!, k)), at(k * n.out, side(r.kerbZ ?? r.edgeZ!, k)));
        return out;
      };
      const a = meet(n.a), b = meet(n.b);
      // b comes the other way: its left is a's right
      const mirrored = [b[0], b[3], b[4], b[1], b[2]];
      const u = unit(n.at, n.a.pts[1]), v = unit(n.at, n.b.pts[1]);
      // the inside of a corner is mitred too, unless an edge is too short for it
      const inner = u.y * v.x - u.x * v.y > 0;
      const roomy = [n.a, n.b].every((x) => dist(x.pts[0], x.pts[1]) > 2 * n.out * Math.tan((n.turn * Math.PI) / 360));
      a.forEach((q, k) => {
        // as a arrives, its heading is -u, and v is to its left when `inner`
        const onInside = k > 0 && (k <= 2) === inner;
        if (onInside && !roomy) return;
        points++;
        expect([q.p.x, q.p.y, q.z], `${n.turn.toFixed(0)} deg at ${n.at.x},${n.at.y}, point ${k}`).toEqual([mirrored[k].p.x, mirrored[k].p.y, mirrored[k].z]);
      });
    }
    expect(points).toBeGreaterThan(400);
  }, 120_000);

  it('is the same corner from 70 m away', () => {
    let checked = 0;
    for (const { city, bent } of cases) for (const n of sample(bent).slice(0, 30)) {
      const a = near(n), b = buildScene(city, { pos: { x: n.at.x + 70, y: n.at.y + 20 } }, 120);
      for (const end of [n.a, n.b]) {
        const at = (s: Scene): unknown => {
          const r = roadOf(s, end.e);
          const i = dist(r.pts[0], n.at) < 1e-9 ? 0 : r.pts.length - 1;
          return [r.ends, r.z[i], r.edgeZ?.left[i], r.edgeZ?.right[i], r.kerbZ?.left[i], r.kerbZ?.right[i]];
        };
        expect(at(b)).toEqual(at(a));
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(80);
  }, 120_000);

  // no tree of the test cities grows by a corner: lay park over them
  it('keeps the trees of a park off the new corner', () => {
    const { city, bent } = cases[0];
    const corners = bent.filter((n) => n.turn > 60 && n.turn <= 120).slice(0, 60);
    const openSpaces = corners.map((n, i) => ({ id: `p${i}`, kind: 'park' as const, polygon: [[-30, -30], [30, -30], [30, 30], [-30, 30]].map(([x, y]) => ({ x: n.at.x + x, y: n.at.y + y })) }));
    const parked = { ...city, openSpaces };
    let trees = 0;
    for (const n of corners) {
      const walk = outside(n, n.out);
      for (const t of buildScene(parked, { pos: n.at }, 25).trees) {
        trees++;
        const off = pointInPolygon(t.at, walk) ? 0 : projectToPolyline([...walk, walk[0]], t.at).dist;
        expect(off, `tree at ${t.at.x},${t.at.y}`).toBeGreaterThan(1.99);
      }
    }
    expect(trees).toBeGreaterThan(200);
  }, 120_000);

  // no door with steps of the test cities is by a corner: put one in front of such a door
  it('stops door steps short of the corner\'s carriageway, beyond where either road\'s line reaches', () => {
    const { city } = cases[0];
    const plot = city.plots.find((p) => { const l = lookOf(city, p); return l !== null && standOf(city, p, l).steps.length === 1 && standOf(city, p, l).doors.length === 1; })!;
    const look = lookOf(city, plot)!, F = plot.footprint;
    const was = standOf(city, plot, look).steps[0];
    const l = dist(F[0], F[1]);
    let nx = (F[1].y - F[0].y) / l, ny = -(F[1].x - F[0].x) / l;
    if ((was.at.x - (F[0].x + F[2].x) / 2) * nx + (was.at.y - (F[0].y + F[2].y) / 2) * ny < 0) { nx = -nx; ny = -ny; }
    // a right angle whose outer corner points at the door: the node 5.5 m beyond the foot of the steps, so both roads'
    // lines stay more than half their width (4.5 m) away, while the corner reaches 6.4 m towards the door
    const reach = was.count * was.tread + 5.5;
    const node = { x: was.at.x + nx * reach, y: was.at.y + ny * reach };
    const leg = (side: number): Vec2 => ({ x: node.x + ((nx + side * -ny) / Math.SQRT2) * 40, y: node.y + ((ny + side * nx) / Math.SQRT2) * 40 });
    const edge = (id: number, side: number): GEdge => ({ id, a: 1, b: id + 1, pts: [node, leg(side)], width: 9, cls: 'local', bridge: false });
    const roads = { nodes: [{ id: 1, ...node }, { id: 2, ...leg(1) }, { id: 3, ...leg(-1) }], edges: [edge(1, 1), edge(2, -1)] };
    const steps = standOf({ ...city, roads }, plot, look).steps;
    for (const st of steps) expect(st.tread).toBeLessThan(was.tread);
    const end = steps[0] ? steps[0].count * steps[0].tread : 0;
    expect(end).toBeLessThan(reach - 4.5 * Math.SQRT2);
  });

  it('has no tree, fence or door step of the city on a new corner', () => {
    let fences = 0, trees = 0, doors = 0;
    for (const { city, bent } of cases) for (const n of bent.filter((x, i) => i % 3 === 0 || x.turn > 120)) {
      const s = buildScene(city, { pos: n.at }, 40);
      const walk = outside(n, n.out), road = outside(n, n.half);
      const off = (p: Vec2, poly: Vec2[]): number => (pointInPolygon(p, poly) ? 0 : projectToPolyline([...poly, poly[0]], p).dist);
      for (const f of s.fences) for (const p of f.pts) { if (dist(p, n.at) < 20) fences++; expect(off(p, walk), `fence at ${p.x},${p.y}`).toBeGreaterThan(0.29); }
      for (const t of s.trees) { if (dist(t.at, n.at) < 20) trees++; expect(off(t.at, walk), `tree at ${t.at.x},${t.at.y}`).toBeGreaterThan(1.99); }
      for (const b of s.buildings) for (const st of b.steps) {
        doors++;
        const F = b.footprint, l = dist(F[0], F[1]);
        // out from the front
        let out = { x: (F[1].y - F[0].y) / l, y: -(F[1].x - F[0].x) / l };
        const c = F.reduce((m, p) => ({ x: m.x + p.x / F.length, y: m.y + p.y / F.length }), { x: 0, y: 0 });
        if ((st.at.x - c.x) * out.x + (st.at.y - c.y) * out.y < 0) out = { x: -out.x, y: -out.y };
        for (const u of [-st.width / 2, 0, st.width / 2]) {
          const end = st.count * st.tread;
          const p = { x: st.at.x + out.x * end - out.y * u, y: st.at.y + out.y * end + out.x * u };
          expect(off(p, road), `steps at ${st.at.x},${st.at.y}`).toBeGreaterThan(0);
        }
      }
    }
    expect(fences + trees).toBeGreaterThan(100);
    expect(doors).toBeGreaterThan(20);
  }, 120_000);
});
