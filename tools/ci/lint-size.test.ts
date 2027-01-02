/** T-887: the size rules of the lint budget, counted without type information for the merge train. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COUNTED, sizeLinter } from './lint-size.ts';
import { BUDGET_FILE, countWarnings, parseBudget } from './lint.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const statements = (n: number): string => 'f();\n'.repeat(n);

describe('the size rules', { timeout: 60_000 }, () => {
  const count = async (filePath: string, text: string) =>
    countWarnings(await sizeLinter(root).lintText(text, { filePath }));

  it('follow the limits and the exceptions of the repository, and say nothing else', async () => {
    const long = `const f = (): unknown => eval('1');\n${statements(400)}`;
    expect(await count('packages/db/src/made-up.ts', long)).toEqual({ 'max-lines': 1 });
    expect(await count('packages/db/src/made-up.ts', statements(400))).toEqual({});
    // Blank lines and comments do not count.
    expect(await count('packages/db/src/made-up.ts', `${statements(400)}\n// x\n`)).toEqual({});
    const fn = `function g(): void {\n${statements(61)}}\n`;
    expect(await count('packages/db/src/made-up.ts', fn)).toEqual({ 'max-lines-per-function': 1 });
    expect(await count('packages/db/src/made-up.test.ts', fn)).toEqual({});
    const branches = `const h = (a: number): number => ${'a > 1 ? 1 : '.repeat(10)}0;\n`;
    expect(await count('packages/core/src/made-up.ts', branches)).toEqual({ complexity: 1 });
  });

  it('are all the rules that the budget counts', () => {
    const { warnings } = parseBudget(readFileSync(`${root}${BUDGET_FILE}`, 'utf8'));
    expect(Object.keys(warnings).filter((r) => r !== '(none)')).toEqual(COUNTED);
  });
});
