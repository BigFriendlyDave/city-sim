import * as THREE from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { dist, pointInPolygon, projectToPolyline } from '../../src/core/geom';
import type { Vec2 } from '../../src/core/geom';
import { generateCity } from '../../src/gen/city';
import { sceneToObject } from '../../src/map/street3d';
import type { City } from '../../src/model/types';
import { PLATFORM } from '../../src/street/platforms';
import { RAIL_TRACK, buildScene } from '../../src/street/scene';
import type { Scene, ScenePlatform } from '../../src/street/types';

let city: City;
beforeAll(() => { city = generateCity(1211232, { size: 15000 }); }, 120_000);
const walls = (p: Vec2, ring: Vec2[]): number => (pointInPolygon(p, ring) ? 0 : projectToPolyline([...ring, ring[0]], p).dist);
/** Points over a platform, from its edge to its back. */
const over = (f: ScenePlatform): Vec2[] => f.pts.flatMap((p, i) => {
  const a = f.pts[Math.max(0, i - 1)], b = f.pts[Math.min(f.pts.length - 1, i + 1)], l = dist(a, b);
  return [PLATFORM.near + 0.1, 5, PLATFORM.far].map((o) => ({ x: p.x - ((b.y - a.y) / l) * o * f.side, y: p.y + ((b.x - a.x) / l) * o * f.side }));
});

describe('station platforms', () => {
  it('stand beside the track at every surface station, clear of buildings, streets, paths, trees and tracks', () => {
    let stations = 0, platforms = 0, both = 0;
    for (const n of city.rail.nodes) {
      if (!n.station || n.station.underground) continue;
      stations++;
      const s = buildScene(city, { pos: { x: n.x, y: n.y } }, 90), mine = s.platforms!.filter((x) => x.name === n.station!.name);
      if (mine.length >= 2) both++;
      for (const f of mine) {
      platforms++;
      expect(dist(f.pts[0], n)).toBeLessThan(f.island ? 52 : 30);
      for (const p of over(f)) {
        for (const b of s.buildings) expect(walls(p, b.footprint), n.station.name).toBeGreaterThan(0.4);
        for (const r of s.roads) expect(projectToPolyline(r.pts, p).dist, n.station.name).toBeGreaterThan(r.width / 2 + r.pavement + 0.3);
        for (const l of s.lines) if (l.kind === 'rail') {
          // an island is between the tracks, which are so much further out there
          const d = projectToPolyline(l.pts, p).dist, near = l.pts.reduce((best, q, i) => (dist(q, p) < dist(l.pts[best], p) ? i : best), 0);
          if (f.island && dist(p, n) > 80) continue; // the line is cut off at the scene's edge
          if (f.island && l.wide?.[near]) expect(RAIL_TRACK + l.wide[near] - d, n.station.name).toBeGreaterThan(1.35);
          else expect(d, n.station.name).toBeGreaterThan(3.3);
        }
        for (const t of [...s.trees, ...s.lamps, ...s.bins, ...s.benches]) expect(dist(t.at, p), n.station.name).toBeGreaterThan(0.5);
        for (const w of s.water) expect(pointInPolygon(p, w.polygon)).toBe(false);
        for (const w of s.fences) expect(projectToPolyline(w.pts, p).dist, n.station.name).toBeGreaterThan(0.2);
        // and of the other platform
        for (const g of mine) if (g !== f && !f.island) expect(projectToPolyline(g.pts, p).dist).toBeGreaterThan(PLATFORM.near - 0.05);
      }
      }
    }
    console.log(`${platforms} platforms at ${stations} stations, ${both} with both`);
    expect(both).toBeGreaterThan(stations * 0.8);
    expect(platforms).toBeGreaterThan(stations * 0.9);
  }, 120_000);

  it('is drawn with its edge, its line and its name facing both ways, and is the same from anywhere', () => {
    const n = city.rail.nodes.find((x) => x.station && !x.station.underground)!, s = buildScene(city, { pos: n }, 120), f = s.platforms!.find((x) => x.name === n.station!.name)!;
    const g = sceneToObject(THREE, { ...s, buildings: [] }), parts = g.children.filter((o) => o.userData.kind === 'platform');
    for (const k of ['top', 'side', 'edge', 'line', 'post']) expect(parts.some((o) => o.userData.part === k), k).toBe(true);
    const names = parts.filter((o) => o.userData.text === n.station!.name);
    expect(names).toHaveLength(2 * s.platforms!.filter((x) => x.name === n.station!.name).length);
    const [a, b] = names.slice(0, 2).map((o) => new THREE.Vector3(0, 0, 1).applyQuaternion(o.quaternion));
    expect(a.dot(b)).toBeCloseTo(-1, 6);
    const track = projectToPolyline(f.pts, { x: names[0].position.x, y: names[0].position.z });
    expect(track.dist).toBeGreaterThan(3.5);
    // the first looks straight across the track
    const u = { x: f.pts[1].x - f.pts[0].x, y: f.pts[1].y - f.pts[0].y };
    expect(Math.abs(a.x * u.x + a.z * u.y) / Math.hypot(u.x, u.y)).toBeLessThan(0.1);
    const again = buildScene(city, { pos: { x: n.x + 60, y: n.y + 30 } }, 120).platforms!.find((x) => x.name === f.name);
    expect(again).toEqual(f);
  });
});

