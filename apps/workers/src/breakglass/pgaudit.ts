/**
 * Parses pgaudit session-log lines as RDS exports them to CloudWatch Logs (T-512 part 2c-2c). A line is
 * `<prefix>LOG:  AUDIT: SESSION,<stmt>,<substmt>,<CLASS>,<COMMAND>,<object type>,<object name>,<statement>,<parameter>`
 * with the statement CSV-quoted. The prefix is RDS's `log_line_prefix`, `%t:%r:%u@%d:[%p]:`, which names
 * the database user; lines of other users are dropped by the caller. Anything that does not parse is
 * counted by the caller, never silently skipped.
 */
export interface AuditStatement {
  /** The database user from the log prefix, when present. */
  readonly dbUser: string | null;
  readonly klass: string;
  readonly command: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly statement: string;
}

const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/giu;

/** Splits one CSV record (RFC 4180 quoting) into fields. Returns null on an unterminated quote. */
export function splitCsv(text: string): string[] | null {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charAt(i);
    if (quoted) {
      if (c === '"' && text.charAt(i + 1) === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (quoted) return null;
  out.push(cur);
  return out;
}

export function parseAuditLine(line: string): AuditStatement | null {
  const at = line.indexOf('AUDIT: ');
  if (at < 0) return null;
  const fields = splitCsv(line.slice(at + 'AUDIT: '.length).trimEnd());
  if (fields === null || fields.length < 8 || fields[0] !== 'SESSION') return null;
  const [, , , klass, command, objectType, objectName, statement] = fields;
  const user = /:([A-Za-z0-9_]+)@[A-Za-z0-9_-]*:\[\d+\]:/u.exec(line.slice(0, at))?.[1] ?? null;
  return {
    dbUser: user,
    klass: klass ?? '',
    command: command ?? '',
    objectType: objectType ?? '',
    objectName: objectName ?? '',
    statement: statement ?? '',
  };
}

/** Lower-cased UUIDs written in a statement, in order of first appearance, without duplicates. */
export function uuidsIn(statement: string): string[] {
  return [...new Set((statement.match(UUID) ?? []).map((u) => u.toLowerCase()))];
}

/** `public.applications` and `"public"."applications"` both give `applications`. */
export function tableOf(objectName: string): string {
  const last = objectName.split('.').pop() ?? '';
  return last.replaceAll('"', '').toLowerCase();
}
