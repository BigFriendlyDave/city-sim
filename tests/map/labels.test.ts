import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../../src/gen/terrain';
import { generateWater } from '../../src/gen/water';
import { nameRivers } from '../../src/gen/names';
import { Camera } from '../../src/map/camera';
import { placeWaterLabels, Placed, RIVER_MIN_Z, TRIBUTARY_MIN_Z } from '../../src/map/labels';

/** About 6.5 px per character of the 13 px italic water font. */
const measure = (t: string): number => t.length * 6.5;

describe('water labels at whole-city zoom', () => {
  for (const size of [15000, 4000]) {
    it(`seed 1 size ${size}: both tributaries are named and the main river at least twice`, () => {
      const water = generateWater(1, generateTerrain(1, size)).bodies;
      nameRivers(1, water);
      const cam = new Camera(size);
      cam.resize(1280, 800);
      cam.fit();
      const z = cam.zoomLevel();
      expect(z).toBeGreaterThanOrEqual(Math.max(RIVER_MIN_Z, TRIBUTARY_MIN_Z));
      const labels = placeWaterLabels(water, cam, z, measure, new Placed());
      const count = (id: string): number => labels.filter((l) => l.name === water.find((b) => b.id === id)!.name).length;
      const river = water.find((b) => b.kind === 'river')!;
      console.log(`size ${size} z ${z}: ${labels.map((l) => l.name).join(', ')}`);
      expect(count(river.id)).toBeGreaterThanOrEqual(2);
      expect(count('tributary-nw')).toBeGreaterThanOrEqual(1);
      expect(count('tributary-s')).toBeGreaterThanOrEqual(1);
      // no two placed labels overlap, all on screen
      for (let i = 0; i < labels.length; i++) {
        const a = labels[i].box;
        expect(a.x0 >= 0 && a.y0 >= 0 && a.x1 <= cam.w && a.y1 <= cam.h).toBe(true);
        for (let j = i + 1; j < labels.length; j++) {
          const b = labels[j].box;
          expect(a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0).toBe(false);
        }
      }
    }, 30000);
  }
});
