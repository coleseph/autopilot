/**
 * T-728 step 9: checks over every process's captured output once the stack has stopped.
 *
 * - Egress (review condition 2): every process must print the guard's exit line
 *   `[egress-guard] refusals=<n>`, and every count must be 0. A process with no exit line never
 *   loaded the guard, or was killed before it could report, and both fail the check.
 * - S3 in logs (review condition 7, doc 05 section 1): no line may carry an S3 field as a key, or an
 *   SSN- or birth-date-shaped value. The field names are the register's S3 columns plus the identity
 *   terms tools/ci/gen-s3-fields.py adds, so a new S3 column is checked without editing this file.
 *
 * Pure, so the rules are unit-tested; the journey supplies the logs.
 */
import { COLUMNS } from '../../../packages/observability/src/classification.generated.js';

const EXIT_LINE = /^\[egress-guard\] refusals=(\d+)$/;

export interface EgressSummary {
  /** Processes that printed no exit line. */
  readonly missing: readonly string[];
  /** Processes with a non-zero count, summed over their node processes. */
  readonly refused: Readonly<Record<string, number>>;
}

/** Reads the guard's exit lines. A process may print several (pnpm, tsx and the app are each node). */
export function egressSummary(logs: ReadonlyMap<string, readonly string[]>): EgressSummary {
  const missing: string[] = [];
  const refused: Record<string, number> = {};
  for (const [name, lines] of logs) {
    const counts = lines.flatMap((l) => {
      const m = EXIT_LINE.exec(l.trim());
      return m === null ? [] : [Number(m[1])];
    });
    if (counts.length === 0) missing.push(name);
    const total = counts.reduce((a, b) => a + b, 0);
    if (total > 0) refused[name] = total;
  }
  return { missing: missing.sort(), refused };
}

/** The identity terms gen-s3-fields.py adds to the register's S3 columns. */
const IDENTITY_TERMS = [
  'ssn',
  'dob',
  'date_of_birth',
  'race',
  'ethnicity',
  'gender',
  'disability',
  'veteran',
  'criminal',
  'government_id',
  'passport',
];

/**
 * The register's S3 value columns, plus the identity terms. A pointer column (flag `P`, such as
 * `file_id`) holds an id, not the value, so it is left out, as gen-s3-fields.py does.
 */
export function s3FieldNames(): readonly string[] {
  const cols = Object.entries(COLUMNS)
    .filter(([, c]) => c.cls === 'S3' && !c.flags.includes('P'))
    .map(([key]) => key.split('.')[1] ?? '')
    .filter((name) => name !== '');
  return [...new Set([...cols, ...IDENTITY_TERMS])].sort();
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export interface S3Finding {
  readonly process: string;
  readonly kind: 's3-field' | 'ssn' | 'dob';
  /** The field name for `s3-field`; never the matched value. */
  readonly detail: string;
}

/**
 * Finds S3 in logs. A key counts only with a value that is not a redaction marker (`[REDACTED:…]`,
 * `[S1-text]`, `[SCRUBBED:…]`) or null. The finding names the field, never the value, so the
 * report itself cannot leak what it found.
 */
export function s3LogFindings(logs: ReadonlyMap<string, readonly string[]>): S3Finding[] {
  const key = new RegExp(
    `"(${s3FieldNames().map(escape).join('|')})"\\s*:\\s*(?!null\\b|"\\[(?:REDACTED|S1-text|SCRUBBED))`,
    'i',
  );
  const ssn = /\b\d{3}-\d{2}-\d{4}\b/;
  const dob = /\b(?:dob|birth\w*)\W{0,3}(?:19|20)\d\d[-/]\d\d[-/]\d\d\b/i;
  const out: S3Finding[] = [];
  for (const [name, lines] of logs)
    for (const line of lines) {
      const k = key.exec(line);
      if (k !== null) out.push({ process: name, kind: 's3-field', detail: k[1] ?? '' });
      if (ssn.test(line)) out.push({ process: name, kind: 'ssn', detail: '' });
      if (dob.test(line)) out.push({ process: name, kind: 'dob', detail: '' });
    }
  return out;
}
