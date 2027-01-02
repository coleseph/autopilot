/**
 * Prints the T-210 retention policies as SQL from the retention rules (docs/design/T-210.md §4).
 * packages/db/migrations/<n>_t210_retention_purge.sql embeds the policies of the tables it was
 * merged with verbatim between its BEGIN/END GENERATED markers; `--check` fails on drift.
 * A table that gains a purge rule later gets its two policies in its own new migration, because a
 * merged migration is never edited (drizzle would not run it again). `--check` fails until every
 * such policy appears verbatim in a later migration, and the write mode prints the missing ones.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RETENTION_RULES,
  purgeSpecs,
  type PurgeSpec,
} from '../../packages/core/src/privacy/index.ts';

/** Tables without row level security: the scope policy is not needed (grants alone apply). */
export const NON_RLS = new Set([
  'job_raw',
  'stripe_webhook_events',
  'crawl_board_events',
  'crawl_board_runs',
  'source_finder_runs',
  'crawl_latency_hourly',
  'crawl_measures',
]);

function policiesFor(spec: PurgeSpec): string[] {
  const t = spec.table;
  const using = `app_current_system_scope() = 'retention_purge' AND (${spec.where})`;
  return [
    `CREATE POLICY "${t}_retention_select" ON "${t}" FOR SELECT TO autopilot_worker USING (${using});`,
    `CREATE POLICY "${t}_retention_delete" ON "${t}" FOR DELETE TO autopilot_worker USING (${using});`,
  ];
}

function rlsSpecs(): PurgeSpec[] {
  return purgeSpecs(RETENTION_RULES).filter((s) => !NON_RLS.has(s.table));
}

/** The generated block for `tables` (every purged RLS table when omitted), in rule order. */
export function generatedPolicies(tables?: ReadonlySet<string>): string {
  return rlsSpecs()
    .filter((s) => tables === undefined || tables.has(s.table))
    .flatMap(policiesFor)
    .join('\n--> statement-breakpoint\n');
}

const MIGRATIONS = fileURLToPath(new URL('../../packages/db/migrations/', import.meta.url));
/** Found by suffix so a renumbering (two items taking the same number) needs no edit here. */
const MIGRATION_NAME =
  readdirSync(MIGRATIONS).find((f) => f.endsWith('_t210_retention_purge.sql')) ?? 'missing.sql';
const MIGRATION = join(MIGRATIONS, MIGRATION_NAME);
const BEGIN = '-- BEGIN GENERATED\n';
const END = '\n-- END GENERATED';

/** Tables whose policies the T-210 migration's generated block already holds. */
export function blockTables(block: string): Set<string> {
  return new Set(
    [...block.matchAll(/CREATE POLICY "([a-z0-9_]+)_retention_select"/g)].map((m) => m[1] ?? ''),
  );
}

/** Whitespace-insensitive, so a statement a later migration wraps over several lines still matches. */
export function holdsStatement(migrations: string, statement: string): boolean {
  const squash = (t: string): string =>
    t.replace(/\s+/g, ' ').replace(/\( /g, '(').replace(/ \)/g, ')');
  return squash(migrations).includes(squash(statement));
}

/** Policy statements of tables added after the T-210 migration that no later migration holds. */
function missingLater(inBlock: ReadonlySet<string>): string[] {
  const later = readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql') && f !== MIGRATION_NAME)
    .map((f) => readFileSync(join(MIGRATIONS, f), 'utf8'))
    .join('\n');
  return rlsSpecs()
    .filter((s) => !inBlock.has(s.table))
    .flatMap(policiesFor)
    .filter((p) => !holdsStatement(later, p));
}

/** Rewrites (or with --check, verifies) the generated block, and checks later tables' policies. */
function main(check: boolean): void {
  const text = readFileSync(MIGRATION, 'utf8');
  const start = text.indexOf(BEGIN) + BEGIN.length;
  const stop = text.indexOf(END);
  const tables = blockTables(text.slice(start, stop));
  const next = text.slice(0, start) + generatedPolicies(tables) + text.slice(stop);
  const missing = missingLater(tables);
  if (missing.length > 0) {
    console.error(
      'retention policies missing from every migration; add them to the new migration:\n' +
        missing.join('--> statement-breakpoint\n'),
    );
    process.exit(1);
  }
  if (check) {
    if (next !== text) {
      console.error('retention policies are stale; run pnpm gen:privacy');
      process.exit(1);
    }
    return;
  }
  writeFileSync(MIGRATION, next);
}

if (import.meta.url === `file://${process.argv[1]}`) main(process.argv.includes('--check'));
