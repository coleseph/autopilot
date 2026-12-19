/**
 * Prints the T-210 retention policies as SQL from the retention rules (docs/design/T-210.md §4).
 * packages/db/migrations/<n>_t210_retention_purge.sql embeds this output verbatim between its
 * BEGIN/END GENERATED markers; apps/workers/src/retention/migration.test.ts fails on drift.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RETENTION_RULES, purgeSpecs } from '../../packages/core/src/privacy/index.ts';

/** Tables without row level security: the scope policy is not needed (grants alone apply). */
export const NON_RLS = new Set(['job_raw', 'stripe_webhook_events']);

export function generatedPolicies(): string {
  const out: string[] = [];
  for (const spec of purgeSpecs(RETENTION_RULES)) {
    const t = spec.table;
    if (!NON_RLS.has(t)) {
      const using = `app_current_system_scope() = 'retention_purge' AND (${spec.where})`;
      out.push(
        `CREATE POLICY "${t}_retention_select" ON "${t}" FOR SELECT TO autopilot_worker USING (${using});`,
        `CREATE POLICY "${t}_retention_delete" ON "${t}" FOR DELETE TO autopilot_worker USING (${using});`,
      );
    }
  }
  return out.join('\n--> statement-breakpoint\n');
}

const MIGRATIONS = fileURLToPath(new URL('../../packages/db/migrations/', import.meta.url));
/** Found by suffix so a renumbering (two items taking the same number) needs no edit here. */
const MIGRATION = join(
  MIGRATIONS,
  readdirSync(MIGRATIONS).find((f) => f.endsWith('_t210_retention_purge.sql')) ?? 'missing.sql',
);
const BEGIN = '-- BEGIN GENERATED\n';
const END = '\n-- END GENERATED';

/** Rewrites (or with --check, verifies) the generated block inside the migration. */
function main(check: boolean): void {
  const text = readFileSync(MIGRATION, 'utf8');
  const start = text.indexOf(BEGIN) + BEGIN.length;
  const stop = text.indexOf(END);
  const next = text.slice(0, start) + generatedPolicies() + text.slice(stop);
  if (check) {
    if (next !== text) {
      console.error('retention policies in 0010 are stale; run pnpm gen:privacy');
      process.exit(1);
    }
    return;
  }
  writeFileSync(MIGRATION, next);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.includes('--check'));
