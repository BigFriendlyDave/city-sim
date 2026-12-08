import { expect, test } from 'vitest';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

function tsFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? tsFiles(p) : p.endsWith('.ts') ? [p] : [];
  });
}

test('no engine-dependent maths in generation code', () => {
  const bad = /Math\.(random|sin|cos|tan|asin|acos|atan|atan2|exp|log|log2|log10|pow|hypot|cbrt)\b|\bDate\b/;
  const root = resolve(__dirname, '../../src');
  const files = [...tsFiles(join(root, 'core')), ...tsFiles(join(root, 'gen'))]
    .filter((f) => !f.endsWith(join('core', 'dmath.ts')));
  expect(files.length).toBeGreaterThan(0);
  const hits: string[] = [];
  for (const f of files)
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (bad.test(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  expect(hits).toEqual([]);
});
