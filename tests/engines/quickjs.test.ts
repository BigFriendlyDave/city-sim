import { describe, it, expect } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { QuickJSContext } from 'quickjs-emscripten';
import { generateCity, hashCity } from '../../src/gen/city';
import { stage1Hash } from './stage1hash';
import { popAndHomesHash } from './pophash';

const here = dirname(fileURLToPath(import.meta.url));

/** Bundle `entry` as an IIFE exposing its exports on `gen`, evaluate it in a fresh QuickJS context, run `expr`. */
async function runInQuickJS(entry: string, expr: string, deadlineMs: number): Promise<unknown> {
  const out = await build({ entryPoints: [entry], bundle: true, format: 'iife', globalName: 'gen', write: false, target: 'es2020' });
  const code = out.outputFiles[0].text;
  const QuickJS = await getQuickJS();
  const rt = QuickJS.newRuntime();
  rt.setMemoryLimit(3000 * 1024 * 1024);
  // 0 = no stack limit: the default limit overflows while QuickJS parses the large bundle.
  rt.setMaxStackSize(0);
  // Fail instead of hanging if the engine gets stuck.
  rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + deadlineMs));
  const vm: QuickJSContext = rt.newContext();
  try {
    vm.unwrapResult(vm.evalCode(code)).dispose();
    const res = vm.unwrapResult(vm.evalCode(`JSON.stringify(${expr})`));
    const json = vm.dump(res) as string;
    res.dispose();
    return JSON.parse(json);
  } finally {
    vm.dispose();
    rt.dispose();
  }
}

// The same bundle must give the same city in a different JS engine (QuickJS) as in V8.
describe('cross-engine determinism', () => {
  it('QuickJS and V8 agree on hashCity (seed 5, size 3000)', async () => {
    const q = await runInQuickJS(resolve(here, '../../src/gen/city.ts'), '{ h: gen.hashCity(gen.generateCity(5, { size: 3000 })) }', 240_000) as { h: number };
    const city = generateCity(5, { size: 3000 });
    expect(city.plots.length).toBeGreaterThan(1000);
    expect(city.transfers.length).toBeGreaterThan(0);
    expect(city.transit!.routes.some((r) => r.mode === 'underground')).toBe(true);
    expect(city.transit!.routes.some((r) => r.mode === 'tram')).toBe(true);
    expect(city.transit!.routes.some((r) => r.mode === 'bus')).toBe(true);
    expect(q.h).toBe(hashCity(city));
  }, 300_000);

  // Seed 5 at size 3000 misses most stage-1 paths. Seed 8 at size 9000 is Pittsburgh-like (two rivers meeting at
  // the city) with its river entering through the top edge (edge 0), a low-level line and motorway spurs. Water
  // bodies (with levels and upstream names), land regions, water graph, rail and roads up to the rail stage.
  it('QuickJS and V8 agree on stage-1 water, rail and roads (seed 8, size 9000)', async () => {
    const q = await runInQuickJS(resolve(here, 'stage1hash.ts'), 'gen.stage1Hash(8, 9000)', 240_000);
    const v = stage1Hash(8, 9000);
    expect(v.bodies).toBeGreaterThan(0);
    expect(v.pittsburgh).toBe(true);
    expect(v.entryEdge).toBe(0);
    expect(v.lowlevel).toBeGreaterThan(0);
    expect(q).toEqual(v);
  }, 300_000);

  // A Pittsburgh-like city whose canal is not a link (seed 12 at size 6000): the generator must not touch
  // anything QuickJS lacks (it has no console) on that path.
  it('QuickJS and V8 agree on a Pittsburgh-like city without a link canal (seed 12, size 6000)', async () => {
    const q = await runInQuickJS(resolve(here, 'stage1hash.ts'), 'gen.stage1Hash(12, 6000)', 240_000);
    const v = stage1Hash(12, 6000);
    expect(v.pittsburgh).toBe(true);
    expect(q).toEqual(v);
  }, 300_000);

  // The people register (households, family, jobs, schooling) comes out the same in QuickJS, and so do the plans of
  // 20 homes made from it (rooms, doors, furniture and belongings). One run builds both: the register is slow in QuickJS.
  it('QuickJS and V8 agree on the population arrays and 20 home plans (seed 5, size 3000)', async () => {
    const q = await runInQuickJS(resolve(here, 'pophash.ts'), 'gen.popAndHomesHash(5, 3000)', 540_000);
    const v = popAndHomesHash(5, 3000);
    expect(v.pop.count).toBeGreaterThan(10_000);
    expect(v.homes.homes).toBe(20);
    expect(v.homes.rooms).toBeGreaterThan(40);
    expect(v.homes.things).toBeGreaterThan(100);
    expect(q).toEqual(v);
  }, 600_000);
});
