/**
 * T-815 (F-40): can the release that is running now (or that a rollback returns to) use the schema
 * this PR migrates to? Design: docs/design/T-815.md.
 *
 * Three parts, all in this file so they can be tested without CI:
 *   1. `resolveTargets`: the older commits that can meet the new schema (D1).
 *   2. `diffCatalogs`: what changed between two migrated databases that old code would notice (§3).
 *   3. `checkCompat`: every breaking change must be declared by a `-- @contract` line that names a
 *      release that is an ancestor of every target (D4, §4).
 *
 * The functions are pure. `catalogOfFolder` (which needs Postgres) and the CLI are at the bottom.
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// ---------------------------------------------------------------- catalog

/** `kind:object` to the signature that must stay compatible. */
export type Catalog = ReadonlyMap<string, string>;

export interface CatalogRow {
  readonly kind: string;
  readonly object: string;
  readonly sig: string;
}

export function catalogOf(rows: readonly CatalogRow[]): Catalog {
  return new Map(rows.map((r) => [`${r.kind}:${r.object}`, r.sig]));
}

// ---------------------------------------------------------------- contract declarations

export const CONTRACT_KINDS = [
  'drop-table',
  'drop-column',
  'alter-type',
  'set-not-null',
  'drop-function',
  'drop-value',
  'revoke',
  'policy',
  'drop-unique',
  'trigger',
] as const;
export type ContractKind = (typeof CONTRACT_KINDS)[number];

const DeclarationSchema = z.object({
  kind: z.enum(CONTRACT_KINDS),
  object: z.string().min(1),
  sha: z.string().regex(/^[0-9a-f]{40}$/u),
});
export type Declaration = z.infer<typeof DeclarationSchema> & { readonly file: string };

const DECLARATION_LINE = /^--\s*@contract\s+(\S+)\s+(.+?)\s+released-in\s+(\S+)\s*$/u;

/** A declaration line that does not parse is an error, not a comment: a typo must not disable the check. */
export function parseDeclarations(file: string, sql: string): Declaration[] {
  const found: Declaration[] = [];
  for (const [i, line] of sql.split('\n').entries()) {
    if (!/^--\s*@contract\b/u.test(line)) continue;
    const m = DECLARATION_LINE.exec(line);
    const parsed =
      m === null
        ? undefined
        : DeclarationSchema.safeParse({ kind: m[1], object: normalise(m[2] ?? ''), sha: m[3] });
    if (parsed === undefined || !parsed.success) {
      throw new Error(
        `${file}:${String(i + 1)}: not a contract declaration: "${line.trim()}". ` +
          `Use: -- @contract <${CONTRACT_KINDS.join('|')}> <object> released-in <40-hex commit>`,
      );
    }
    found.push({ ...parsed.data, file });
  }
  return found;
}

/** `public.jobs.x` and `jobs.x` and extra spaces name the same thing. */
function normalise(object: string): string {
  return object
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/^public\./u, '');
}

// ---------------------------------------------------------------- the diff (§3)

export interface Change {
  readonly kind: ContractKind;
  readonly object: string;
  readonly why: string;
}
export interface DiffResult {
  readonly breaking: Change[];
  readonly warnings: string[];
}

const split = (key: string): { kind: string; object: string } => {
  const i = key.indexOf(':');
  return { kind: key.slice(0, i), object: key.slice(i + 1) };
};

const tableOf = (object: string): string => object.split('.')[0] ?? object;
const fnName = (object: string): string => object.slice(0, object.indexOf('('));
/** Single-quoted literals of a CHECK definition: the values a list constraint allows. */
const literals = (def: string): Set<string> =>
  new Set([...def.matchAll(/'((?:[^']|'')*)'/gu)].map((m) => m[1] ?? ''));

interface Ctx {
  readonly next: Catalog;
  readonly out: Change[];
  /** The table (or view) no longer exists: its own entry reports that, so its parts stay quiet. */
  readonly gone: (table: string) => boolean;
}
type Handler = (c: Ctx, object: string, sig: string, now: string | undefined) => void;

