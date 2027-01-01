/**
 * T-604 part 9a: what the outreach agent reads. Prospects only for jobs with user intent (an
 * application not withdrawn, or a resolved saved link), the best match per job, requirements from
 * the latest enrichment, the user's own unsuppressed contacts, contacts by hash, the sender, and
 * RLS isolation between users.
 */
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Database } from './client.js';
import {
  addUserContact,
  contactEmailHash,
  persistCandidates,
  type ContactInput,
} from './contacts.js';
import {
  loadBannedPhrases,
  loadContactsByHash,
  loadProspectRows,
  loadSenderRow,
  loadUserContactsAt,
} from './outreach-inputs.js';
import { OUTREACH_CRAWL_COOLDOWN_MS, recordOutreachCrawl } from './outreach-crawls.js';
import { withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  seedApplication,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

const KEY = Buffer.from('k'.repeat(32));
const NOW = new Date();
const SINCE = { crawledSince: new Date(NOW.getTime() - OUTREACH_CRAWL_COOLDOWN_MS) };

describe.skipIf(DATABASE_URL === undefined)('T-604 outreach inputs', () => {
  let tdb: TestDatabase;
  let db: Database;
  const a = randomUUID();
  const b = randomUUID();
  let company = '';
  let applied = '';
  let saved = '';
  let withdrawn = '';
  let noIntent = '';

  const one = async (q: string, p: unknown[] = []) =>
    (await tdb.pool.query<{ id: string }>(q, p)).rows[0]?.id as string;
  const job = (title: string, hash: string, closed = false) =>
    one(
      `INSERT INTO jobs (title, company_id, terms_flags, content_hash, closed_at)
       VALUES ($1, $2, $3::jsonb, $4, ${closed ? 'now()' : 'NULL'}) RETURNING id`,
      [title, company, JSON.stringify(TEST_TERMS_FLAGS), hash],
    );
  const match = (user: string, jobId: string, score: number, status = 'scored') =>
    tdb.pool.query(
      'INSERT INTO matches (user_id, job_id, score, policy_version, status) VALUES ($1, $2, $3, $4, $5)',
      [user, jobId, score, 'p1', status],
    );
  const application = async (user: string, jobId: string, state: string) => {
    const id = await seedApplication(tdb.pool, { userId: user, state, lane: 'one_tap' });
    await tdb.pool.query('UPDATE applications SET job_id = $2 WHERE id = $1', [id, jobId]);
  };
  const contact = (i: number, over: Partial<ContactInput> = {}): ContactInput => {
    const email = `p${String(i)}@acme.example`;
    return {
      companyId: company,
      jobId: null,
      name: `Person ${String(i)}`,
      roleTitle: 'Engineering Manager',
      email,
      emailHash: contactEmailHash(KEY, email),
      roleBucket: 'hiring_manager',
      source: 'company_page',
      sourceUrl: 'https://acme.example/team',
      ...over,
    };
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    await tdb.pool.query(
      `INSERT INTO users (id, workos_user_id, email, display_name, legal_name)
       VALUES ($1, 'wos_a', 'a@example.test', NULL, 'Ada Lovelace'),
              ($2, 'wos_b', 'b@example.test', 'Bee', NULL)`,
      [a, b],
    );
    company = await one(
      "INSERT INTO companies (name, domain) VALUES ('Acme', 'acme.example') RETURNING id",
    );
    applied = await job('Backend Engineer', 'h-applied');
    await tdb.pool.query("UPDATE jobs SET posted_at = now() - interval '2 days' WHERE id = $1", [
      applied,
    ]);
    saved = await job('Platform Engineer', 'h-saved', true);
    withdrawn = await job('Data Engineer', 'h-withdrawn');
    noIntent = await job('Frontend Engineer', 'h-none');
    for (const [v, text] of [
      [1, 'Old term'],
      [2, 'Kafka'],
    ] as const) {
      await tdb.pool.query(
        `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
         VALUES ('h-applied', $1, $2::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
        [v, JSON.stringify([{ text, kind: 'skill', required: true, years: null }])],
      );
    }
    // Two profiles matched the applied job; the scored one with the better score wins.
    await match(a, applied, 60);
    await match(a, applied, 80);
    await match(a, applied, 95, 'knocked_out');
    await match(a, saved, 70);
    await match(a, withdrawn, 90);
    await match(a, noIntent, 99);
    await match(b, applied, 50);
    await application(a, applied, 'submitted');
    await application(a, withdrawn, 'withdrawn');
    await tdb.pool.query(
      "INSERT INTO saved_links (user_id, url, resolved_job_id, resolution_status) VALUES ($1, 'https://x.example/j', $2, 'resolved')",
      [a, saved],
    );
  });
  afterAll(async () => {
    await tdb.drop();
  });

  it('reads only jobs with user intent, best scored match per job, latest requirements', async () => {
    const rows = await withUserTx(db, a, (tx) => loadProspectRows(tx, a, SINCE));
    expect(rows.map((r) => r.jobId)).toEqual([applied, saved]);
    expect(rows[0]).toMatchObject({
      companyId: company,
      companyName: 'Acme',
      companyDomain: 'acme.example',
      title: 'Backend Engineer',
      requirements: ['Kafka'],
      matchStatus: 'scored',
      fit: 80,
      isOpen: true,
      userIntent: true,
      hasUserContact: false,
      crawledRecently: false,
    });
    expect(rows[0]?.postedAt).toBeInstanceOf(Date);
    expect(rows[1]).toMatchObject({ requirements: [], isOpen: false, postedAt: null });
  });

  it('T-894 AC 3: a job on a board nobody confirmed is never a prospect, and is again once confirmed', async () => {
    const board = await one(
      "INSERT INTO company_boards (company_id, ats, slug) VALUES ($1, 'greenhouse', 'typed-page') RETURNING id",
      [company],
    );
    await tdb.pool.query('UPDATE jobs SET board_id = $2 WHERE id = $1', [applied, board]);
    const ids = async () =>
      (await withUserTx(db, a, (tx) => loadProspectRows(tx, a, SINCE))).map((r) => r.jobId);
    expect(await ids()).toEqual([saved]);
    await tdb.pool.query("UPDATE company_boards SET confirmed_via = 'import' WHERE id = $1", [
      board,
    ]);
    expect(await ids()).toEqual([applied, saved]);
    await tdb.pool.query('UPDATE jobs SET board_id = NULL WHERE id = $1', [applied]);
  });

  it('isolates users: b sees only its own intent (none)', async () => {
    expect(await withUserTx(db, b, (tx) => loadProspectRows(tx, b, SINCE))).toEqual([]);
  });

  it('returns the user’s own unsuppressed contacts and flags hasUserContact', async () => {
    await withUserTx(db, a, async (tx) => {
      const mine = contact(1, { source: 'user', sourceUrl: null, roleBucket: null, name: '' });
      expect(await addUserContact(tx, a, mine)).toBe('added');
      await persistCandidates(tx, a, [contact(2)]);
    });
    const [rows, contacts, other] = await Promise.all([
      withUserTx(db, a, (tx) => loadProspectRows(tx, a, SINCE)),
      withUserTx(db, a, (tx) => loadUserContactsAt(tx, a, company)),
      withUserTx(db, b, (tx) => loadUserContactsAt(tx, b, company)),
    ]);
    expect(rows.every((r) => r.hasUserContact)).toBe(true);
    expect(contacts).toEqual([
      expect.objectContaining({ name: null, email: 'p1@acme.example', bucket: 'role_address' }),
    ]);
    expect(other).toEqual([]);
    // Added from a job page: the contact names the job, not the company (contacts.add).
    await withUserTx(db, a, (tx) =>
      addUserContact(
        tx,
        a,
        contact(3, { source: 'user', sourceUrl: null, companyId: null, jobId: noIntent }),
      ),
    );
    const viaJob = await withUserTx(db, a, (tx) => loadUserContactsAt(tx, a, company));
    expect(viaJob.map((c) => c.email)).toEqual(['p1@acme.example', 'p3@acme.example']);
    await tdb.pool.query('UPDATE contacts SET suppressed = true WHERE user_id = $1', [a]);
    expect(await withUserTx(db, a, (tx) => loadUserContactsAt(tx, a, company))).toEqual([]);
    await tdb.pool.query('UPDATE contacts SET suppressed = false WHERE user_id = $1', [a]);
  });

  it('finds stored contacts by address hash, for this user only', async () => {
    const h = contactEmailHash(KEY, 'p2@acme.example');
    const mine = await withUserTx(db, a, (tx) => loadContactsByHash(tx, a, [h]));
    expect(mine).toEqual([
      expect.objectContaining({
        name: 'Person 2',
        roleTitle: 'Engineering Manager',
        bucket: 'hiring_manager',
      }),
    ]);
    expect(await withUserTx(db, b, (tx) => loadContactsByHash(tx, b, [h]))).toEqual([]);
    expect(await withUserTx(db, a, (tx) => loadContactsByHash(tx, a, []))).toEqual([]);
  });

  it('reads the sender name, display name first', async () => {
    expect(await withUserTx(db, a, (tx) => loadSenderRow(tx, a))).toEqual({
      displayName: 'Ada Lovelace',
      email: 'a@example.test',
    });
    expect(await withUserTx(db, b, (tx) => loadSenderRow(tx, b))).toEqual({
      displayName: 'Bee',
      email: 'b@example.test',
    });
    expect(await withUserTx(db, b, (tx) => loadSenderRow(tx, a))).toBeNull();
  });

  it('reads the user’s banned phrases, empty when there is no voice profile', async () => {
    await tdb.pool.query(
      "INSERT INTO voice_profile (user_id, style_features, banned_phrases) VALUES ($1, NULL, ARRAY['rockstar'])",
      [a],
    );
    expect(await withUserTx(db, a, (tx) => loadBannedPhrases(tx, a))).toEqual(['rockstar']);
    expect(await withUserTx(db, b, (tx) => loadBannedPhrases(tx, b))).toEqual([]);
    expect(await withUserTx(db, b, (tx) => loadBannedPhrases(tx, a))).toEqual([]);
  });

  it('flags a company crawled for this user since the cutoff, and only for that user (9d)', async () => {
    const crawl = (at: Date, pagesRead = 4) =>
      withUserTx(db, a, (tx) =>
        recordOutreachCrawl(tx, a, { companyId: company, crawledAt: at, pagesRead, found: 0 }),
      );
    const flags = async (user: string) =>
      (await withUserTx(db, user, (tx) => loadProspectRows(tx, user, SINCE))).map(
        (r) => r.crawledRecently,
      );
    // Eight days ago: outside the cooldown.
    await crawl(new Date(NOW.getTime() - OUTREACH_CRAWL_COOLDOWN_MS - 86_400_000));
    expect(await flags(a)).toEqual([false, false]);
    // A crawl that found nothing still counts; the row is updated in place.
    await crawl(new Date(NOW.getTime() - 60_000));
    expect(await flags(a)).toEqual([true, true]);
    const rows = await tdb.pool.query<{ n: string; found: number }>(
      'SELECT count(*) AS n, max(found) AS found FROM outreach_crawls WHERE user_id = $1',
      [a],
    );
    expect(rows.rows[0]).toEqual({ n: '1', found: 0 });
    // b sees neither a's crawl row nor a flag from it, and cannot write a row for a.
    await match(b, applied, 50);
    await application(b, applied, 'submitted');
    expect(await flags(b)).toEqual([false]);
    expect(
      await withUserTx(
        db,
        b,
        async (tx) => (await tx.execute(sql`SELECT id FROM outreach_crawls`)).rows.length,
      ),
    ).toBe(0);
    await expect(
      withUserTx(db, b, (tx) =>
        recordOutreachCrawl(tx, a, { companyId: company, crawledAt: NOW, pagesRead: 1, found: 0 }),
      ),
    ).rejects.toThrow();
  });

  it('refuses a crawl row that read no page', async () => {
    await expect(
      withUserTx(db, a, (tx) =>
        recordOutreachCrawl(tx, a, { companyId: company, crawledAt: NOW, pagesRead: 0, found: 0 }),
      ),
    ).rejects.toThrow();
  });
});
