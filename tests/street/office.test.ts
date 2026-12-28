import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { dist } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { OFFICE_TRADES } from '../../src/gen/businessdata';
import { DISPLAYS } from '../../src/map/displays';
import { disposeObject, sceneToObject } from '../../src/map/street3d';
import { lookOf } from '../../src/street/looks';
import { PUBLIC_TRADES } from '../../src/street/office';
import { buildScene, standOf } from '../../src/street/scene';
import { SHOP_PAINTS } from '../../src/street/shops';
import type { SceneBuilding } from '../../src/street/types';

const city = generateCity(4, { size: 4000 });
const plots = city.plots.filter((p) => p.type === 'office');
const seen: SceneBuilding[] = plots.map((p) => buildScene(city, { pos: { x: (p.footprint[0].x + p.footprint[2].x) / 2, y: (p.footprint[0].y + p.footprint[2].y) / 2 } }, 12).buildings.find((b) => b.plotId === p.id)!);
const light = (c: string): number => { const n = parseInt(c.slice(1), 16); return 0.3 * (n >> 16) + 0.59 * ((n >> 8) & 255) + 0.11 * (n & 255); };

describe('offices', () => {
  it('list every firm inside, under the number and name of the address', () => {
    expect(seen.length).toBeGreaterThan(100);
    let named = 0;
    seen.forEach((b, i) => {
      const o = b.office!, p = plots[i];
      expect(o.firms).toEqual(city.businesses.filter((x) => x.plotId === p.id).map((x) => ({ name: x.name, trade: x.trade })));
      expect(o.label.startsWith(String(p.address.number))).toBe(true);
      if (p.address.name) { named++; expect(o.label.endsWith(p.address.name)).toBe(true); }
      expect(Math.abs(light(o.ink) - light(o.paint))).toBeGreaterThan(120);
    });
    expect(named).toBeGreaterThan(5);
  });

  it('keep the entrance round the door, and the plate and fronts on the wall and clear of one another', () => {
    let fronts = 0, doors = 0;
    seen.forEach((b, i) => {
      const o = b.office!, [p, q] = b.footprint, len = dist(p, q), floor = b.base + b.plinth;
      const door = dist(p, lookOf(city, plots[i])!.doors[0].at);
      expect((o.way.from + o.way.to) / 2).toBeCloseTo(door, 6);
      const all = [o.way, o.plate, ...o.fronts].sort((x, y) => x.from - y.from);
      expect(all[0].from).toBeGreaterThan(0.2);
      expect(all[all.length - 1].to).toBeLessThan(len - 0.2);
      for (let k = 1; k < all.length; k++) expect(all[k].from - all[k - 1].to).toBeGreaterThan(0.3);
      const names = o.fronts.map((f) => f.name);
      expect(new Set(names).size).toBe(names.length);
      for (const f of o.fronts) {
        fronts++;
        if (f.door) doors++;
        expect(PUBLIC_TRADES.has(f.trade)).toBe(true);
        expect(o.firms).toContainEqual({ name: f.name, trade: f.trade });
        expect(f.foot).toBeLessThanOrEqual(f.floor);
        expect(f.floor).toBeLessThanOrEqual(floor + 1e-9);
        expect(f.floor).toBeGreaterThan(floor - 1.21);
      }
      // the first that serves the public has a front unless the ground is against it
      if (!o.fronts.length && b.plinth < 0.2) expect(o.firms.some((f) => PUBLIC_TRADES.has(f.trade))).toBe(false);
    });
    expect(fronts).toBeGreaterThan(20);
    expect(doors).toBeGreaterThan(10);
  });

  it('come in several styles, and leave the building as it was for what is placed round it', () => {
    expect(new Set(seen.map((b) => b.office!.glazing)).size).toBe(3);
    expect(new Set(seen.map((b) => b.surface)).size).toBe(3);
    seen.forEach((b, i) => {
      const look = lookOf(city, plots[i])!, at = standOf(city, plots[i], look);
      expect([b.height, b.storeys, b.windows, b.steps, b.base]).toEqual([look.height, look.storeys, look.windows, at.steps, at.base]);
    });
  });

  it('are the only buildings with such a front, and every trade that has one has its paint and window', () => {
    const type = new Map(city.plots.map((p) => [p.id, p.type]));
    for (const b of buildScene(city, { pos: plots[0].footprint[0] }).buildings) expect(b.office !== null).toBe(type.get(b.plotId) === 'office');
    for (const t of PUBLIC_TRADES) { expect(OFFICE_TRADES).toContain(t); expect(SHOP_PAINTS[t]).toBeDefined(); expect(DISPLAYS[t]).toBeDefined(); }
  });

  it('show their plates only from near by, and have no house door behind the entrance', () => {
    const p = plots[0], at = p.footprint[0], scene = buildScene(city, { pos: at }), b = scene.buildings.find((x) => x.plotId === p.id)!;
    const draw = (centre: { x: number; y: number }): THREE.Mesh[] => { const g = sceneToObject(THREE, { ...scene, centre, buildings: [b], markers: [] }), m = [...g.children] as THREE.Mesh[]; disposeObject(g); return m; };
    const near = draw(at), far = draw({ x: at.x + 200, y: at.y });
    expect(near.filter((m) => m.userData.plate).length).toBe(1);
    expect(near.find((m) => m.userData.plate)!.userData.text).toBe(b.office!.firms.map((f) => f.name).join(', '));
    expect(far.filter((m) => m.userData.plate).length).toBe(0);
    // group 7 is the house doors'
    const mesh = near.find((m) => m.userData.kind === 'building')!;
    expect(mesh.geometry.groups.some((g) => g.materialIndex === 7 && g.count > 0)).toBe(false);
  });
});
