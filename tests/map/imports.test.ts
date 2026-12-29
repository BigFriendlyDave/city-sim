import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The page may only reach the register (directly or through people/query, homes/query, homes/plan) and the transit
// generator as types.
const BANNED = /(people\/register|people\/query|gen\/transit|homes\/query|homes\/plan)(\.ts)?$/;
describe('src/map and src/street imports', () => {
  it('no value import of the register, people/query, gen/transit, homes/query or homes/plan', () => {
    const bad: string[] = [];
    for (const [dir, f] of ['map', 'street'].flatMap((d) => {
      const p = path.resolve(__dirname, '../../src', d);
      return existsSync(p) ? readdirSync(p).filter((n) => n.endsWith('.ts')).map((n) => [p, n] as const) : [];
    })) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      for (const m of src.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+['"]([^'"]+)['"]/gms)) {
        if (!m[1] && BANNED.test(m[2])) bad.push(`${f}: ${m[2]}`);
      }
      for (const m of src.matchAll(/(?:import\(|require\()\s*['"]([^'"]+)['"]/g)) {
        if (BANNED.test(m[1])) bad.push(`${f}: ${m[1]}`);
      }
      for (const m of src.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) {
        if (BANNED.test(m[1])) bad.push(`${f}: ${m[1]} (side effect)`);
      }
    }
    expect(bad).toEqual([]);
  });
});

// The ring stays in the worker: the page's code may name the case's modules and the register only as types.
const HIDDEN = /^(game\/(ring|evidence|routine|play|heat|react|cars|traffic|works)|people\/(register|query)|homes\/.*)$/;
describe('the page cannot reach a case', () => {
  const src = path.resolve(__dirname, '../../src');
  const under = (d: string): string[] => (existsSync(path.join(src, d)) ? readdirSync(path.join(src, d)).filter((n) => n.endsWith('.ts')).map((n) => `${d}/${n}`) : []);
  it('no value import of the ring, evidence, routines, heat, reactions, register, people/query or homes in src/map, main.ts or game/state.ts', () => {
    const files = [...under('map'), 'main.ts', 'game/state.ts'];
    expect(files).toContain('game/state.ts');
    const bad: string[] = [];
    for (const f of files) {
      const text = readFileSync(path.join(src, f), 'utf8');
      const specs = [
        ...[...text.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+['"]([^'"]+)['"]/gms)].filter((m) => !m[1]).map((m) => m[2]),
        ...[...text.matchAll(/(?:import\(|require\()\s*['"]([^'"]+)['"]/g)].map((m) => m[1]),
        ...[...text.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]),
      ];
      // resolved against the file, so that './ring' from game/ is caught too
      for (const spec of specs) {
        const target = path.posix.join(path.posix.dirname(f), spec).replace(/\.ts$/, '');
        if (spec.startsWith('.') && HIDDEN.test(target)) bad.push(`${f}: ${spec}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
