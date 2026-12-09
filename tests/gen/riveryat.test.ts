import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

describe('riverYAt callers', () => {
  it('is used only by centre placement (and its own definition)', () => {
    const dir = join(__dirname, '../../src');
    const hits: string[] = [];
    const walk = (d: string): void => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && /\briverYAt\b/.test(readFileSync(p, 'utf8'))) hits.push(p.slice(dir.length + 1));
      }
    };
    walk(dir);
    expect(hits).toEqual(['gen/centre.ts']);
  });
});