const table: Handler = (c, object, sig, now) => {
  if (now === undefined) {
    c.out.push({ kind: 'drop-table', object, why: 'table or view removed or renamed' });
    return;
  }
  const [, rls = '', force = ''] = sig.split('|');
  const [, nowRls = '', nowForce = ''] = now.split('|');
  if ((rls !== 'true' && nowRls === 'true') || (force !== 'true' && nowForce === 'true')) {
    c.out.push({
      kind: 'policy',
      object,
      why: 'row-level security was turned on or forced: old code may see fewer rows',
    });
  }
};

const column: Handler = (c, object, sig, now) => {
  if (c.gone(tableOf(object))) return;
  if (now === undefined) {
    c.out.push({ kind: 'drop-column', object, why: 'column removed or renamed' });
    return;
  }
  const [type = '', nullable = '', def = ''] = sig.split('|');
  const [nowType = '', nowNullable = '', nowDef = ''] = now.split('|');
  if (type !== nowType) {
    c.out.push({ kind: 'alter-type', object, why: `type ${type} became ${nowType}` });
  }
  if (nullable === 'null' && nowNullable === 'notnull') {
    c.out.push({ kind: 'set-not-null', object, why: 'nullable became NOT NULL' });
  } else if (nowNullable === 'notnull' && def === 'default' && nowDef === 'nodefault') {
    c.out.push({ kind: 'set-not-null', object, why: 'NOT NULL column lost its default' });
  }
};

const fn: Handler = (c, object, sig, now) => {
  if (now === undefined) {
    c.out.push({
      kind: 'drop-function',
      object: fnName(object),
      why: `${object} removed or its arguments changed`,
    });
  } else if (now !== sig) {
    c.out.push({
      kind: 'drop-function',
      object: fnName(object),
      why: `${object} changed: ${sig} became ${now}`,
    });
  }
};

const enumValue: Handler = (c, object, _sig, now) => {
  if (now === undefined) c.out.push({ kind: 'drop-value', object, why: 'enum value removed' });
};

const check: Handler = (c, object, sig, now) => {
  if (now === undefined) return; // dropping a check only relaxes it
  const after = literals(now);
  for (const v of literals(sig)) {
    if (!after.has(v)) {
      c.out.push({
        kind: 'drop-value',
        object: `${object}.${v}`,
        why: `value '${v}' no longer allowed`,
      });
    }
  }
};

/** A PRIMARY KEY, UNIQUE constraint or unique index: an old `ON CONFLICT (...)` needs one to infer. */
const unique: Handler = (c, object, sig, now) => {
  if (c.gone(tableOf(object))) return;
  if (now === undefined) {
    c.out.push({ kind: 'drop-unique', object, why: 'unique key or index removed or renamed' });
  } else if (now !== sig) {
    c.out.push({ kind: 'drop-unique', object, why: `unique key changed: ${sig} became ${now}` });
  }
};

const trigger: Handler = (c, object, sig, now) => {
  if (c.gone(tableOf(object))) return;
  if (now === undefined) {
    c.out.push({ kind: 'trigger', object, why: 'trigger removed or renamed' });
  } else if (now !== sig) {
    c.out.push({ kind: 'trigger', object, why: `trigger changed: ${sig} became ${now}` });
  }
};

const policy: Handler = (c, object, sig, now) => {
  if (c.gone(tableOf(object))) return;
  if (now === undefined) c.out.push({ kind: 'policy', object, why: 'policy removed or renamed' });
  else if (now !== sig) c.out.push({ kind: 'policy', object, why: 'policy expression changed' });
};

const privilege: Handler = (c, object, _sig, now) => {
  if (now !== undefined) return;
  const [role = '', priv = '', target = ''] = object.split(' ');
  if (priv === 'execute') {
    // The function itself being removed is reported by its own entry.
    if (![...c.next.keys()].some((k) => k.startsWith(`function:${target}(`))) return;
  } else if (c.gone(tableOf(target)) || (target.includes('.') && !c.next.has(`column:${target}`))) {
    return; // the table or column went away: its own entry reports that
  }
  c.out.push({ kind: 'revoke', object: `${role} ${priv} ${target}`, why: 'privilege lost' });
};

const member: Handler = (c, object, _sig, now) => {
  if (now !== undefined) return;
  const [m = '', group = ''] = object.split(' ');
  c.out.push({ kind: 'revoke', object: `${m} member ${group}`, why: 'role membership lost' });
};

