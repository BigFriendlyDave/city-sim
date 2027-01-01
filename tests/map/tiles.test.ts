import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { TileCache, busSegments } from '../../src/map/tiles';
import { entranceOf } from '../../src/map/picking';
import { raisedRuns } from '../../src/map/raisedruns';
import { CAMPUS_TYPES, COLORS, ROAD_ORDER, ROAD_STYLE } from '../../src/map/style';
import { BUS_COLOUR } from '../../src/gen/transit/bus';
import type { City } from '../../src/model/types';

const calls: string[] = [];
class StubCtx {
  fillStyle = ''; strokeStyle = ''; lineWidth = 1; lineCap = ''; lineJoin = ''; imageSmoothingEnabled = true;
  createImageData(w: number, h: number) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; }
}
const pts: [number, number][] = [];
/** Every stroke with the style it was drawn in: segments in tile pixels. */
interface Stroke { colour: string; width: number; dash: number[]; segs: [number, number, number, number][] }
const strokes: Stroke[] = [];
let path: [number, number, number, number][] = [];
let dash: number[] = [];
let cur: [number, number] = [0, 0];
let moves: [number, number][] = [];
(StubCtx.prototype as any).moveTo = function (x: number, y: number) { calls.push('moveTo'); pts.push([x, y]); moves.push([x, y]); cur = [x, y]; };
(StubCtx.prototype as any).lineTo = function (x: number, y: number) { calls.push('lineTo'); pts.push([x, y]); path.push([cur[0], cur[1], x, y]); cur = [x, y]; };
(StubCtx.prototype as any).beginPath = function () { calls.push('beginPath'); path = []; moves = []; };
(StubCtx.prototype as any).setLineDash = function (d: number[]) { calls.push('setLineDash'); dash = d; };
(StubCtx.prototype as any).stroke = function () {
  calls.push('stroke');
  strokes.push({ colour: this.strokeStyle, width: this.lineWidth, dash, segs: path.slice() });
};
/** Every circle drawn: centre and radius in tile pixels, with the fill and stroke styles current at the time. */
const arcs: { x: number; y: number; r: number; fill: string; stroke: string; width: number }[] = [];
(StubCtx.prototype as any).arc = function (x: number, y: number, r: number) {
  calls.push('arc');
  arcs.push({ x, y, r, fill: this.fillStyle, stroke: this.strokeStyle, width: this.lineWidth });
};
for (const m of ['fillRect', 'closePath', 'fill', 'drawImage', 'putImageData']) {
  (StubCtx.prototype as any)[m] = function () { calls.push(m); };
}
/** Every fill: its colour and the subpath starts (tile pixels). */
const fills: { colour: string; moves: [number, number][] }[] = [];
(StubCtx.prototype as any).fill = function () { calls.push('fill'); fills.push({ colour: this.fillStyle, moves: moves.slice() }); };
class StubCanvas {
  constructor(public width: number, public height: number) {}
  getContext() { return new StubCtx(); }
}

let city: City;
beforeAll(() => {
  (globalThis as any).OffscreenCanvas = StubCanvas;
  city = generateCity(7, { size: 3000 });
}, 60000);

