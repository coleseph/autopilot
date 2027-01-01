import { describe, expect, it } from 'vitest';
import { REGISTER } from './register.generated.js';
import { RETENTION_RULES } from './retention-rules.js';
import { isExpired, isScheduledPurge, subtractDuration } from './retention.js';

describe('retention rules (S2)', () => {
  it('has exactly one rule per register table', () => {
    expect(RETENTION_RULES.map((r) => r.table).sort()).toEqual(REGISTER.map((t) => t.name).sort());
    expect(new Set(RETENTION_RULES.map((r) => r.table)).size).toBe(RETENTION_RULES.length);
  });

  it("each rule's text equals the register's retention text (T-827 AC 4)", () => {
    const text = new Map(REGISTER.map((t) => [t.name, t.retention]));
    for (const r of RETENTION_RULES) expect(r.register, r.table).toBe(text.get(r.table));
  });

  it('every age/after rule names columns that exist in the register', () => {
    const cols = new Map(REGISTER.map((t) => [t.name, new Set(t.columns.map((c) => c.name))]));
    for (const r of RETENTION_RULES) {
      const have = cols.get(r.table) ?? new Set<string>();
      const rule = r.rule;
      if (rule.kind === 'age' || rule.kind === 'aggregate_then_delete')
        expect(have.has(rule.column), r.table).toBe(true);
      if (rule.kind === 'after')
        for (const c of rule.columns) expect(have.has(c), `${r.table}.${c}`).toBe(true);
      if (rule.kind === 'after' && rule.status)
        expect(have.has(rule.status.column), r.table).toBe(true);
      if (rule.kind === 'after_parent') {
        expect(have.has(rule.via), r.table).toBe(true);
        expect(cols.get(rule.parent)?.has(rule.column), `${rule.parent}.${rule.column}`).toBe(true);
      }
    }
  });

  it('account-lifetime tables are exactly the register tables kept until account deletion', () => {
    const keep = 'until the user deletes it or the account (crypto-shred, D-16)';
    const expected = REGISTER.filter((t) => t.retention === keep)
      .map((t) => t.name)
      .sort();
    const actual = RETENTION_RULES.filter((r) => r.rule.kind === 'account_lifetime')
      .map((r) => r.table)
      .sort();
    expect(actual).toEqual(expected);
  });

  it('scheduled purges exist for every time-limited rule in the design table', () => {
    const purged = new Set(
      RETENTION_RULES.filter((r) => isScheduledPurge(r.rule)).map((r) => r.table),
    );
    for (const t of [
      'job_raw',
      'stripe_webhook_events',
      'notifications',
      'undo_log',
      'email_events',
      'llm_calls',
      'recommendations',
      'agent_runs',
      'agent_actions',
      'outbound_drafts',
      'support_access_grants',
      'audit_events',
      'outbox',
      'dbos_workflow_state',
      'extension_pairings',
      'matches',
      'needs_you_items',
      'contacts',
      'export_jobs',
      'question_observations',
      'deletion_requests',
      'attempt_traces',
    ])
      expect(purged.has(t), t).toBe(true);
  });
});

describe('retention clock', () => {
  const now = new Date('2026-12-19T12:00:00Z');
  it('subtracts days, months and years in UTC, clamping short months', () => {
    expect(subtractDuration(now, { amount: 30, unit: 'days' }).toISOString()).toBe(
      '2026-11-19T12:00:00.000Z',
    );
    expect(subtractDuration(now, { amount: 18, unit: 'months' }).toISOString()).toBe(
      '2025-06-19T12:00:00.000Z',
    );
    expect(subtractDuration(now, { amount: 3, unit: 'years' }).toISOString()).toBe(
      '2023-12-19T12:00:00.000Z',
    );
    expect(
      subtractDuration(new Date('2026-03-31T00:00:00Z'), {
        amount: 1,
        unit: 'months',
      }).toISOString(),
    ).toBe('2026-02-28T00:00:00.000Z');
    expect(subtractDuration(now, { amount: 24, unit: 'hours' }).toISOString()).toBe(
      '2026-12-18T12:00:00.000Z',
    );
  });
  it('a row exactly at the cutoff is kept; one millisecond older is due', () => {
    const d = { amount: 90, unit: 'days' } as const;
    const cutoff = subtractDuration(now, d);
    expect(isExpired(cutoff, d, now)).toBe(false);
    expect(isExpired(new Date(cutoff.getTime() - 1), d, now)).toBe(true);
  });
});
