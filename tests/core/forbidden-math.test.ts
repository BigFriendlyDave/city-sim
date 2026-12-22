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

const BAD = /Math\.(random|sin|cos|tan|asin|acos|atan|atan2|sinh|cosh|tanh|asinh|acosh|atanh|exp|expm1|log|log1p|log2|log10|pow|hypot|cbrt)\b|\bDate\b/;
/** `**` (or `**=`) whose right side is not a plain integer literal. */
const POW = /\*\*=?(?!\s*\d+(?![\d.eE]))/;

/** True if a source line (comments ignored) uses engine-dependent maths. */
function forbidden(line: string): boolean {
  const t = line.trim();
  if (t.startsWith('*') || t.startsWith('/*') || t.startsWith('//')) return false;
  const code = t.replace(/\/\/.*$/, '');
  return BAD.test(code) || POW.test(code);
}

test('the checker flags every engine-dependent form and allows exact ones', () => {
  for (const s of [
    'Math.sin(x)', 'Math.log1p(x)', 'Math.expm1(x)', 'Math.sinh(x)', 'Math.cosh(x)', 'Math.tanh(x)',
    'Math.asinh(x)', 'Math.acosh(x)', 'Math.atanh(x)', 'const r = x ** 0.5;', 'y = a**b', 'z **= 1.5', 'q = 2 ** (1 / 3)', 'new Date()',
  ]) expect(forbidden(s), s).toBe(true);
  for (const s of [
    'Math.sqrt(x)', 'Math.floor(x)', 'const sq = x ** 2;', 'v = a**3 + b ** 10', '/** doc comment */', ' * a ** 0.5 in a comment',
    'x = 1; // y ** 0.5', 'Math.sign(x)',
  ]) expect(forbidden(s), s).toBe(false);
});

test('no engine-dependent maths in generation code', () => {
  const root = resolve(__dirname, '../../src');
  const files = [...tsFiles(join(root, 'core')), ...tsFiles(join(root, 'gen')), ...tsFiles(join(root, 'transit')), ...tsFiles(join(root, 'people')), ...tsFiles(join(root, 'homes')), ...tsFiles(join(root, 'street')), ...tsFiles(join(root, 'game'))]
    .filter((f) => !f.endsWith(join('core', 'dmath.ts')));
  expect(files.length).toBeGreaterThan(0);
  const hits: string[] = [];
  for (const f of files)
    readFileSync(f, 'utf8').split('\n').forEach((line, i) => { if (forbidden(line)) hits.push(`${f}:${i + 1}: ${line.trim()}`); });
  expect(hits).toEqual([]);
});
