import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  catalogOf,
  checkCompat,
  diffCatalogs,
  formatReport,
  parseDeclarations,
  resolveTargets,
  type Catalog,
  type CatalogRow,
} from './compat.ts';
import { assertThrowawayServer } from './compat-db.ts';
import { SuiteSchema, trackedFiles } from './compat-suite.ts';

const root = (p: string): string => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const SHA_C = 'c'.repeat(40);
const row = (kind: string, object: string, sig = ''): CatalogRow => ({ kind, object, sig });
const base: Catalog = catalogOf([
  row('table', 'jobs', 'r'),
  row('column', 'jobs.id', 'uuid|notnull|default'),
  row('column', 'jobs.title', 'text|null|nodefault'),
  row('column', 'jobs.legacy_url', 'text|null|nodefault'),
  row('function', 'app_gate(uuid)', 'boolean|definer'),
  row('enum', 'job_state.open'),
  row('enum', 'job_state.closed'),
  row('check', 'jobs.jobs_kind_check', "CHECK ((kind = ANY (ARRAY['a'::text, 'b'::text])))"),
  row('policy', 'jobs.own', 'h1'),
  row('privilege', 'autopilot_worker select jobs.title'),
  row('privilege', 'autopilot_worker execute app_gate'),
  row('member', 'autopilot_worker_login autopilot_worker'),
  row('unique', 'jobs.jobs_pkey', 'PRIMARY KEY (id)'),
  row(
    'unique',
    'jobs.jobs_url_idx',
    'CREATE UNIQUE INDEX jobs_url_idx ON public.jobs USING btree (url)',
  ),
  row('trigger', 'jobs.jobs_set_updated_at', 'set_updated_at|O|19'),
]);
const without = (c: Catalog, ...keys: string[]): Catalog =>
  new Map([...c].filter(([k]) => !keys.includes(k)));
const withRows = (c: Catalog, ...rows: CatalogRow[]): Catalog =>
  new Map([...c, ...catalogOf(rows)]);

describe('contract declarations', () => {
  it('parses a declaration and ignores other comments', () => {
    const sql = `-- header\n-- @contract drop-column public.jobs.legacy_url released-in ${SHA_A}\nALTER TABLE jobs DROP COLUMN legacy_url;`;
    expect(parseDeclarations('0100_x.sql', sql)).toEqual([
      { kind: 'drop-column', object: 'jobs.legacy_url', sha: SHA_A, file: '0100_x.sql' },
    ]);
  });

  it('keeps spaces in a revoke object and rejects a malformed line instead of ignoring it', () => {
    const ok = parseDeclarations(
      'f.sql',
      `-- @contract revoke autopilot_worker select jobs.title released-in ${SHA_A}`,
    );
    expect(ok[0]?.object).toBe('autopilot_worker select jobs.title');
    for (const bad of [
      '-- @contract drop-column jobs.x released-in abc123',
      '-- @contract nuke jobs.x released-in ' + SHA_A,
      '-- @contract drop-column released-in ' + SHA_A,
      '-- @contract drop-column jobs.x',
    ]) {
      expect(() => parseDeclarations('f.sql', bad)).toThrow(/not a contract declaration/u);
    }
  });
});

