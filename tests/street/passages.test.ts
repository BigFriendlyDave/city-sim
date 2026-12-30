import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import type { City } from '../../src/model/types';
import { passagesOf } from '../../src/street/passages';
import { buildScene } from '../../src/street/scene';
import { stepsFrom, viewpointAt, viewpointFacing } from '../../src/street/walk';
import type { Viewpoint } from '../../src/street/types';

const cities: City[] = [];
beforeAll(() => { cities.push(generateCity(4, { size: 4000 }), generateCity(7, { size: 5000 }), generateCity(11, { size: 8000 }), generateCity(1211232, { size: 15000 })); }, 300_000);

describe('stations that a footpath runs through', () => {
  it('have a doorway on the outside of a wall wherever the path meets one', () => {
    let through = 0;
    for (const city of cities) for (const [id, doors] of passagesOf(city).doors) {
      const plot = city.plots.find((p) => p.id === id)!, F = plot.footprint;
      expect(plot.type).toBe('station');
      if (doors.length > 1) through++;
      for (const d of doors) {
        const p = F[d.wall], q = F[(d.wall + 1) % 4];
        expect(dist(p, d.at) + dist(d.at, q)).toBeCloseTo(dist(p, q), 6);
        expect(pointInPolygon({ x: d.at.x + d.out.x, y: d.at.y + d.out.y }, F)).toBe(false);
        expect(pointInPolygon({ x: d.at.x - d.out.x, y: d.at.y - d.out.y }, F)).toBe(true);
      }
      const b = buildScene(city, { pos: doors[0].at }, 60).buildings.find((x) => x.plotId === id)!;
      expect(b.passages!.length).toBe(doors.length);
      for (const p of b.passages!) expect(p.z).toBeGreaterThanOrEqual(b.base);
    }
    expect(through).toBeGreaterThan(20);
  }, 60_000);

  it('are never stood in, and are walked through both ways', () => {
    let crossed = 0;
    for (const city of cities) {
      const { inside, doors } = passagesOf(city);
      for (const [id] of doors) {
        const F = city.plots.find((p) => p.id === id)!.footprint, c = { x: (F[0].x + F[2].x) / 2, y: (F[0].y + F[2].y) / 2 };
        const out = (v: Viewpoint, what: string): void => {
          expect(pointInPolygon(v.pos, F), `${city.seed} ${id} ${what}`).toBe(false);
          expect(projectToPolyline([...F, F[0]], v.pos).dist, `${city.seed} ${id} ${what}`).toBeGreaterThan(0.9);
        };
        out(viewpointFacing(city, city.plots.find((p) => p.id === id)!)!, 'facing');
        const start = viewpointAt(city, c)!;
        out(start, 'clicked');
        // everywhere within reach on foot
        const seen = new Set<string>(), todo = [start];
        for (let v = todo.pop(); v; v = todo.pop()) {
          const key = `${v.edgeId}:${Math.round(v.s)}`;
          if (seen.has(key) || dist(v.pos, c) > 60) continue;
          seen.add(key);
          for (const { to } of stepsFrom(city, v)) {
            out(to, 'step');
            if (to.edgeId === v.edgeId && inside.get(v.edgeId)?.some((p) => Math.min(v!.s, to.s) < p.from && Math.max(v!.s, to.s) > p.to)) {
              crossed++;
              expect(stepsFrom(city, to).some((b) => b.to.edgeId === v!.edgeId && (b.to.s - to.s) * (v!.s - to.s) > 0)).toBe(true);
            }
            todo.push(to);
          }
        }
      }
    }
    expect(crossed).toBeGreaterThan(40);
  }, 60_000);
});

describe('a station nobody can get to', () => {
  it('has trains run through it, and the city still opens', () => {
    for (const seed of [23, 47, 129, 142]) {
      const city = generateCity(seed, { size: 2000 }), t = city.transit!;
      const entered = new Set(city.transfers.filter((x) => x.kind === 'station_entrance').map((x) => x.railNode));
      const cut = city.rail.nodes.filter((n) => n.station && !entered.has(n.id));
      expect(cut.length).toBeGreaterThan(0);
      for (const n of cut) expect(t.stops.some((s) => s.id === `r${n.id}`)).toBe(false);
      for (const r of t.routes) expect(r.minutes.length).toBe(r.stopIds.length - (r.loop ? 0 : 1));
    }
  }, 60_000);
});
