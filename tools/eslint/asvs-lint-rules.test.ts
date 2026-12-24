/**
 * T-510: evidence for ASVS V1.3.2 and V15.3.5 (T-002 S1, T-003). The repository lint config, as it
 * resolves for shipped code in every app and package, bans dynamic code execution and loose
 * equality or implicit coercion. CI runs it in the `lint` job.
 */
import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const FILES = [
  'apps/api/src/server.ts',
  'apps/workers/src/main.ts',
  'apps/admin/src/server.ts',
  'apps/web/src/lib/session.ts',
  'apps/extension/src/background/tokens.ts',
  'packages/core/src/index.ts',
  'packages/db/src/tx.ts',
  'packages/llm-gateway/src/index.ts',
];
const RULES = [
  'no-eval',
  'no-new-func',
  '@typescript-eslint/no-implied-eval',
  'eqeqeq',
  'no-implicit-coercion',
];

describe('T-510 ASVS lint rules', () => {
  it('T-510: test for ASVS V1.3.2 and V15.3.5 lint bans eval, new Function, implied eval, loose equality and implicit coercion', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    for (const f of FILES) {
      const cfg = (await eslint.calculateConfigForFile(f)) as {
        rules: Record<string, unknown>;
      };
      for (const r of RULES) {
        const v = cfg.rules[r];
        const level = Array.isArray(v) ? (v[0] as unknown) : v;
        expect([2, 'error'], `${f}: ${r}`).toContain(level);
      }
      expect(cfg.rules['eqeqeq'], f).toEqual([2, 'always', { null: 'ignore' }]);
    }
  });
});