const HANDLERS: Readonly<Record<string, Handler>> = {
  table,
  column,
  function: fn,
  enum: enumValue,
  check,
  unique,
  trigger,
  policy,
  privilege,
  member,
};

/** What in `next` would an older release notice, compared with `old`. An object the PR adds never fails. */
export function diffCatalogs(old: Catalog, next: Catalog): DiffResult {
  const breaking: Change[] = [];
  const warnings: string[] = [];
  const tables = new Set<string>();
  for (const key of old.keys()) if (split(key).kind === 'table') tables.add(split(key).object);
  const gone = (t: string): boolean => !next.has(`table:${t}`);
  const ctx: Ctx = { next, out: breaking, gone };

  for (const [key, sig] of old) {
    const { kind, object } = split(key);
    HANDLERS[kind]?.(ctx, object, sig, next.get(key));
  }

  for (const [key, sig] of next) {
    if (old.has(key)) continue;
    const { kind, object } = split(key);
    const existing = tables.has(tableOf(object)) && !gone(tableOf(object));
    if (kind === 'column' && existing) {
      const [, nullable = '', def = ''] = sig.split('|');
      if (nullable === 'notnull' && def === 'nodefault') {
        breaking.push({
          kind: 'set-not-null',
          object,
          why: 'new NOT NULL column without a default: old inserts fail',
        });
      }
    }
    if (kind === 'check' || kind === 'unique') {
      if (existing)
        warnings.push(
          `new ${kind} constraint ${object} on an existing table: old writes may violate it`,
        );
    }
    if (kind === 'trigger' && existing) {
      warnings.push(`new trigger ${object} on an existing table: old writes now run it`);
    }
  }
  return { breaking, warnings };
}

// ---------------------------------------------------------------- the check (§4, D4)

export interface Target {
  readonly sha: string;
  readonly catalog: Catalog;
  /** The PR's migration files that this target's folder does not have, with their text. */
  readonly added: readonly { readonly file: string; readonly sql: string }[];
}

export type Verdict = 'declared' | 'undeclared' | 'release-not-deployed';
export interface Finding extends Change {
  readonly target: string;
  readonly verdict: Verdict;
}
export interface CompatReport {
  readonly ok: boolean;
  readonly findings: Finding[];
  readonly unmatched: Declaration[];
  readonly warnings: string[];
  /** Privileges a login role holds directly; the check cannot cover them, so each one fails. */
  readonly directGrants: string[];
}

/** `isAncestor(a, b)`: is commit a an ancestor of (or equal to) commit b. */
export type IsAncestor = (a: string, b: string) => boolean;

export function checkCompat(input: {
  readonly next: Catalog;
  readonly targets: readonly Target[];
  readonly isAncestor: IsAncestor;
}): CompatReport {
  const findings: Finding[] = [];
  const warnings: string[] = [];
  const used = new Set<Declaration>();
  const all: Declaration[] = [];
  for (const t of input.targets) {
    const decls = t.added.flatMap((f) => parseDeclarations(f.file, f.sql));
    for (const d of decls)
      if (
        !all.some(
          (x) => x.file === d.file && x.kind === d.kind && x.object === d.object && x.sha === d.sha,
        )
      )
        all.push(d);
    const diff = diffCatalogs(t.catalog, input.next);
    warnings.push(...diff.warnings);
    for (const c of diff.breaking) {
      const d = decls.find((x) => x.kind === c.kind && x.object === c.object);
      if (d === undefined) {
        findings.push({ ...c, target: t.sha, verdict: 'undeclared' });
        continue;
      }
      used.add(d);
      const deployed = input.targets.every((x) => input.isAncestor(d.sha, x.sha));
      findings.push({
        ...c,
        target: t.sha,
        verdict: deployed ? 'declared' : 'release-not-deployed',
      });
    }
  }
  const unmatched = all.filter(
    (d) => ![...used].some((u) => u.file === d.file && u.kind === d.kind && u.object === d.object),
  );
  const directGrants = [...input.next.keys()]
    .filter((k) => k.startsWith('directgrant:'))
    .map((k) => k.slice('directgrant:'.length));
  const ok =
    findings.every((f) => f.verdict === 'declared') &&
    unmatched.length === 0 &&
    directGrants.length === 0;
  return { ok, findings, unmatched, warnings: [...new Set(warnings)], directGrants };
}

