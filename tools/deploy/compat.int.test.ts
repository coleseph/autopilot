/**
 * T-815 self-test (real Postgres 16): plant breaking migrations on top of the real schema and check
 * that the compatibility check fails them, and that safe ones and declared contracts pass.
 */
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addedFiles, checkCompat, formatReport, type Catalog, type Target } from './compat.ts';
import {
  applyFolder,
  catalogOfFolder,
  readCatalog,
  withDatabase,
  withScratchDatabase,
} from './compat-db.ts';

const URL_ = process.env['DATABASE_URL'];
const MIGRATIONS = fileURLToPath(new URL('../../packages/db/migrations', import.meta.url));
const OLD_RELEASE = '1'.repeat(40);
const NEW_RELEASE = '2'.repeat(40);

describe.skipIf(URL_ === undefined)('T-815 planted migrations', () => {
  const adminUrl = URL_ ?? '';
  let templateName = '';
  let baseCatalog: Catalog;
  let cleanup: () => Promise<void> = () => Promise.resolve();

  beforeAll(async () => {
    templateName = `compat_tpl_${Math.random().toString(36).slice(2, 12)}`;
    const admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${templateName}`);
    await admin.end();
    const pool = new pg.Pool({ connectionString: withDatabase(adminUrl, templateName), max: 2 });
    await applyFolder(pool, MIGRATIONS);
    baseCatalog = await readCatalog(pool);
    await pool.end();
    cleanup = async () => {
      const c = new pg.Client({ connectionString: adminUrl });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${templateName} WITH (FORCE)`);
      await c.end();
    };
  }, 180_000);
  afterAll(async () => cleanup());

  /** The catalog after running `sql` on a copy of the migrated schema. */
  async function after(sql: string): Promise<Catalog> {
    return withScratchDatabase(
      adminUrl,
      async (pool) => {
        await pool.query(sql);
        return readCatalog(pool);
      },
      { template: templateName },
    );
  }

  const target = (sql = ''): Target => ({
    sha: OLD_RELEASE,
    catalog: baseCatalog,
    added: sql === '' ? [] : [{ file: '0999_planted.sql', sql }],
  });
  const run = (next: Catalog, sql = '', ancestor = true) =>
    checkCompat({ next, targets: [target(sql)], isAncestor: () => ancestor });
  const verdicts = (r: ReturnType<typeof run>): string[] =>
    r.findings.map((f) => `${f.verdict} ${f.kind} ${f.object}`);

  it('the unchanged schema is compatible with itself', () => {
    expect(run(baseCatalog).ok).toBe(true);
  });

  it('T-815 AC 1: dropping a column the previous release reads fails', async () => {
    const r = run(await after('ALTER TABLE jobs DROP COLUMN location CASCADE'));
    expect(r.ok).toBe(false);
    expect(verdicts(r)).toContain('undeclared drop-column jobs.location');
  });

  it('T-815 AC 1: renaming a column fails', async () => {
    const r = run(await after('ALTER TABLE jobs RENAME COLUMN location TO headline'));
    expect(r.ok).toBe(false);
    expect(verdicts(r)).toContain('undeclared drop-column jobs.location');
  });

  it('adding a NOT NULL column without a default fails', async () => {
    const r = run(await after('ALTER TABLE jobs ADD COLUMN must_have text NOT NULL'));
    expect(verdicts(r)).toContain('undeclared set-not-null jobs.must_have');
  });

  it('changing a column type fails', async () => {
    const r = run(await after('ALTER TABLE jobs ALTER COLUMN location TYPE varchar(40)'));
    expect(verdicts(r)).toContain('undeclared alter-type jobs.location');
  });

  it('revoking SELECT from autopilot_worker fails, naming the role and column', async () => {
    const r = run(await after('REVOKE SELECT ON jobs FROM autopilot_worker'));
    expect(r.ok).toBe(false);
    expect(verdicts(r)).toContain('undeclared revoke autopilot_worker select jobs.location');
  });

  it('dropping a SECURITY DEFINER function fails', async () => {
    const r = run(
      await after(`DO $$ DECLARE f regprocedure; BEGIN
        SELECT p.oid::regprocedure INTO f FROM pg_proc p WHERE p.proname = 'app_contact_is_suppressed';
        EXECUTE 'DROP FUNCTION ' || f; END $$`),
    );
    expect(verdicts(r)).toContain('undeclared drop-function app_contact_is_suppressed');
  });

  it('changing a policy expression fails', async () => {
    const next = await after(`DO $$ DECLARE p record; BEGIN
      SELECT policyname, tablename INTO p FROM pg_policies WHERE schemaname = 'public' AND qual IS NOT NULL
        AND qual <> 'true' ORDER BY tablename, policyname LIMIT 1;
      EXECUTE format('ALTER POLICY %I ON %I USING (true)', p.policyname, p.tablename); END $$`);
    const r = run(next);
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => f.kind === 'policy')).toBe(true);
  });

  it('turning row-level security on for a table old code reads fails', async () => {
    const r = run(await after('ALTER TABLE jobs ENABLE ROW LEVEL SECURITY'));
    expect(verdicts(r)).toContain('undeclared policy jobs');
  });

  it('dropping a unique index that no constraint owns fails (old ON CONFLICT would not infer)', async () => {
    const next = await after(`DO $$ DECLARE i record; BEGIN
      SELECT ic.relname AS name INTO i FROM pg_index x JOIN pg_class ic ON ic.oid = x.indexrelid
        JOIN pg_class c ON c.oid = x.indrelid
       WHERE x.indisunique AND c.relnamespace = 'public'::regnamespace
         AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = x.indexrelid) LIMIT 1;
      EXECUTE format('DROP INDEX %I', i.name); END $$`);
    const r = run(next);
    expect(r.ok).toBe(false);
    expect(r.findings.some((f) => f.kind === 'drop-unique')).toBe(true);
  });

  it('dropping a UNIQUE constraint fails', async () => {
    const next = await after(`DO $$ DECLARE k record; BEGIN
      SELECT con.conname AS name, c.relname AS tbl INTO k FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
       WHERE con.contype = 'u' AND c.relnamespace = 'public'::regnamespace LIMIT 1;
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I CASCADE', k.tbl, k.name); END $$`);
    expect(run(next).findings.some((f) => f.kind === 'drop-unique')).toBe(true);
  });

  it('dropping a trigger fails', async () => {
    const r = run(await after('DROP TRIGGER users_set_updated_at ON users'));
    expect(verdicts(r)).toContain('undeclared trigger users.users_set_updated_at');
  });

  it('a privilege granted directly to a login role fails, even though nothing old code uses is gone', async () => {
    const r = run(await after('GRANT SELECT ON jobs TO autopilot_worker_login'));
    expect(r.ok).toBe(false);
    expect(r.findings).toEqual([]);
    expect(r.directGrants).toContain('autopilot_worker_login select jobs');
  });

  it('T-815 AC 2: a declared drop passes only when its release is an ancestor of every target', async () => {
    const sql = `-- @contract drop-column jobs.location released-in ${NEW_RELEASE}\nALTER TABLE jobs DROP COLUMN location CASCADE;`;
    const next = await after(sql);
    expect(run(next, sql, true).ok).toBe(true);
    const notDeployed = run(next, sql, false);
    expect(notDeployed.ok).toBe(false);
    expect(verdicts(notDeployed)).toContain('release-not-deployed drop-column jobs.location');
  });

  it('T-815 AC 2: a declaration that matches nothing fails', () => {
    const r = run(baseCatalog, `-- @contract drop-column jobs.location released-in ${NEW_RELEASE}`);
    expect(r.ok).toBe(false);
    expect(r.unmatched).toHaveLength(1);
  });

  it('safe expand migrations pass: a nullable column, a new table with RLS, a new index', async () => {
    const next = await after(`
      ALTER TABLE jobs ADD COLUMN extra text;
      CREATE TABLE compat_demo (id uuid PRIMARY KEY, owner_id uuid NOT NULL);
      ALTER TABLE compat_demo ENABLE ROW LEVEL SECURITY;
      CREATE POLICY own ON compat_demo USING (owner_id = '00000000-0000-0000-0000-000000000000');
      CREATE INDEX compat_demo_owner_idx ON compat_demo (owner_id);`);
    expect(run(next).ok).toBe(true);
  });

  it('a whole migration folder: the PR adds a declared contract file to the target folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'compat-'));
    try {
      const oldDir = join(dir, 'old');
      const newDir = join(dir, 'new');
      cpSync(MIGRATIONS, oldDir, { recursive: true });
      cpSync(MIGRATIONS, newDir, { recursive: true });
      const journalPath = join(newDir, 'meta/_journal.json');
      const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as {
        entries: {
          idx: number;
          version: string;
          when: number;
          tag: string;
          breakpoints: boolean;
        }[];
      };
      const last = journal.entries.at(-1);
      if (last === undefined) throw new Error('empty journal');
      const tag = `${String(last.idx + 1).padStart(4, '0')}_planted_drop`;
      journal.entries.push({ ...last, idx: last.idx + 1, when: last.when + 1, tag });
      writeFileSync(journalPath, JSON.stringify(journal, null, 2));
      writeFileSync(
        join(newDir, `${tag}.sql`),
        `-- @contract drop-column jobs.location released-in ${NEW_RELEASE}\nALTER TABLE "jobs" DROP COLUMN "location" CASCADE;\n`,
      );
      const added = addedFiles(oldDir, newDir);
      expect(added.map((a) => a.file)).toEqual([`${tag}.sql`]);
      const r = checkCompat({
        next: await catalogOfFolder(adminUrl, newDir),
        targets: [{ sha: OLD_RELEASE, catalog: await catalogOfFolder(adminUrl, oldDir), added }],
        isAncestor: () => true,
      });
      expect(r.ok, formatReport(r)).toBe(true);
      expect(r.findings.map((f) => f.object)).toContain('jobs.location');
      // A branch that is behind main (the target has a migration the PR lacks) is refused.
      expect(() => addedFiles(newDir, oldDir)).toThrow(/merge main first/u);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 240_000);
});