describe('what the catalog diff calls breaking', () => {
  const kinds = (next: Catalog): string[] =>
    diffCatalogs(base, next).breaking.map((c) => `${c.kind} ${c.object}`);

  it('is quiet for additions: a nullable column, a new table, a new function, a new enum value', () => {
    const next = withRows(
      base,
      row('column', 'jobs.extra', 'text|null|nodefault'),
      row('table', 'notes', 'r'),
      row('column', 'notes.body', 'text|notnull|nodefault'),
      row('function', 'app_new()', 'void|invoker'),
      row('enum', 'job_state.paused'),
    );
    expect(diffCatalogs(base, next).breaking).toEqual([]);
  });

  it('flags removed or renamed columns, tables and functions, once each', () => {
    expect(kinds(without(base, 'column:jobs.legacy_url'))).toEqual(['drop-column jobs.legacy_url']);
    expect(
      kinds(
        withRows(
          without(base, 'column:jobs.legacy_url'),
          row('column', 'jobs.url', 'text|null|nodefault'),
        ),
      ),
    ).toEqual(['drop-column jobs.legacy_url']);
    expect(kinds(without(base, 'function:app_gate(uuid)'))).toEqual(['drop-function app_gate']);
    const noTable = without(
      base,
      'table:jobs',
      'column:jobs.id',
      'column:jobs.title',
      'column:jobs.legacy_url',
      'policy:jobs.own',
    );
    expect(kinds(noTable)).toContain('drop-table jobs');
    expect(kinds(noTable).filter((k) => k.startsWith('drop-column'))).toEqual([]);
  });

  it('flags a type change, nullable to NOT NULL, a lost default and a new NOT NULL column without one', () => {
    expect(
      kinds(withRows(base, row('column', 'jobs.title', 'varchar(10)|null|nodefault'))),
    ).toEqual(['alter-type jobs.title']);
    expect(kinds(withRows(base, row('column', 'jobs.title', 'text|notnull|nodefault')))).toEqual([
      'set-not-null jobs.title',
    ]);
    expect(kinds(withRows(base, row('column', 'jobs.id', 'uuid|notnull|nodefault')))).toEqual([
      'set-not-null jobs.id',
    ]);
    expect(kinds(withRows(base, row('column', 'jobs.must', 'text|notnull|nodefault')))).toEqual([
      'set-not-null jobs.must',
    ]);
    expect(kinds(withRows(base, row('column', 'jobs.fine', 'text|notnull|default')))).toEqual([]);
  });

  it('flags a changed function result, a removed enum value and a CHECK value no longer allowed', () => {
    expect(kinds(withRows(base, row('function', 'app_gate(uuid)', 'text|definer')))).toEqual([
      'drop-function app_gate',
    ]);
    expect(kinds(without(base, 'enum:job_state.closed'))).toEqual(['drop-value job_state.closed']);
    const narrowed = withRows(
      base,
      row('check', 'jobs.jobs_kind_check', "CHECK ((kind = ANY (ARRAY['a'::text])))"),
    );
    expect(kinds(narrowed)).toEqual(['drop-value jobs.jobs_kind_check.b']);
    const widened = withRows(
      base,
      row(
        'check',
        'jobs.jobs_kind_check',
        "CHECK ((kind = ANY (ARRAY['a'::text, 'b'::text, 'c'::text])))",
      ),
    );
    expect(kinds(widened)).toEqual([]);
  });

  it('flags a lost privilege, a lost role membership and a policy removed or changed', () => {
    expect(kinds(without(base, 'privilege:autopilot_worker select jobs.title'))).toEqual([
      'revoke autopilot_worker select jobs.title',
    ]);
    expect(kinds(without(base, 'privilege:autopilot_worker execute app_gate'))).toEqual([
      'revoke autopilot_worker execute app_gate',
    ]);
    expect(kinds(without(base, 'member:autopilot_worker_login autopilot_worker'))).toEqual([
      'revoke autopilot_worker_login member autopilot_worker',
    ]);
    expect(kinds(without(base, 'policy:jobs.own'))).toEqual(['policy jobs.own']);
    expect(kinds(withRows(base, row('policy', 'jobs.own', 'h2')))).toEqual(['policy jobs.own']);
  });

  it('does not count a privilege on a column that was itself removed twice', () => {
    const next = without(base, 'column:jobs.title', 'privilege:autopilot_worker select jobs.title');
    expect(kinds(next)).toEqual(['drop-column jobs.title']);
  });

  it('flags row-level security turned on or forced, but not turned off', () => {
    const plain = withRows(base, row('table', 'jobs', 'r|false|false'));
    expect(
      diffCatalogs(plain, withRows(base, row('table', 'jobs', 'r|true|false'))).breaking,
    ).toMatchObject([{ kind: 'policy', object: 'jobs' }]);
    expect(
      diffCatalogs(plain, withRows(base, row('table', 'jobs', 'r|true|true'))).breaking,
    ).toHaveLength(1);
    const on = withRows(base, row('table', 'jobs', 'r|true|true'));
    expect(diffCatalogs(on, plain).breaking).toEqual([]);
  });

  it('flags a primary key, unique constraint or unique index removed, renamed or redefined', () => {
    expect(kinds(without(base, 'unique:jobs.jobs_pkey'))).toEqual(['drop-unique jobs.jobs_pkey']);
    expect(kinds(without(base, 'unique:jobs.jobs_url_idx'))).toEqual([
      'drop-unique jobs.jobs_url_idx',
    ]);
    const wider = withRows(
      base,
      row(
        'unique',
        'jobs.jobs_url_idx',
        'CREATE UNIQUE INDEX jobs_url_idx ON public.jobs USING btree (url, title)',
      ),
    );
    expect(kinds(wider)).toEqual(['drop-unique jobs.jobs_url_idx']);
  });

  it('flags a trigger removed, renamed, redirected or disabled, and warns on a new one', () => {
    expect(kinds(without(base, 'trigger:jobs.jobs_set_updated_at'))).toEqual([
      'trigger jobs.jobs_set_updated_at',
    ]);
    expect(
      kinds(withRows(base, row('trigger', 'jobs.jobs_set_updated_at', 'set_updated_at|D|19'))),
    ).toEqual(['trigger jobs.jobs_set_updated_at']);
    expect(
      kinds(withRows(base, row('trigger', 'jobs.jobs_set_updated_at', 'other_fn|O|19'))),
    ).toEqual(['trigger jobs.jobs_set_updated_at']);
    const added = diffCatalogs(base, withRows(base, row('trigger', 'jobs.audit', 'audit|O|7')));
    expect(added.breaking).toEqual([]);
    expect(added.warnings).toHaveLength(1);
  });

  it('warns, and never fails, on a new UNIQUE or CHECK on an existing table', () => {
    const r = diffCatalogs(
      base,
      withRows(base, row('unique', 'jobs.jobs_title_key', 'UNIQUE (title)')),
    );
    expect(r.breaking).toEqual([]);
    expect(r.warnings).toHaveLength(1);
  });
});

