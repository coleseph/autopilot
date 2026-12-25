/**
 * T-908: the web-stub import ban for apps/mobile/src must not drop the base chokepoints. Flat
 * config replaces `no-restricted-imports` for the files a later block matches, so each block has
 * to restate the patterns. This resolves the real config for a mobile file and checks that a model
 * SDK, an app import, a raw db import and a web stub are all still refused.
 */
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

interface Pattern {
  readonly group: readonly string[];
}

async function patternGroups(file: string): Promise<string[]> {
  const config = (await new ESLint().calculateConfigForFile(file)) as {
    rules?: Record<string, unknown>;
  };
  const rule = config.rules?.['no-restricted-imports'] as [unknown, { patterns?: Pattern[] }];
  return (rule[1].patterns ?? []).flatMap((p) => [...p.group]);
}

describe('apps/mobile/src import bans (T-908)', () => {
  it('keeps the model SDK, apps and raw db bans and adds the web-stub ban', async () => {
    const groups = await patternGroups('apps/mobile/src/app/index.tsx');
    expect(groups.some((g) => /openai|anthropic/.test(g))).toBe(true);
    expect(groups).toContain('**/apps/*');
    expect(groups.some((g) => /drizzle|packages\/db|pg/.test(g))).toBe(true);
    expect(groups).toContain('**/web-stubs/**');
  });

  it('refuses a model SDK import in a mobile file (planted)', async () => {
    const results = await new ESLint({ cwd: process.cwd() }).lintText(
      "import Anthropic from '@anthropic-ai/sdk';\nexport default Anthropic;\n",
      { filePath: 'apps/mobile/src/app/index.tsx' },
    );
    const ids = results.flatMap((r) => r.messages.map((m) => m.ruleId));
    expect(ids).toContain('no-restricted-imports');
  }, 60_000);

  it('refuses a web stub imported by path (planted)', async () => {
    const results = await new ESLint({ cwd: process.cwd() }).lintText(
      "import x from './web-stubs/secure-store.web';\nexport default x;\n",
      { filePath: 'apps/mobile/src/app/index.tsx' },
    );
    expect(results.flatMap((r) => r.messages.map((m) => m.ruleId))).toContain(
      'no-restricted-imports',
    );
  }, 60_000);
});
