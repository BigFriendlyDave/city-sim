import { describe, it, expect } from 'vitest';
import { build } from 'esbuild';
import { getQuickJS } from 'quickjs-emscripten';
import { generateCity, hashCity } from '../../src/gen/city';

// The same bundle must give the same city in a different JS engine (QuickJS) as in V8.
describe('cross-engine determinism', () => {
  it('QuickJS and V8 agree on hashCity (seed 5, size 3000)', async () => {
    const out = await build({
      entryPoints: ['src/gen/city.ts'], bundle: true, format: 'iife', globalName: 'gen', write: false, target: 'es2020',
    });
    const code = out.outputFiles[0].text;
    const QuickJS = await getQuickJS();
    const rt = QuickJS.newRuntime();
    rt.setMemoryLimit(3000 * 1024 * 1024);
    rt.setMaxStackSize(0);
    const vm = rt.newContext();
    try {
      vm.unwrapResult(vm.evalCode(code)).dispose();
      const res = vm.unwrapResult(vm.evalCode(
        'JSON.stringify({ h: gen.hashCity(gen.generateCity(5, { size: 3000 })) })',
      ));
      const qh = JSON.parse(vm.dump(res) as string).h as number;
      const city = generateCity(5, { size: 3000 });
      expect(city.plots.length).toBeGreaterThan(1000);
      expect(city.transfers.length).toBeGreaterThan(0);
      expect(qh).toBe(hashCity(city));
    } finally {
      vm.dispose();
      rt.dispose();
    }
  }, 300_000);
});
