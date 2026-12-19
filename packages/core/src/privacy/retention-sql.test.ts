import { describe, expect, it } from 'vitest';
import { RETENTION_RULES } from './retention-rules.js';
import { purgePredicate, purgeSpecs, purgeStatement } from './retention-sql.js';

describe('purge predicates (T-210)', () => {
  it('age rules compare the anchor to now() minus the interval', () => {
    expect(
      purgePredicate('undo_log', {
        kind: 'age',
        column: 'created_at',
        duration: { amount: 30, unit: 'days' },
      }),
    ).toBe(`"undo_log"."created_at" < now() - interval '30 days'`);
  });

  it('after rules use the earliest anchor and the status filter', () => {
    const p = purgePredicate('extension_pairings', {
      kind: 'after',
      columns: ['revoked_at', 'expires_at'],
      duration: { amount: 90, unit: 'days' },
    });
    expect(p).toContain(
      'LEAST("extension_pairings"."revoked_at", "extension_pairings"."expires_at")',
    );
    expect(
      purgePredicate('outbox', {
        kind: 'after',
        columns: ['updated_at'],
        duration: { amount: 7, unit: 'days' },
        status: { column: 'status', in: ['delivered'] },
      }),
    ).toBe(
      `"outbox"."updated_at" < now() - interval '7 days' AND "outbox"."status" IN ('delivered')`,
    );
  });

  it('after_parent joins the parent', () => {
    const rule = RETENTION_RULES.find((r) => r.table === 'matches')?.rule;
    expect(rule && purgePredicate('matches', rule)).toContain(
      'FROM "jobs" p WHERE p."id" = "matches"."job_id"',
    );
  });

  it('rejects unsafe identifiers and values', () => {
    expect(() =>
      purgePredicate('t; drop', {
        kind: 'age',
        column: 'c',
        duration: { amount: 1, unit: 'days' },
      }),
    ).toThrow(/unsafe identifier/);
    expect(() =>
      purgePredicate('t', {
        kind: 'after',
        columns: ['c'],
        duration: { amount: 1, unit: 'days' },
        status: { column: 's', in: ["x'"] },
      }),
    ).toThrow(/unsafe status/);
  });

  it('skipped tables are never planned, and every plan is a bounded delete', () => {
    const tables = purgeSpecs(RETENTION_RULES).map((s) => s.table);
    for (const skipped of ['jobs', 'attempt_traces', 'export_jobs', 'question_observations'])
      expect(tables).not.toContain(skipped);
    for (const spec of purgeSpecs(RETENTION_RULES))
      expect(purgeStatement(spec)).toMatch(/LIMIT \$1\)$/);
  });
});