export function formatReport(r: CompatReport): string {
  const lines: string[] = [];
  for (const f of r.findings) {
    lines.push(
      `${f.verdict.toUpperCase().padEnd(21)} ${f.kind} ${f.object} (vs ${f.target.slice(0, 8)}): ${f.why}`,
    );
  }
  for (const d of r.unmatched) {
    lines.push(
      `UNMATCHED DECLARATION  ${d.kind} ${d.object} in ${d.file} matches no breaking change`,
    );
  }
  for (const g of r.directGrants) {
    lines.push(
      `DIRECT GRANT           ${g}: grant it to the group role instead; a login inherits from its group, and this check only reads group roles`,
    );
  }
  for (const w of r.warnings) lines.push(`warning                ${w}`);
  const bad = r.findings.filter((f) => f.verdict === 'undeclared').length;
  lines.push(
    r.ok
      ? `compat: ok (${String(r.findings.length)} declared breaking change(s))`
      : `compat: FAILED (${String(bad)} undeclared, ${String(r.findings.filter((f) => f.verdict === 'release-not-deployed').length)} not yet deployed, ${String(r.unmatched.length)} unmatched declaration(s)). ` +
          'A change old code cannot survive needs the expand/contract split; see docs/runbooks/deploy.md.',
  );
  return lines.join('\n');
}

// ---------------------------------------------------------------- targets (D1)

export const ENVIRONMENTS = ['dev', 'staging', 'prod'] as const;

export type FetchJson = (path: string) => Promise<unknown>;

const DeploymentsSchema = z.array(
  z.object({ id: z.number(), sha: z.string().regex(/^[0-9a-f]{40}$/u) }),
);
const StatusesSchema = z.array(z.object({ state: z.string() }));

/**
 * The commits that can meet a newer schema: the PR's base plus the newest successful GitHub
 * deployment of each environment. A deployment that failed its smoke test is marked failed, so
 * the newest one with a success status is the release a rollback returns to.
 */
export async function resolveTargets(input: {
  readonly base: string;
  readonly fetchJson: FetchJson;
  readonly repo: string;
}): Promise<string[]> {
  const targets = [input.base];
  for (const env of ENVIRONMENTS) {
    const deployments = DeploymentsSchema.parse(
      await input.fetchJson(`/repos/${input.repo}/deployments?environment=${env}&per_page=30`),
    );
    for (const d of deployments) {
      const statuses = StatusesSchema.parse(
        await input.fetchJson(
          `/repos/${input.repo}/deployments/${String(d.id)}/statuses?per_page=30`,
        ),
      );
      if (statuses.some((s) => s.state === 'success')) {
        if (!targets.includes(d.sha)) targets.push(d.sha);
        break;
      }
    }
  }
  return targets;
}

// ---------------------------------------------------------------- migration folders

export interface Journal {
  readonly entries: readonly { readonly tag: string }[];
}

export function migrationFiles(folder: string): string[] {
  const journal = JSON.parse(readFileSync(join(folder, 'meta/_journal.json'), 'utf8')) as Journal;
  return journal.entries.map((e) => `${e.tag}.sql`);
}

/** Files the PR's folder has that the target's does not. A target with files the PR lacks means the PR is behind main. */
export function addedFiles(
  targetFolder: string,
  prFolder: string,
): { file: string; sql: string }[] {
  const have = new Set(migrationFiles(targetFolder));
  const pr = migrationFiles(prFolder);
  const missing = [...have].filter((f) => !pr.includes(f));
  if (missing.length > 0) {
    throw new Error(
      `the target release has migrations this branch lacks (${missing.join(', ')}): merge main first`,
    );
  }
  return pr
    .filter((f) => !have.has(f))
    .map((file) => ({ file, sql: readFileSync(join(prFolder, file), 'utf8') }));
}

/** Plain files in `folder` whose names are not in the journal are ignored, as drizzle ignores them. */
export function listSqlFiles(folder: string): string[] {
  return readdirSync(folder)
    .filter((f) => f.endsWith('.sql'))
    .sort();
}

// ---------------------------------------------------------------- git

export function gitIsAncestor(a: string, b: string): boolean {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