describe('TileCache', () => {
  it('renders requested tiles within budget; get is null then an image', () => {
    const cache = new TileCache(city, 256, 512);
    expect(cache.get(2, 1, 1)).toBeNull();
    expect(cache.get(5, 10, 10)).toBeNull();
    const n = cache.renderPending(1000);
    expect(n).toBe(2);
    expect(cache.get(2, 1, 1)).toBeInstanceOf(StubCanvas);
    expect(cache.get(5, 10, 10)).not.toBeNull();
    expect(calls).toContain('fill');
    expect(calls).toContain('stroke');
  });

  it('rejects out-of-range tiles', () => {
    const cache = new TileCache(city);
    expect(cache.get(10, 0, 0)).toBeNull();
    expect(cache.get(2, 4, 0)).toBeNull();
    expect(cache.renderPending(100)).toBe(0);
  });

  it('respects a zero budget by rendering at most one tile', () => {
    const cache = new TileCache(city);
    for (let i = 0; i < 6; i++) cache.get(4, i, 0);
    expect(cache.renderPending(0)).toBe(1);
    expect(cache.hasPending()).toBe(true);
  });

  it('evicts to maxTiles, least recently used first', () => {
    const cache = new TileCache(city, 256, 4);
    for (let i = 0; i < 8; i++) cache.get(3, i, 0);
    cache.renderPending(1e6);
    expect(cache.tileCount).toBe(4);
    // newest requests render first, so the earliest requests are the last rendered and survive
    expect(cache.peek(3, 0, 0)).not.toBeNull();
    expect(cache.peek(3, 7, 0)).toBeNull();
  });

  it('draws a wide road whose centreline is just outside the tile but whose body reaches in', () => {
    const fake = {
      ...city, plots: [], water: [], openSpaces: [], districts: [], terrain: { ...city.terrain, w: 0, h: 0 },
      rail: { nodes: [], edges: [] },
      roads: { nodes: [], edges: [{ id: 0, a: 0, b: 1, cls: 'motorway', width: 60, bridge: false,
        pts: [{ x: 1140, y: 0 }, { x: 1140, y: 375 }] }] },
    } as unknown as City;
    // z3 tile (2,0) spans x 750..1125 m, y 0..375 m; 256 px across, so the road centre is at ~266 px.
    const cache = new TileCache(fake);
    cache.get(3, 2, 0);
    pts.length = 0;
    cache.renderPending(1000);
    expect(pts.some(([x]) => x > 256 && x < 300)).toBe(true);
  });

  it('does not cache a tile when no 2d context is available', () => {
    const cache = new TileCache(city);
    const orig = StubCanvas.prototype.getContext;
    StubCanvas.prototype.getContext = () => null as any;
    cache.get(1, 0, 0);
    cache.renderPending(100);
    StubCanvas.prototype.getContext = orig;
    expect(cache.tileCount).toBe(0);
  });

  describe('raised railways', () => {
    /** The city with one line across it, `dir` away from a raised station at its middle. */
    const withRise = (dir: 1 | -1): City => {
      const mid = city.size / 2, line = [{ x: mid, y: mid }, { x: mid + 200, y: mid }, { x: mid + 600, y: mid }], pts = dir > 0 ? line : [...line].reverse();
      const rise = { edge: 1, at: dir > 0 ? 0 : 600, dir, flat: 100, long: 200 };
      return { ...city, rail: { lines: [], nodes: [{ id: 1, ...line[0], hall: { up: { z: 9, rises: [rise] } } } as unknown as City['rail']['nodes'][number]], edges: [{ id: 1, a: 1, b: 2, pts, bridge: false, tunnel: false, lineIds: [] }] } };
    };

    it('are over the streets until half way down, whichever way their edges run', () => {
      for (const dir of [1, -1] as const) {
        const [run, ...more] = raisedRuns(withRise(dir)), xs = run.map((p) => p.x - city.size / 2);
        expect(more).toEqual([]);
        expect(Math.min(...xs)).toBeCloseTo(0, 6); expect(Math.max(...xs)).toBeCloseTo(200, 6);
      }
      expect(raisedRuns(city)).toEqual([]);
    });

    it('are drawn after the streets that they go over', () => {
      const z = 3, at = Math.floor((city.size / 2 + 50) / (city.size / (1 << z))), cache = new TileCache(withRise(1)), road = new Set(ROAD_ORDER.map((c) => ROAD_STYLE[c].fill));
      cache.get(z, at, 1 << (z - 1));
      strokes.length = 0;
      cache.renderPending(1000);
      const last = (f: (s: Stroke) => boolean): number => strokes.map(f).lastIndexOf(true);
      expect(last((s) => road.has(s.colour))).toBeGreaterThan(-1);
      expect(last((s) => s.colour === COLORS.rail)).toBeGreaterThan(last((s) => road.has(s.colour)));
    });
  });

  describe('tunnels', () => {
    const distToSeg = (px: number, py: number, [ax, ay, bx, by]: [number, number, number, number]): number => {
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };
    /** Strokes of one tile in the given colour, as a stand-in for sampling pixels. */
    const tileStrokes = (c: City, z: number, tx: number, ty: number, colour: string): Stroke[] => {
      const cache = new TileCache(c);
      cache.get(z, tx, ty);
      strokes.length = 0;
      cache.renderPending(1000);
      return strokes.filter((s) => s.colour === colour);
    };
    const railCity = () => generateCity(4, { size: 4000 });

    it('draws tunnel edges in the tunnel colour at z5, and surface rail in the rail colour', () => {
      const c = railCity();
      const z = 5, span = c.size / (1 << z), k = 256 / span;
      const e = c.rail.edges.find((x) => x.tunnel)!;
      expect(e).toBeTruthy();
      const a = e.pts[0], b = e.pts[1];
      const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const tx = Math.floor(m.x / span), ty = Math.floor(m.y / span);
      const px = (m.x - tx * span) * k, py = (m.y - ty * span) * k;
      const hit = tileStrokes(c, z, tx, ty, COLORS.railTunnel);
      // a 3x3 neighbourhood of the midpoint is within 1.5 px of some tunnel segment
      expect(hit.some((s) => s.segs.some((g) => distToSeg(px, py, g) <= 1.5))).toBe(true);
      expect(hit.every((s) => s.dash.length > 0 && s.width <= 2.5)).toBe(true);
      // surface rail strokes never include a tunnel edge's midpoint
      expect(tileStrokes(c, z, tx, ty, COLORS.rail).some((s) => s.segs.some((g) => distToSeg(px, py, g) <= 1.5))).toBe(false);
    });

    it('does not draw tunnels below z2', () => {
      const c = railCity();
      expect(tileStrokes(c, 1, 0, 0, COLORS.railTunnel)).toHaveLength(0);
      expect(tileStrokes(c, 1, 1, 1, COLORS.railTunnel)).toHaveLength(0);
    });

    it('draws a short tick across the track at each portal', () => {
      const c = railCity();
      const z = 5, span = c.size / (1 << z), k = 256 / span;
      const p = c.rail.nodes.find((n) => n.portal)!;
      const e = c.rail.edges.find((x) => x.a === p.id || x.b === p.id)!;
      const [o, q] = e.a === p.id ? [e.pts[0], e.pts[1]] : [e.pts[e.pts.length - 1], e.pts[e.pts.length - 2]];
      const dl = Math.hypot(q.x - o.x, q.y - o.y), dx = (q.x - o.x) / dl, dy = (q.y - o.y) / dl;
      const tx = Math.floor(p.x / span), ty = Math.floor(p.y / span);
      const px = (p.x - tx * span) * k, py = (p.y - ty * span) * k;
      const ticks = tileStrokes(c, z, tx, ty, COLORS.rail).flatMap((s) => s.segs).filter((g) => {
        const l = Math.hypot(g[2] - g[0], g[3] - g[1]);
        return l >= 3 && l <= 24 && distToSeg(px, py, g) <= 1.5 && Math.abs(((g[2] - g[0]) * dx + (g[3] - g[1]) * dy) / l) < 0.2;
      });
      expect(ticks.length).toBeGreaterThan(0);
    });
  });

  describe('underground', () => {
    const distToSeg = (px: number, py: number, [ax, ay, bx, by]: [number, number, number, number]): number => {
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };

    it('draws underground routes in colour', () => {
      const t = city.transit!;
      const route = t.routes.find((r) => r.mode === 'underground')!;
      expect(route).toBeTruthy();
      const s = t.stops.find((x) => x.id === route.stopIds[1])!;
      const z = 4, span = city.size / (1 << z), k = 256 / span;
      const tx = Math.floor(s.at.x / span), ty = Math.floor(s.at.y / span);
      const px = (s.at.x - tx * span) * k, py = (s.at.y - ty * span) * k;
      const door = entranceOf(city, s.id)!.at;
      const dx = (door.x - tx * span) * k, dy = (door.y - ty * span) * k;
      const draw = (withTransit: boolean) => {
        const cache = new TileCache(city);
        if (withTransit) cache.setTransit(t);
        cache.get(z, tx, ty);
        strokes.length = 0; arcs.length = 0;
        cache.renderPending(1000);
      };
      draw(false);
      expect(strokes.some((x) => x.colour === route.colour)).toBe(false);
      draw(true);
      // the track: 3 px, dashed [6, 4], passing within 6 px of the stop; the stop rings are the 2 px, undashed strokes
      const track = strokes.filter((x) => x.colour === route.colour && x.segs.length > 0);
      expect(track.some((x) => x.segs.some((g) => distToSeg(px, py, g) <= 6))).toBe(true);
      expect(track.every((x) => x.width === 3 && x.dash.join() === '6,4')).toBe(true);
      expect(strokes.filter((x) => x.colour === route.colour && x.segs.length === 0).every((x) => x.width === 2 && x.dash.length === 0)).toBe(true);
      // the ring stands at the station's entrance, and none at its platform
      const ring = arcs.find((a) => Math.hypot(a.x - dx, a.y - dy) < 0.5)!;
      expect(ring).toMatchObject({ r: 4, fill: '#ffffff', stroke: route.colour, width: 2 });
      if (Math.hypot(dx - px, dy - py) > 0.5) expect(arcs.some((a) => Math.hypot(a.x - px, a.y - py) < 0.5)).toBe(false);
    });

    it('setTransit drops the cached tiles', () => {
      const cache = new TileCache(city);
      cache.get(2, 1, 1);
      cache.renderPending(1000);
      expect(cache.tileCount).toBe(1);
      cache.setTransit(city.transit!);
      expect(cache.tileCount).toBe(0);
      expect(cache.peek(2, 1, 1)).toBeNull();
    });
  });

  describe('trams', () => {
    const distToSeg = (px: number, py: number, [ax, ay, bx, by]: [number, number, number, number]): number => {
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };
    /** Render the tile at z holding world point w, with transit; returns w in tile pixels. */
    const drawAt = (c: City, z: number, w: { x: number; y: number }) => {
      const span = c.size / (1 << z), k = 256 / span;
      const tx = Math.floor(w.x / span), ty = Math.floor(w.y / span);
      const cache = new TileCache(c);
      cache.setTransit(c.transit!);
      cache.get(z, tx, ty);
      strokes.length = 0; arcs.length = 0;
      cache.renderPending(1000);
      return { px: (w.x - tx * span) * k, py: (w.y - ty * span) * k };
    };

    it('draws tram routes in colour', () => {
      const route = city.transit!.routes.find((r) => r.mode === 'tram')!;
      expect(route).toBeTruthy();
      const s = city.transit!.stops.find((x) => x.id === route.stopIds[1])!;
      const { px, py } = drawAt(city, 4, s.at);
      const track = strokes.filter((x) => x.colour === route.colour && x.segs.length > 0);
      expect(track.some((x) => x.width === 3 && x.dash.length === 0 && x.segs.some((g) => distToSeg(px, py, g) <= 4))).toBe(true);
    });

    it('tram stop markers from TRAM_STOP_MIN_Z', () => {
      const route = city.transit!.routes.find((r) => r.mode === 'tram')!;
      const s = city.transit!.stops.find((x) => x.id === route.stopIds[1])!;
      let { px, py } = drawAt(city, 5, s.at);
      expect(strokes.some((x) => x.colour === '#333333' && x.width === 1.5 && x.segs.some((g) => distToSeg(px, py, g) <= 4))).toBe(true);
      ({ px, py } = drawAt(city, 2, s.at));
      expect(strokes.some((x) => x.colour === '#333333' && x.segs.some((g) => distToSeg(px, py, g) <= 6))).toBe(false);
    });

    it('shared streets draw both routes side by side', () => {
      const c = generateCity(8, { size: 6000 });
      const [a, b] = c.transit!.routes.filter((r) => r.mode === 'tram');
      expect(b).toBeTruthy();
      const key = (p: { x: number; y: number }, q: { x: number; y: number }) => [`${p.x},${p.y}`, `${q.x},${q.y}`].sort().join('|');
      const inB = new Set(b.track.slice(1).map((q, i) => key(b.track[i], q)));
      const i = a.track.findIndex((q, j) => j > 0 && inB.has(key(a.track[j - 1], q)) && Math.hypot(q.x - a.track[j - 1].x, q.y - a.track[j - 1].y) > 30);
      expect(i).toBeGreaterThan(0);
      const mid = { x: (a.track[i - 1].x + a.track[i].x) / 2, y: (a.track[i - 1].y + a.track[i].y) / 2 };
      const { px, py } = drawAt(c, 6, mid);
      const nearest = (colour: string) => {
        let best: [number, number, number, number] | null = null, bd = Infinity;
        for (const x of strokes) if (x.colour === colour && x.width === 3) for (const g of x.segs) { const d = distToSeg(px, py, g); if (d < bd) { bd = d; best = g; } }
        return { g: best!, d: bd };
      };
      const na = nearest(a.colour), nb = nearest(b.colour);
      expect(na.d).toBeLessThanOrEqual(6);
      expect(nb.d).toBeLessThanOrEqual(6);
      // the two lines' nearest segments are apart: the midpoint of one is at least 2 px from the other
      const mx = (na.g[0] + na.g[2]) / 2, my = (na.g[1] + na.g[3]) / 2;
      expect(distToSeg(mx, my, nb.g)).toBeGreaterThanOrEqual(2);
    }, 120000);
  });
  describe('buses', () => {
    let bc: City;
    beforeAll(() => { bc = generateCity(1, { size: 6000 }); }, 120000);
    const distToSeg = (px: number, py: number, [ax, ay, bx, by]: [number, number, number, number]): number => {
      const dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    };
    const drawAt = (c: City, z: number, w: { x: number; y: number }) => {
      const span = c.size / (1 << z), k = 256 / span;
      const tx = Math.floor(w.x / span), ty = Math.floor(w.y / span);
      const cache = new TileCache(c);
      cache.setTransit(c.transit!);
      cache.get(z, tx, ty);
      strokes.length = 0; arcs.length = 0;
      cache.renderPending(1000);
      return { px: (w.x - tx * span) * k, py: (w.y - ty * span) * k };
    };
    const key = (p: { x: number; y: number }, q: { x: number; y: number }) => [`${p.x},${p.y}`, `${q.x},${q.y}`].sort().join('|');
    const buses = () => bc.transit!.routes.filter((r) => r.mode === 'bus');

    it('busSegments draws each shared segment once', () => {
      const keys = new Set<string>();
      for (const r of buses()) for (let i = 1; i < r.track.length; i++) keys.add(key(r.track[i - 1], r.track[i]));
      expect(busSegments(buses()).length).toBe(keys.size);
    });

    it('bus lines and stops from BUS_MIN_Z', () => {
      const r = buses()[0];
      const s = bc.transit!.stops.find((x) => x.id === r.stopIds[1])!;
      let { px, py } = drawAt(bc, 5, s.at);
      expect(strokes.some((x) => x.colour === BUS_COLOUR && x.width === 2 && x.dash.length === 0 && x.segs.some((g) => distToSeg(px, py, g) <= 3))).toBe(true);
      expect(arcs.some((a) => Math.hypot(a.x - px, a.y - py) < 0.5 && a.r === 2.5 && a.fill === '#ffffff' && a.stroke === BUS_COLOUR && a.width === 1.5)).toBe(true);
      ({ px, py } = drawAt(bc, 4, s.at));
      expect(strokes.some((x) => x.colour === BUS_COLOUR)).toBe(false);
      expect(arcs.some((a) => a.stroke === BUS_COLOUR)).toBe(false);
    });

    it('a road with several bus routes is drawn once', () => {
      const users = new Map<string, Set<string>>();
      for (const r of buses()) for (let i = 1; i < r.track.length; i++) {
        const k = key(r.track[i - 1], r.track[i]);
        const u = users.get(k); if (u) u.add(r.id); else users.set(k, new Set([r.id]));
      }
      let seg: [{ x: number; y: number }, { x: number; y: number }] | null = null;
      for (const r of buses()) {
        for (let i = 1; i < r.track.length && !seg; i++) {
          const a = r.track[i - 1], b = r.track[i];
          if (users.get(key(a, b))!.size >= 2 && Math.hypot(b.x - a.x, b.y - a.y) > 40) seg = [a, b];
        }
        if (seg) break;
      }
      expect(seg).toBeTruthy();
      const mid = { x: (seg![0].x + seg![1].x) / 2, y: (seg![0].y + seg![1].y) / 2 };
      const { px, py } = drawAt(bc, 6, mid);
      const n = strokes.filter((x) => x.colour === BUS_COLOUR).reduce((m, x) => m + x.segs.filter((g) => distToSeg(px, py, g) <= 1).length, 0);
      expect(n).toBe(1);
    });
  });

  describe('campus', () => {
    it('campus plots are filled in the campus colour', () => {
      expect([...CAMPUS_TYPES].sort()).toEqual(['halls', 'university']);
      for (const [k, v] of Object.entries(COLORS)) if (k !== 'campus') expect(v).not.toBe(COLORS.campus);
      const campus = city.plots.filter((p) => p.campus);
      expect(campus.length).toBeGreaterThan(0);
      for (const p of campus) {
        expect(CAMPUS_TYPES.has(p.type)).toBe(true);
        const z = 6, span = city.size / (1 << z), k = 256 / span;
        const f = p.footprint[0];
        const tx = Math.floor(f.x / span), ty = Math.floor(f.y / span);
        const cache = new TileCache(city);
        cache.get(z, tx, ty);
        fills.length = 0;
        cache.renderPending(1000);
        const px = (f.x - tx * span) * k, py = (f.y - ty * span) * k;
        const at = (m: [number, number]) => Math.abs(m[0] - px) < 1e-6 && Math.abs(m[1] - py) < 1e-6;
        expect(fills.some((x) => x.colour === COLORS.campus && x.moves.some(at)), p.id).toBe(true);
        for (const c of [COLORS.housing, COLORS.business, COLORS.shopping, COLORS.neutral]) expect(fills.some((x) => x.colour === c && x.moves.some(at))).toBe(false);
      }
    });
  });
});