describe('tram poles, wires and stops', () => {
  const scenes: Scene[] = [];
  beforeAll(() => {
    const seen = new Set<string>();
    for (const st of city.transit!.stops) {
      const tram = st.routeIds.some((id) => city.transit!.routes.find((r) => r.id === id)!.mode === 'tram'), key = `${tram}|${Math.floor(st.at.x / 2500)}|${Math.floor(st.at.y / 2500)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      scenes.push(buildScene(city, { pos: st.at }, 100));
    }
  }, 120_000);
  const onCarriageway = (s: Scene, p: Vec2): boolean => s.roads.some((r) => r.cls !== 'footpath' && !r.bridge && projectToPolyline(r.pts, p).dist < r.width / 2);

  it('has poles on the pavement along tram streets, clear of the road, buildings and lamps', () => {
    let poles = 0, spans = 0, pairs = 0;
    for (const s of scenes) for (const x of s.spans!) {
      spans++;
      if (x.poles.length === 2) pairs++;
      expect(s.lines.some((l) => l.kind === 'tram' && projectToPolyline(l.pts, x.mid).dist < 0.5)).toBe(true);
      for (const p of x.poles) {
        poles++;
        expect(Math.abs(p.z - x.z)).toBeLessThan(1.5);
        if (dist(p.at, s.centre) > 90) continue;
        expect(onCarriageway(s, p.at)).toBe(false);
        for (const b of s.buildings) expect(walls(p.at, b.footprint)).toBeGreaterThan(0.2);
        for (const t of [...s.lamps, ...s.bins]) expect(dist(t.at, p.at)).toBeGreaterThan(1.1);
      }
    }
    console.log(`${spans} spans, ${pairs} with a pole on both sides`);
    expect(poles).toBeGreaterThan(100);
    expect(pairs / spans).toBeGreaterThan(0.7);
  });

  it('hangs a wire over each track, high above the road, where trams run', () => {
    const s = scenes.find((x) => x.spans!.length > 3)!, g = sceneToObject(THREE, { ...s, buildings: [] });
    const w = g.children.find((o) => o.userData.kind === 'wire') as THREE.LineSegments, p = w.geometry.getAttribute('position');
    const low = Math.min(...s.lines.flatMap((l) => l.z));
    for (let i = 0; i < p.count; i++) expect(p.getY(i)).toBeGreaterThan(low + 5);
    expect(g.children.some((o) => o.userData.kind === 'tram_pole')).toBe(true);
    const none = scenes.find((x) => !x.lines.length)!;
    expect(sceneToObject(THREE, { ...none, buildings: [] }).children.some((o) => ['wire', 'tram_pole', 'rail_mast'].includes(o.userData.kind as string))).toBe(false);
  });

  it('stands stops and street names on the pavement, not in the road', () => {
    const count: Record<string, [number, number]> = {};
    for (const s of scenes) for (const m of s.markers) {
      if (m.kind === 'station' || dist(m.at, s.centre) > 60) continue;
      const c = (count[m.kind === 'street_sign' ? 'sign' : 'stop'] ??= [0, 0]);
      c[1]++;
      if (!m.post) continue;
      c[0]++;
      expect(onCarriageway(s, m.post.at)).toBe(false);
      expect(dist(m.post.at, m.at)).toBeLessThan(30);
      for (const b of s.buildings) expect(walls(m.post.at, b.footprint)).toBeGreaterThan(0.2);
      for (const x of s.spans!) for (const p of x.poles) expect(dist(p.at, m.post.at)).toBeGreaterThan(1.1);
    }
    console.log('on the pavement', JSON.stringify(count));
    for (const [on, all] of Object.values(count)) expect(on / all).toBeGreaterThan(0.95);
  });
});
