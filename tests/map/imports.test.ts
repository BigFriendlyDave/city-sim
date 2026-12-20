import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// The page may only reach the register, the transit generator and the home query as types.
describe('src/map imports', () => {
  it('no value import of people/register, gen/transit or homes/query', () => {
    const dir = path.resolve(__dirname, '../../src/map');
    const bad: string[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      const src = readFileSync(path.join(dir, f), 'utf8');
      for (const m of src.matchAll(/^\s*(?:import|export)\s+(type\s+)?[^;]*?from\s+['"]([^'"]+)['"]/gms)) {
        if (!m[1] && /(people\/register|gen\/transit|homes\/query)(\.ts)?$/.test(m[2])) bad.push(`${f}: ${m[2]}`);
      }
      for (const m of src.matchAll(/(?:import\(|require\()\s*['"]([^'"]+)['"]/g)) {
        if (/(people\/register|gen\/transit|homes\/query)/.test(m[1])) bad.push(`${f}: ${m[1]}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
