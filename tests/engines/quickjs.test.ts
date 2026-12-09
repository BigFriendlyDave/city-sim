import { describe, it, expect } from 'vitest';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { getQuickJS, shouldInterruptAfterDeadline } from 'quickjs-emscripten';
import type { QuickJSContext } from 'quickjs-emscripten';
import { generateCity, hashCity } from '../../src/gen/city';
import { stage1Hash } from './stage1hash';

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
    expect(q.h).toBe(hashCity(city));
  }, 300_000);

  // Seed 5 at size 3000 misses most stage-1 paths; seed 4 at size 9000 has a low-level line, river meanders
  // and several motorway spurs. Water bodies, water graph, rail and roads up to the rail stage (~35 s in QuickJS).
  it('QuickJS and V8 agree on stage-1 water, rail and roads (seed 4, size 9000)', async () => {
    const q = await runInQuickJS(resolve(here, 'stage1hash.ts'), 'gen.stage1Hash(4, 9000)', 240_000);
    const v = stage1Hash(4, 9000);
    expect(v.lowlevel).toBeGreaterThan(0);
    expect(q).toEqual(v);
  }, 300_000);
});