describe('the contract check', () => {
  const dropped = without(base, 'column:jobs.legacy_url');
  const target = (sha: string, sql = '') => ({
    sha,
    catalog: base,
    added: sql === '' ? [] : [{ file: '0100_drop.sql', sql }],
  });
  const decl = (sha: string): string =>
    `-- @contract drop-column jobs.legacy_url released-in ${sha}\nALTER TABLE jobs DROP COLUMN legacy_url;`;

  it('T-815 AC 1: an undeclared drop fails and the report says what to do', () => {
    const r = checkCompat({ next: dropped, targets: [target(SHA_A)], isAncestor: () => true });
    expect(r.ok).toBe(false);
    expect(r.findings).toMatchObject([
      { kind: 'drop-column', object: 'jobs.legacy_url', verdict: 'undeclared' },
    ]);
    expect(formatReport(r)).toContain('docs/runbooks/deploy.md');
  });

  it('T-815 AC 2: a declaration passes only when its release is an ancestor of every target', () => {
    const targets = [target(SHA_A, decl(SHA_C)), target(SHA_B, decl(SHA_C))];
    const deployedEverywhere = checkCompat({ next: dropped, targets, isAncestor: () => true });
    expect(deployedEverywhere.ok).toBe(true);
    const notOnB = checkCompat({ next: dropped, targets, isAncestor: (_a, b) => b === SHA_A });
    expect(notOnB.ok).toBe(false);
    expect(notOnB.findings.every((f) => f.verdict === 'release-not-deployed')).toBe(true);
  });

  it('T-815 AC 2: a declaration that matches no breaking change fails', () => {
    const r = checkCompat({
      next: base,
      targets: [target(SHA_A, decl(SHA_C))],
      isAncestor: () => true,
    });
    expect(r.ok).toBe(false);
    expect(r.unmatched).toHaveLength(1);
    expect(formatReport(r)).toContain('UNMATCHED DECLARATION');
  });

  it('a declaration of the wrong kind or object does not cover the change', () => {
    const wrong = `-- @contract drop-column jobs.other released-in ${SHA_C}`;
    const r = checkCompat({
      next: dropped,
      targets: [target(SHA_A, wrong)],
      isAncestor: () => true,
    });
    expect(r.ok).toBe(false);
    expect(r.findings[0]?.verdict).toBe('undeclared');
  });

  it('fails on a privilege a login role holds directly, whatever else is declared', () => {
    const next = withRows(base, row('directgrant', 'autopilot_worker_login select jobs'));
    const r = checkCompat({ next, targets: [target(SHA_A)], isAncestor: () => true });
    expect(r.ok).toBe(false);
    expect(r.directGrants).toEqual(['autopilot_worker_login select jobs']);
    expect(formatReport(r)).toContain('grant it to the group role instead');
  });

  it('passes when the PR changes nothing the old release depends on', () => {
    expect(checkCompat({ next: base, targets: [target(SHA_A)], isAncestor: () => true }).ok).toBe(
      true,
    );
  });
});

