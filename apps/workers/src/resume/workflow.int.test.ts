/**
 * T-203 resume import workflow (real Postgres 16 + DBOS, in-process): a golden resume becomes items
 * and facts whose spans point into the stored text (AC 1), the model sees only redacted text
 * (watchdog item 3, at the worker), re-importing the same text is a duplicate, every failure ends in
 * a closed error code, and DBOS's own tables never hold resume text (TM-DB-06).
 */
import { randomUUID } from 'node:crypto';
import { decryptField, createDataAccess, type DataAccess } from '@autopilot/db';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { buildCase, sensitiveTokens } from '@autopilot/evals';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureEngine, launchEngine, shutdownEngine } from '../workflows/engine.js';
import { harness, testKeys } from './__tests__/harness.js';
import { registerResumeImport } from './workflow.js';

const PDF = 'application/pdf';

describe.skipIf(DATABASE_URL === undefined)('T-203 resume import workflow', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const user = randomUUID();
  const golden = buildCase(3);
  const refusedCase = buildCase(8);
  // One registration per scenario: DBOS needs every workflow registered before launch.
  let workflows: Record<string, ReturnType<typeof registerResumeImport>>;
  const harnesses: Record<string, ReturnType<typeof harness>> = {};

  const newFile = async (scan = 'clean', mime = PDF) =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO files (user_id, purpose, object_key, sha256, scan_status, mime_sniffed) VALUES ($1, 'resume', $2, 'x', $3, $4) RETURNING id",
        [user, `k/${randomUUID()}`, scan, mime],
      )
    ).rows[0]?.id as string;
  const newImport = async (fileId: string) =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO resume_imports (user_id, file_id) VALUES ($1, $2) RETURNING id',
        [user, fileId],
      )
    ).rows[0]?.id as string;
  const importRow = async (id: string) =>
    (
      await tdb.pool.query<{
        status: string;
        error_code: string | null;
        name_check: string | null;
      }>('SELECT status, error_code, name_check FROM resume_imports WHERE id = $1', [id])
    ).rows[0];
  const run = async (name: string, importId: string) =>
    (workflows[name] as ReturnType<typeof registerResumeImport>).run(
      { importId, userId: user },
      { workflowId: `t-${randomUUID()}` },
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(`/${tdb.name}`, DATABASE_URL).href;
    await tdb.pool.query(
      'INSERT INTO users (id, workos_user_id, email, legal_name) VALUES ($1, $2, $3, $4)',
      [user, `w_${user}`, 'e@x.test', 'Someone Else'],
    );
    data = createDataAccess({ connectionString: url, max: 4 });
    configureEngine({ systemDatabaseUrl: url, logLevel: 'error' });
    harnesses['ok'] = harness(data, golden);
    harnesses['refuse'] = harness(data, refusedCase, { model: 'refuse' });
    harnesses['encrypted'] = harness(data, golden, {
      extract: { ok: false, error: 'encrypted_pdf' },
    });
    harnesses['short'] = harness(data, golden, {
      extract: { ok: true, text: 'Too short to be a resume.', pages: 1, extractorVersion: 't' },
    });
    workflows = Object.fromEntries(
      Object.entries(harnesses).map(([k, h]) => [k, registerResumeImport(h.deps, `test_${k}`)]),
    );
    await launchEngine();
  }, 60_000);
  afterAll(async () => {
    await shutdownEngine();
    await data.close();
    await tdb.drop();
  });

  it('imports a golden resume: items, facts with spans into the stored text, audit (AC 1)', async () => {
    const id = await newImport(await newFile());
    const out = await run('ok', id);
    expect(out).toMatchObject({ status: 'review' });
    const row = await importRow(id);
    expect(row).toMatchObject({ status: 'review', error_code: null, name_check: 'mismatch' });

    const items = await tdb.pool.query('SELECT title FROM experience_items WHERE user_id = $1', [
      user,
    ]);
    expect(items.rowCount).toBe(golden.expected.roles.length);
    const enc = await tdb.pool.query<{ enc: Uint8Array }>(
      'SELECT enc_extracted_text AS enc FROM resume_imports WHERE id = $1',
      [id],
    );
    const key = await testKeys().get(user);
    const text = decryptField<string>(
      key,
      { userId: user, table: 'resume_imports', column: 'enc_extracted_text', rowId: id },
      enc.rows[0]?.enc as Uint8Array,
    );
    expect(text).toBe(golden.normalized);
    const facts = await tdb.pool.query<{ text: string; span_start: number; span_end: number }>(
      "SELECT text, span_start, span_end FROM experience_facts WHERE user_id = $1 AND origin = 'resume'",
      [user],
    );
    const quotes = [
      ...golden.expected.roles.flatMap((r) => r.facts),
      ...golden.expected.projects.flatMap((p) => p.facts),
    ];
    expect(facts.rowCount).toBe(quotes.length);
    for (const f of facts.rows) {
      const source = text.slice(f.span_start, f.span_end);
      expect(quotes.some((q) => source.includes(q.quote))).toBe(true);
    }
    const audits = await tdb.pool.query<{ action: string }>(
      "SELECT action FROM audit_events WHERE user_id = $1 AND action LIKE 'resume.%' ORDER BY action",
      [user],
    );
    expect(audits.rows.map((r) => r.action)).toEqual(['resume.import', 'resume.name_mismatch']);
  }, 60_000);

  it('the model request carries none of the resume contact or S3 values (watchdog item 3)', () => {
    const payload = JSON.stringify(harnesses['ok']?.requests);
    expect(harnesses['ok']?.requests.length).toBeGreaterThan(0);
    for (const t of sensitiveTokens(golden)) expect(payload).not.toContain(t);
  });

  it('the same text again ends as a duplicate, with no new rows', async () => {
    const before = await tdb.pool.query('SELECT count(*)::int AS n FROM experience_facts');
    const id = await newImport(await newFile());
    const out = await run('ok', id);
    expect(out).toMatchObject({ status: 'done' });
    expect((await importRow(id))?.status).toBe('done');
    const after = await tdb.pool.query('SELECT count(*)::int AS n FROM experience_facts');
    expect(after.rows[0]).toEqual(before.rows[0]);
  }, 60_000);

  it('every failure ends with a closed error code', async () => {
    const cases: [string, string, string][] = [
      ['ok', await newFile('pending'), 'file_not_ready'],
      ['ok', await newFile('clean', 'image/png'), 'unsupported_file'],
      ['encrypted', await newFile(), 'encrypted_pdf'],
      ['short', await newFile(), 'empty_text'],
    ];
    for (const [wf, fileId, code] of cases) {
      const id = await newImport(fileId);
      expect(await run(wf, id)).toEqual({ status: 'failed', error: code });
      expect(await importRow(id)).toMatchObject({ status: 'failed', error_code: code });
    }
  }, 60_000);

  it('a refused parse fails as parse_failed and stores no facts for it', async () => {
    const id = await newImport(await newFile());
    expect(await run('refuse', id)).toEqual({ status: 'failed', error: 'parse_failed' });
    const facts = await tdb.pool.query(
      'SELECT 1 FROM experience_facts WHERE source_import_id = $1',
      [id],
    );
    expect(facts.rowCount).toBe(0);
  }, 60_000);

  it('DBOS system tables hold no resume text or contact values (TM-DB-06)', async () => {
    const tables = await tdb.pool.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema = 'dbos' AND table_type = 'BASE TABLE'",
    );
    const needles = [
      ...sensitiveTokens(golden),
      golden.expected.roles[0]?.facts[0]?.quote ?? 'unreachable',
    ];
    for (const { table_name } of tables.rows) {
      const rows = await tdb.pool.query<{ t: string }>(
        `SELECT t::text AS t FROM dbos."${table_name}" t`,
      );
      for (const { t } of rows.rows)
        for (const n of needles) expect(t, table_name).not.toContain(n);
    }
  });
});
