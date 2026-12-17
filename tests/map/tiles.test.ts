import { beforeAll, describe, expect, it } from 'vitest';
import { generateCity } from '../../src/gen/city';
import { TileCache } from '../../src/map/tiles';
import { COLORS } from '../../src/map/style';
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
(StubCtx.prototype as any).moveTo = function (x: number, y: number) { calls.push('moveTo'); pts.push([x, y]); cur = [x, y]; };
(StubCtx.prototype as any).lineTo = function (x: number, y: number) { calls.push('lineTo'); pts.push([x, y]); path.push([cur[0], cur[1], x, y]); cur = [x, y]; };
(StubCtx.prototype as any).beginPath = function () { calls.push('beginPath'); path = []; };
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
      const ring = arcs.find((a) => Math.hypot(a.x - px, a.y - py) < 0.5)!;
      expect(ring).toMatchObject({ r: 4, fill: '#ffffff', stroke: route.colour, width: 2 });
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
});
