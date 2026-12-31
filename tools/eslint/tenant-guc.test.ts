/**
 * T-965 (review of #741): the employer settings `app.employer_user_id` and `app.employer_org_id`
 * are ordinary custom settings, so RLS by organisation is only as strong as the rule that nothing
 * but withEmployerTx (packages/db/src/tx.ts) sets them. This plants code that sets them, and the
 * candidate ones, in shipped files of every app and package, and expects the repository lint config
 * to refuse each one.
 */
import { ESLint, Linter } from 'eslint';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SHIPPED = [
  'apps/api/src/server.ts',
  'apps/workers/src/main.ts',
  'apps/admin/src/server.ts',
  'apps/web/src/lib/session.ts',
  'packages/db/src/applications.ts',
  'packages/app-client/src/index.ts',
  'packages/core/src/index.ts',
];
// The planted lines are the input under test, so this file itself must not lint them.
/* eslint-disable no-restricted-syntax */
const PLANTED = [
  "await tx.execute(sql`SELECT set_config('app.employer_org_id', ${org}, true)`);",
  'await client.query("SELECT set_config(\'app.employer_user_id\', $1, true)", [id]);',
  "await client.query('SET LOCAL app.employer_org_id = ' + org);",
  'await client.query("SELECT set_config(\'app.user_id\', $1, true)", [id]);',
  "await tx.execute(sql`SET app.system_scope = 'outbox_drain'`);",
  "await tx.execute(sql`SELECT set_config('app.guest_id', ${id}, true)`);",
];
/* eslint-enable no-restricted-syntax */

async function restrictedSyntaxFor(file: string): Promise<Linter.RuleEntry> {
  const eslint = new ESLint({ cwd: ROOT });
  const cfg = (await eslint.calculateConfigForFile(file)) as {
    rules: Record<string, Linter.RuleEntry>;
  };
  const rule = cfg.rules['no-restricted-syntax'];
  if (rule === undefined) throw new Error(`${file}: no-restricted-syntax is not configured`);
  return rule;
}

function lint(code: string, rule: Linter.RuleEntry): string[] {
  const linter = new Linter();
  return linter
    .verify(
      `export async function planted(tx: any, client: any, sql: any, org: string, id: string) {\n${code}\n}`,
      [
        {
          files: ['**/*.ts'],
          languageOptions: { parser: tseslint.parser },
          rules: { 'no-restricted-syntax': rule },
        },
      ],
      'planted.ts',
    )
    .map((m) => m.message);
}

describe('T-965 tenant settings lint', () => {
  it.each(SHIPPED)(
    'T-965 AC 3: %s refuses code that sets a tenant or employer setting',
    async (file) => {
      const rule = await restrictedSyntaxFor(file);
      for (const code of PLANTED) {
        const messages = lint(code, rule);
        expect(messages, `${file}: ${code}`).toHaveLength(1);
        expect(messages[0]).toMatch(/set only by withUserTx\/withSystemTx\/withEmployerTx/);
      }
    },
  );

  it('T-965 AC 3: ordinary code still passes, and only tx.ts and db tests are exempt', async () => {
    const rule = await restrictedSyntaxFor('apps/api/src/server.ts');
    expect(lint("await client.query('SELECT 1');", rule)).toEqual([]);
    const tx = (await new ESLint({ cwd: ROOT }).calculateConfigForFile(
      'packages/db/src/tx.ts',
    )) as { rules: Record<string, unknown> };
    expect((tx.rules['no-restricted-syntax'] as unknown[])[0]).toBe(0);
  });
});
