/**
 * Pure retention rule model (docs/design/T-210.md section 4). Rules are data; the retention job
 * (apps/workers) turns age and after rules into batched deletes. The clock is always injected.
 */
export interface Duration {
  amount: number;
  unit: 'hours' | 'days' | 'months' | 'years';
}

export type RetentionRule =
  /** Kept until the account is deleted (crypto-shred and cascade); no scheduled purge. */
  | { kind: 'account_lifetime' }
  /** Delete rows whose `column` is older than `duration`. */
  | { kind: 'age'; column: string; duration: Duration; status?: StatusFilter; objects?: boolean }
  /** Delete rows `duration` after the earliest non-null of `columns` (an end-of-life event). */
  | { kind: 'after'; columns: string[]; duration: Duration; status?: StatusFilter }
  /** Delete rows `duration` after the parent row's `column` (e.g. matches: job closed + 1 year). */
  | { kind: 'after_parent'; parent: string; via: string; column: string; duration: Duration }
  /** Aggregate counts per intent, then delete rows older than `duration`. */
  | { kind: 'aggregate_then_delete'; column: string; duration: Duration }
  /** Removed together with a parent row (job requirements, files, ...). */
  | { kind: 'with_parent'; parent: string }
  /** Removed by the owning feature on an event (disconnect, revoke), documented here. */
  | { kind: 'on_event'; event: string }
  /** Global or legal records kept on purpose. `manual` rows are reviewed by a person. */
  | { kind: 'keep'; reason: string; manual?: boolean }
  /** Consent and deletion proof: moves into deletion_requests at deletion; that table ages out. */
  | { kind: 'deletion_proof' };

export interface StatusFilter {
  column: string;
  in: string[];
}

export interface TableRetention {
  table: string;
  /** The register's retention text, verbatim. A register edit fails the test until this is updated. */
  register: string;
  rule: RetentionRule;
}

/** Subtracts a duration from `now` in UTC. Month and year steps clamp to the end of shorter months. */
export function subtractDuration(now: Date, d: Duration): Date {
  if (d.unit === 'hours') return new Date(now.getTime() - d.amount * 3_600_000);
  if (d.unit === 'days') return new Date(now.getTime() - d.amount * 86_400_000);
  const months = d.unit === 'years' ? d.amount * 12 : d.amount;
  const out = new Date(now.getTime());
  const day = out.getUTCDate();
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() - months);
  const last = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, last));
  return out;
}

/** Rows whose anchor timestamp is strictly before this cutoff are due. */
export function retentionCutoff(
  rule: Extract<RetentionRule, { duration: Duration }>,
  now: Date,
): Date {
  return subtractDuration(now, rule.duration);
}

export function isExpired(anchor: Date, duration: Duration, now: Date): boolean {
  return anchor.getTime() < subtractDuration(now, duration).getTime();
}

/** Rule kinds the retention job executes with a scheduled DELETE. */
export function isScheduledPurge(rule: RetentionRule): boolean {
  return (
    rule.kind === 'age' ||
    rule.kind === 'after' ||
    rule.kind === 'after_parent' ||
    rule.kind === 'aggregate_then_delete'
  );
}
