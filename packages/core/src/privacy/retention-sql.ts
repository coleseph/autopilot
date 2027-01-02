import type { Duration, RetentionRule, TableRetention } from './retention.js';

/**
 * Pure SQL predicate builder for the scheduled purge rules (docs/design/T-210.md section 4). The
 * retention migration's policies and the retention job's batched DELETEs are both generated from
 * this one function, so a policy can never allow more than the job deletes. Identifiers are
 * validated; nothing here interpolates user input.
 */
export interface PurgeSpec {
  table: string;
  /** Row filter in terms of the table's own columns; true means the row is due. */
  where: string;
}

/** Tables with a scheduled rule that this job deliberately leaves alone, with the reason. */
export const PURGE_SKIPPED: Readonly<Record<string, string>> = {
  question_observations: 'aggregation target not built yet (T-205 follow-up); rows kept until then',
  attempt_traces: 'S3 lifecycle rule deletes the objects and rows (T-401)',
  export_jobs: 'deleted with its archive object by the export workflow (T-210 part 3)',
  dbos_workflow_state: 'owned and pruned by DBOS, outside our migrations',
  crawl_latency_hourly: 'no id column; the crawl.measures pass purges it (T-828)',
  crawl_measures: 'no id column; the crawl.measures pass purges it (T-828)',
  jobs: 'referenced by foreign keys; needs a FK-aware sweep (follow-up)',
};

const IDENT = /^[a-z][a-z0-9_]*$/;
const VALUE = /^[A-Za-z0-9_]+$/;

function ident(name: string): string {
  if (!IDENT.test(name)) throw new Error(`unsafe identifier ${JSON.stringify(name)}`);
  return `"${name}"`;
}

export function intervalSql(d: Duration): string {
  if (!Number.isInteger(d.amount) || d.amount <= 0) throw new Error('duration must be positive');
  return `interval '${d.amount} ${d.unit}'`;
}

function statusSql(table: string, f: { column: string; in: string[] }): string {
  const values = f.in.map((v) => {
    if (!VALUE.test(v)) throw new Error(`unsafe status value ${JSON.stringify(v)}`);
    return `'${v}'`;
  });
  return `${ident(table)}.${ident(f.column)} IN (${values.join(', ')})`;
}

/** The predicate for one scheduled rule, or null when the rule is not a scheduled purge. */
export function purgePredicate(table: string, rule: RetentionRule): string | null {
  const t = ident(table);
  switch (rule.kind) {
    case 'age':
      return withStatus(`${t}.${ident(rule.column)} < now() - ${intervalSql(rule.duration)}`, [
        rule.status && statusSql(table, rule.status),
      ]);
    case 'after': {
      // The earliest end-of-life event wins; LEAST ignores nulls, so an unset anchor never matches.
      const cols = rule.columns.map((c) => `${t}.${ident(c)}`);
      const anchor = cols.length === 1 ? cols.join('') : `LEAST(${cols.join(', ')})`;
      return withStatus(`${anchor} < now() - ${intervalSql(rule.duration)}`, [
        rule.status && statusSql(table, rule.status),
      ]);
    }
    case 'after_parent':
      return (
        `EXISTS (SELECT 1 FROM ${ident(rule.parent)} p WHERE p."id" = ${t}.${ident(rule.via)}` +
        ` AND p.${ident(rule.column)} < now() - ${intervalSql(rule.duration)})`
      );
    default:
      return null;
  }
}

function withStatus(base: string, extra: Array<string | undefined>): string {
  return [base, ...extra.filter((e): e is string => Boolean(e))].join(' AND ');
}

/** Every table the retention job purges, in register order. */
export function purgeSpecs(rules: readonly TableRetention[]): PurgeSpec[] {
  const out: PurgeSpec[] = [];
  for (const r of rules) {
    if (Object.hasOwn(PURGE_SKIPPED, r.table)) continue;
    const where = purgePredicate(r.table, r.rule);
    if (where !== null) out.push({ table: r.table, where });
  }
  return out;
}

/** The batched statement the job runs; `$1` is the batch size. Rows leave oldest-id first. */
export function purgeStatement(spec: PurgeSpec): string {
  const t = ident(spec.table);
  return `DELETE FROM ${t} WHERE "id" IN (SELECT ${t}."id" FROM ${t} WHERE ${spec.where} LIMIT $1)`;
}
