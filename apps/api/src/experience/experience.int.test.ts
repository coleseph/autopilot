/** T-203 resume import and experience bank API against real Postgres 16 (RLS, outbox in the same transaction). Skipped when DATABASE_URL is unset. */
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { ImportKeyService, LocalKms, UserKey } from '@autopilot/crypto';
import { encryptField, resumeTextRef, type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { testDeps } from '../../test/helpers';
import { buildApp } from '../app';
import { createExperienceService, importOutboxKey } from './service';

const it = originIt(vitestIt);

const A = randomUUID();
const B = randomUUID();

describe.skipIf(DATABASE_URL === undefined)('T-203 resume import API (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  let app: FastifyInstance;

  const keyFor = (u: string) => new UserKey(u, 1, Buffer.alloc(32, u === A ? 1 : 2));
  const kms = new LocalKms();
  const importKeys = new ImportKeyService(kms, kms.createKey());
  const call = (
    user: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    body?: object,
  ) =>
    app.inject({
      method,
      url,
      headers: { 'x-test-user': user, 'x-csrf-token': 'csrf-1' },
      ...(body ? { payload: body } : {}),
    });
  const file = async (user: string, purpose = 'resume', scan = 'clean') =>
    (
      await tdb.pool.query<{ id: string }>(
        'INSERT INTO files (user_id, purpose, object_key, sha256, scan_status) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [user, purpose, `k/${randomUUID()}`, 'x', scan],
      )
    ).rows[0]?.id ?? '';
  const count = async (q: string, args: unknown[]) =>
    (await tdb.pool.query<{ n: number }>(q, args)).rows[0]?.n;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    const url = new URL(DATABASE_URL ?? '');
    url.pathname = `/${tdb.name}`;
    data = await loginDataAccess(tdb, 'app');
    for (const [id, n] of [
      [A, 'a'],
      [B, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${n}`,
        `${n}@x.test`,
      ]);
    }
    app = await buildApp(
      testDeps({
        db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
        experience: createExperienceService({
          db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
          importKeys,
        }),
        principals: {
          resolve: (h) =>
            Promise.resolve(
              typeof h['x-test-user'] === 'string'
                ? {
                    userId: h['x-test-user'],
                    audience: 'web',
                    csrfToken: 'csrf-1',
                    sid: 'sid-experience',
                    authTime: Math.floor(Date.now() / 1000),
                  }
                : null,
            ),
        },
      }),
    );
  });
  afterAll(async () => {
    await app.close();
    await data.close();
    await tdb.drop();
  });

  it('creates one import and one outbox row per file, however often it is posted', async () => {
    const fileId = await file(A);
    const first = await call(A, 'POST', '/v1/experience/imports', { fileId });
    expect(first.statusCode, first.body).toBe(200);
    const created = first.json<{ id: string; status: string; fileId: string }>();
    expect(created).toMatchObject({ fileId, status: 'queued' });

    const again = await call(A, 'POST', '/v1/experience/imports', { fileId });
    expect(again.statusCode, again.body).toBe(200);
    expect(again.json<{ id: string }>().id).toBe(created.id);

    expect(
      await count('SELECT count(*)::int AS n FROM resume_imports WHERE file_id = $1', [fileId]),
    ).toBe(1);
    const outbox = await tdb.pool.query<{ topic: string; payload: unknown; user_id: string }>(
      'SELECT topic, payload, user_id FROM outbox WHERE idempotency_key = $1',
      [importOutboxKey(created.id)],
    );
    expect(outbox.rows).toEqual([
      {
        topic: 'workflow.resume_import',
        payload: {
          importId: created.id,
          userId: A,
          trace: {
            traceparent: expect.stringMatching(/^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/) as string,
          },
        },
        user_id: A,
      },
    ]);

    const got = await call(A, 'GET', `/v1/experience/imports/${created.id}`);
    expect(got.statusCode, got.body).toBe(200);
    expect(got.json()).toEqual(created);
  });

  it("refuses another user's file, an unknown id and a non-resume file with the same 404, writing nothing", async () => {
    const fileA = await file(A);
    for (const [user, fileId] of [
      [B, fileA],
      [A, randomUUID()],
      [A, await file(A, 'writing_sample')],
    ] as const) {
      const res = await call(user, 'POST', '/v1/experience/imports', { fileId });
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json<{ error: { code: string } }>().error.code).toBe('not_found');
      expect(
        await count('SELECT count(*)::int AS n FROM resume_imports WHERE file_id = $1', [fileId]),
      ).toBe(0);
    }
    expect(await count('SELECT count(*)::int AS n FROM outbox WHERE user_id = $1', [B])).toBe(0);
  });

  it('returns 409 file_not_ready until the scan is clean', async () => {
    const fileId = await file(A, 'resume', 'pending');
    const res = await call(A, 'POST', '/v1/experience/imports', { fileId });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json<{ error: { details?: unknown } }>().error.details).toEqual([
      { path: 'fileId', code: 'file_not_ready' },
    ]);
    expect(
      await count('SELECT count(*)::int AS n FROM resume_imports WHERE file_id = $1', [fileId]),
    ).toBe(0);
  });

  it("hides one user's import from another", async () => {
    const fileId = await file(A);
    const id = (await call(A, 'POST', '/v1/experience/imports', { fileId })).json<{ id: string }>()
      .id;
    const res = await call(B, 'GET', `/v1/experience/imports/${id}`);
    expect(res.statusCode, res.body).toBe(404);
  });

  // ------------------------------------------------------------ bank (part 5)

  const RESUME =
    'Jane Doe\nAcme Corp, Staff Engineer, 2020 - 2023\n- Cut p95 latency 40% by rewriting the cache layer\n';
  const QUOTE = 'Cut p95 latency 40% by rewriting the cache layer';

  /** One reviewed import for `user` with one role and one unverified resume fact pointing at QUOTE. */
  async function seedImport(user: string) {
    const fileId = await file(user);
    const importId = randomUUID();
    const enc = encryptField(keyFor(user), resumeTextRef(user, importId), RESUME);
    await tdb.pool.query(
      "INSERT INTO resume_imports (id, user_id, file_id, status, enc_extracted_text, text_length) VALUES ($1, $2, $3, 'review', $4, $5)",
      [importId, user, fileId, Buffer.from(enc), RESUME.length],
    );
    const item = await tdb.pool.query<{ id: string }>(
      "INSERT INTO experience_items (user_id, title, employer, origin, source_import_id, header_start, header_end) VALUES ($1, 'Staff Engineer', 'Acme Corp', 'resume', $2, 9, 51) RETURNING id",
      [user, importId],
    );
    const itemId = item.rows[0]?.id ?? '';
    const start = RESUME.indexOf(QUOTE);
    const fact = await tdb.pool.query<{ id: string }>(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, origin, source_import_id, span_start, span_end, text_hash) VALUES ($1, $2, $3, 'resume', $4, $5, $6, 'h') RETURNING id",
      [user, itemId, QUOTE, importId, start, start + QUOTE.length],
    );
    return { importId, itemId, factId: fact.rows[0]?.id ?? '' };
  }

  it('lists the bank with new, sourced facts for the owner only', async () => {
    const u = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      u,
      `w_${u}`,
      `${u.slice(0, 8)}@x.test`,
    ]);
    const { itemId, factId, importId } = await seedImport(u);
    const res = await call(u, 'GET', '/v1/experience');
    expect(res.statusCode, res.body).toBe(200);
    const bank = res.json<{
      items: {
        id: string;
        origin: string;
        facts: { id: string; isNew: boolean; hasSource: boolean; verified: boolean }[];
      }[];
      latestImportId: string;
    }>();
    expect(bank.latestImportId).toBe(importId);
    expect(bank.items).toHaveLength(1);
    expect(bank.items[0]).toMatchObject({ id: itemId, origin: 'resume' });
    expect(bank.items[0]?.facts).toEqual([
      expect.objectContaining({ id: factId, isNew: true, hasSource: true, verified: false }),
    ]);
    const other = (await call(B, 'GET', '/v1/experience')).json<{ items: { id: string }[] }>();
    expect(other.items.map((i) => i.id)).not.toContain(itemId);
  });

  /** Like seedImport, but the text is staged under a per-import key, as the worker leaves it. */
  async function seedStaged(user: string, stagedAgo = '1 minute') {
    const seeded = await seedImport(user);
    const { key, wrapped } = await importKeys.create(user, seeded.importId);
    const enc = encryptField(key, resumeTextRef(user, seeded.importId), RESUME);
    await tdb.pool.query(
      `UPDATE resume_imports SET enc_extracted_text = $2, wrapped_key = $3, staged_at = now() - $4::interval WHERE id = $1`,
      [seeded.importId, Buffer.from(enc), Buffer.from(wrapped), stagedAgo],
    );
    return seeded;
  }
  const staging = async (importId: string) =>
    (
      await tdb.pool.query<{ wrapped: Buffer | null; staged: Date | null }>(
        'SELECT wrapped_key AS wrapped, staged_at AS staged FROM resume_imports WHERE id = $1',
        [importId],
      )
    ).rows[0];
  const views = (importId: string) =>
    count(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'resume.source_view' AND target_id = $1",
      [importId],
    );
  const source = (user: string, factId: string) =>
    call(user, 'GET', `/v1/experience/facts/${factId}/source`);

  it('shows staged text read-only to the owner, audits every view and 404s anyone else', async () => {
    const { factId, importId } = await seedStaged(A);
    expect((await source(B, factId)).statusCode).toBe(404);
    const opens = () =>
      kms.calls.filter((c) => c.op === 'decrypt' && c.context['import_id'] === importId).length;
    for (const n of [1, 2]) {
      const res = await source(A, factId);
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({
        status: 'available',
        importId,
        before: RESUME.slice(0, RESUME.indexOf(QUOTE)),
        quote: QUOTE,
        after: '\n',
      });
      expect(await views(importId)).toBe(n);
      expect(opens()).toBe(n);
    }
    // Never re-wrapped under the user's DEK: the text stays staged until the purge.
    expect((await staging(importId))?.wrapped).not.toBeNull();
  });

  it('answers expired, not 404, once the 24 hours are over or the text is purged', async () => {
    const late = await seedStaged(A, '25 hours');
    expect((await source(A, late.factId)).json()).toEqual({
      status: 'expired',
      importId: late.importId,
    });
    expect(await views(late.importId)).toBe(0);

    const purged = await seedStaged(A);
    await tdb.pool.query(
      'UPDATE resume_imports SET enc_extracted_text = NULL, wrapped_key = NULL, staged_at = NULL WHERE id = $1',
      [purged.importId],
    );
    const res = await source(A, purged.factId);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ status: 'expired', importId: purged.importId });
    expect((await source(B, purged.factId)).statusCode).toBe(404);
  });

  it('text under the user DEK (before the amendment) is never shown long-term', async () => {
    const { factId, importId } = await seedImport(A);
    expect((await source(A, factId)).json()).toEqual({ status: 'expired', importId });
  });

  it('edits a fact: text marks it user-edited, verify and never-use toggle; others get 404', async () => {
    const { factId } = await seedImport(A);
    let res = await call(A, 'PATCH', `/v1/experience/facts/${factId}`, {
      text: 'Cut p95 latency 45% by rewriting the cache layer',
      verified: true,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ userEdited: true, verified: true, isNew: false });
    res = await call(A, 'PATCH', `/v1/experience/facts/${factId}`, {
      neverUse: true,
      verified: false,
    });
    expect(res.json()).toMatchObject({ neverUse: true, verified: false });
    const row = await tdb.pool.query<{ text_hash: string }>(
      'SELECT text_hash FROM experience_facts WHERE id = $1',
      [factId],
    );
    expect(row.rows[0]?.text_hash).toMatch(/^[a-f0-9]{64}$/u);
    expect((await call(A, 'PATCH', `/v1/experience/facts/${factId}`, {})).statusCode).toBe(400);
    const theirs = await call(B, 'PATCH', `/v1/experience/facts/${factId}`, { neverUse: false });
    expect(theirs.statusCode).toBe(404);
    expect((await call(B, 'DELETE', `/v1/experience/facts/${factId}`)).statusCode).toBe(404);
  });

  it("refuses a manual fact under another user's item, and stores one under the caller's own", async () => {
    const theirs = await seedImport(B);
    const before = await count('SELECT count(*)::int AS n FROM experience_facts', []);
    const res = await call(A, 'POST', '/v1/experience/facts', {
      itemId: theirs.itemId,
      text: 'Led a team of 12',
    });
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json<{ error: { details?: unknown } }>().error.details).toEqual([
      { path: 'itemId', code: 'invalid_reference' },
    ]);
    expect(await count('SELECT count(*)::int AS n FROM experience_facts', [])).toBe(before);

    const mine = await seedImport(A);
    const ok = await call(A, 'POST', '/v1/experience/facts', {
      itemId: mine.itemId,
      text: 'Mentored four engineers',
      tools: ['Go'],
    });
    expect(ok.statusCode, ok.body).toBe(200);
    expect(ok.json()).toMatchObject({
      origin: 'user',
      verified: true,
      itemId: mine.itemId,
      tools: ['Go'],
    });
  });

  it('creates, edits and deletes items; an edit makes the item user-owned, delete takes its facts', async () => {
    const created = await call(A, 'POST', '/v1/experience/items', {
      title: 'Engineer',
      employer: 'Initech',
      start: { date: '2018-01-01', precision: 'month' },
    });
    expect(created.statusCode, created.body).toBe(200);
    expect(created.json()).toMatchObject({ origin: 'user', title: 'Engineer', facts: [] });

    const bad = await call(A, 'POST', '/v1/experience/items', {
      title: 'Engineer',
      start: { date: '2020-01-01', precision: 'year' },
      end: { date: '2019-01-01', precision: 'year' },
    });
    expect(bad.statusCode).toBe(400);

    const { itemId, factId } = await seedImport(A);
    await tdb.pool.query(
      "INSERT INTO projects (user_id, name, fact_ids) VALUES ($1, 'Cache', ARRAY[$2::uuid])",
      [A, factId],
    );
    const edited = await call(A, 'PATCH', `/v1/experience/items/${itemId}`, {
      title: 'Principal Engineer',
    });
    expect(edited.statusCode, edited.body).toBe(200);
    expect(edited.json()).toMatchObject({ origin: 'user', title: 'Principal Engineer' });
    expect(edited.json<{ facts: { id: string }[] }>().facts.map((f) => f.id)).toEqual([factId]);

    expect((await call(B, 'DELETE', `/v1/experience/items/${itemId}`)).statusCode).toBe(404);
    const del = await call(A, 'DELETE', `/v1/experience/items/${itemId}`);
    expect(del.statusCode, del.body).toBe(200);
    expect(
      await count('SELECT count(*)::int AS n FROM experience_facts WHERE id = $1', [factId]),
    ).toBe(0);
    const proj = await tdb.pool.query<{ fact_ids: string[] }>(
      "SELECT fact_ids FROM projects WHERE user_id = $1 AND name = 'Cache'",
      [A],
    );
    expect(proj.rows[0]?.fact_ids).toEqual([]);
  });
});