describe('which older releases are targets', () => {
  const BASE = 'f'.repeat(40);
  const api =
    (
      deployments: Record<string, { id: number; sha: string; states: string[] }[]>,
    ): ((path: string) => Promise<unknown>) =>
    (path) => {
      const env = /environment=(\w+)/u.exec(path)?.[1];
      if (env !== undefined) {
        return Promise.resolve((deployments[env] ?? []).map((d) => ({ id: d.id, sha: d.sha })));
      }
      const id = Number(/deployments\/(\d+)\/statuses/u.exec(path)?.[1]);
      const d = Object.values(deployments)
        .flat()
        .find((x) => x.id === id);
      return Promise.resolve((d?.states ?? []).map((state) => ({ state })));
    };
  const resolve = (deployments: Parameters<typeof api>[0]) =>
    resolveTargets({ base: BASE, repo: 'o/r', fetchJson: api(deployments) });

  it('is just the base when nothing ever deployed', async () => {
    expect(await resolve({})).toEqual([BASE]);
  });

  it('adds the newest successful deployment of each environment, without duplicates', async () => {
    expect(
      await resolve({
        dev: [{ id: 1, sha: SHA_A, states: ['success'] }],
        staging: [{ id: 2, sha: SHA_B, states: ['success'] }],
        prod: [{ id: 3, sha: SHA_B, states: ['success', 'inactive'] }],
      }),
    ).toEqual([BASE, SHA_A, SHA_B]);
  });

  it('skips a deployment that failed its smoke test and uses the previous success', async () => {
    expect(
      await resolve({
        prod: [
          { id: 9, sha: SHA_C, states: ['failure', 'in_progress'] },
          { id: 8, sha: SHA_B, states: ['inactive', 'success'] },
        ],
      }),
    ).toEqual([BASE, SHA_B]);
  });
});

describe('T-815 the compatibility subset list', () => {
  const suite = SuiteSchema.parse(
    JSON.parse(readFileSync(root('tools/deploy/compat-suite.json'), 'utf8')),
  );

  it('lists only files that exist, each exclusion with a reason', () => {
    const tracked = new Set(trackedFiles(root('.'), suite.include));
    expect(tracked.size).toBeGreaterThan(50);
    for (const e of suite.exclude) {
      expect(tracked.has(e.path), `${e.path} is excluded but is not a matching test file`).toBe(
        true,
      );
      expect(e.reason.length).toBeGreaterThan(20);
    }
    expect(new Set(suite.exclude.map((e) => e.path)).size).toBe(suite.exclude.length);
  });
});

describe('resetting roles is only for a throwaway server', () => {
  const check = (url: string, env: Record<string, string>): (() => void) => {
    return () => {
      assertThrowawayServer(url, env);
    };
  };
  it('refuses unless CI=true and the host is this machine', () => {
    const local = 'postgres://autopilot:autopilot@localhost:5432/autopilot';
    expect(check(local, { CI: 'true' })).not.toThrow();
    expect(check('postgres://u:p@127.0.0.1/db', { CI: 'true' })).not.toThrow();
    expect(check(local, {})).toThrow(/refusing to drop roles/u);
    expect(check(local, { CI: 'false' })).toThrow(/refusing/u);
    expect(check('postgres://u:p@db.example.com/db', { CI: 'true' })).toThrow(/refusing/u);
    expect(check('postgres://u:p@prod.rds.amazonaws.com/db', { CI: 'true' })).toThrow(/refusing/u);
  });
});
