import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The page may only reach the register (directly or through people/query, homes/query, homes/plan) and the transit
// generator as types.
const BANNED = /(people\/register|people\/query|gen\/transit|homes\/query|homes\/plan)(\.ts)?$/;
describe('src/map imports', () => {
  it('no value import of the register, people/query, gen/transit, homes/query or homes/plan', () => {
    const dir = path.resolve(__dirname, '../../src/map');
    const bad: string[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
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
