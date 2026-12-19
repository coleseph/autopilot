import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { RuleTester } from 'eslint';
import { afterAll, describe, it } from 'vitest';
// @ts-expect-error -- plain ESM rule module without type declarations
import rule from './no-void-promise.mjs';

RuleTester.afterAll = afterAll;
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: {
      projectService: { allowDefaultProject: ['*.ts'] },
      tsconfigRootDir: fileURLToPath(new URL('.', import.meta.url)),
    },
  },
});

const prelude = `
declare function save(): Promise<void>;
declare const reply: PromiseLike<number> & { header(): unknown };
declare const log: (e: unknown) => void;
`;

tester.run('no-void-promise', rule as never, {
  valid: [
    { filename: 'a.ts', code: `${prelude} void save().catch((e) => log(e));` },
    { filename: 'a.ts', code: `${prelude} await save();` },
    { filename: 'a.ts', code: `${prelude} void reply.header();` },
    { filename: 'a.ts', code: `${prelude} const n = [1]; void n.push(2);` },
  ],
  invalid: [
    { filename: 'a.ts', code: `${prelude} void save();`, errors: [{ messageId: 'uncaught' }] },
    {
      filename: 'a.ts',
      code: `${prelude} void save().then(() => log(1));`,
      errors: [{ messageId: 'uncaught' }],
    },
    {
      filename: 'a.ts',
      code: `${prelude} void (async () => { await save(); })();`,
      errors: [{ messageId: 'uncaught' }],
    },
  ],
});
