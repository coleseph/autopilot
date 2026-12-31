/**
 * The queue of held employer jobs against real Postgres (T-968 part 4b, docs/design/T-968.md section
 * 5): what the page shows, who may decide, and what a decision writes. That a job let through is
 * checked once more and listed is tested with the worker (apps/workers employer-listing).
 */
import { randomUUID } from 'node:crypto';
import {
  createTestDatabase,
  seedStaffForTest,
  staffAuditsForTest,
  type TestDatabase,
} from '@autopilot/db/testing';
import { compileNativeForm } from '@autopilot/intents/employer';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createConsoleRig } from './__tests__/console-rig.js';

const QUESTION = 'How big was the cheque you took home before this?';
const ASK = 'Please send your salary history with your application.';

describe.skipIf(process.env['DATABASE_URL'] === undefined)('held employer jobs (T-968 4b)', () => {
  type Who = 'alice' | 'bob';
  let rig: Awaited<ReturnType<typeof createConsoleRig<Who, TestDatabase['pool']>>>;
  const org = randomUUID();
  const owner = randomUUID();

  interface Held {
    codes: string[];
    findings?: object[];
    description?: string;
    title?: string;
  }
  async function held({ codes, findings = [], description = 'Build things.', title }: Held) {
    const id = randomUUID();
    const form = compileNativeForm({
      libraryVersion: 1,
      selfId: false,
      questions: [
        { kind: 'custom', id: 'why', type: 'short_text', label: QUESTION, required: true },
      ],
    });
    const { pool } = rig.db;
    await pool.query(
      `INSERT INTO employer_jobs (id, org_id, title, description, created_by, pay_min, pay_max, pay_currency, pay_period)
         VALUES ($1, $2, $3, $4, $5, 100000, 120000, 'USD', 'year')`,
      [id, org, title ?? `Job ${id}`, description, owner],
    );
    const v = await pool.query<{ id: string }>(
      `INSERT INTO employer_form_versions (job_id, org_id, n, schema, content_hash, certifies, created_by)
         VALUES ($1, $2, 1, $3::jsonb, $4, $5, $6) RETURNING id`,
      [id, org, JSON.stringify(form.schema), form.contentHash, form.certifies, owner],
    );
    await pool.query(
      `UPDATE employer_jobs SET live_form_version_id = $2, status = 'held', hold_codes = $3, hold_findings = $4::jsonb WHERE id = $1`,
      [id, v.rows[0]?.id, codes, JSON.stringify(findings)],
    );
    return id;
  }
  const row = async (id: string) =>
    (
      await rig.db.pool.query<Record<string, unknown>>(
        'SELECT status, hold_codes, cleared_codes, cleared_revision, revision FROM employer_jobs WHERE id = $1',
        [id],
      )
    ).rows[0];
  const orgAudit = async (id: string) =>
    (
      await rig.db.pool.query<{ action: string }>(
        'SELECT action, employer_user_id FROM employer_audit_events WHERE subject_id = $1 ORDER BY created_at',
        [id],
      )
    ).rows;
  const decide = (
    who: Who,
    jobId: string,
    decision: string,
    reason: string,
    revision = 1,
    then?: object,
  ) => {
    const body = { jobId, revision, decision, reason };
    return rig.stepUp(who, '/job-checks/decide', body, { ...body, ...then });
  };

  beforeAll(async () => {
    rig = await createConsoleRig(
      await createTestDatabase(),
      { seedStaffForTest, staffAuditsForTest },
      { alice: 'support', bob: 'admin' },
    );
    const { pool } = rig.db;
    await pool.query('INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)', [
      owner,
      'held-owner',
      'owner@held.test',
    ]);
    await pool.query(
      `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, 'Held & Co', $2, 'verified')`,
      [org, owner],
    );
  });
  // Each test comes from its own address: ten key touches a minute are allowed from one.
  beforeEach(() => {
    rig.newAddress();
  });
  afterAll(async () => {
    await rig.close();
  });

  it('shows the question, the sentence and the scam signals each code was about, and no person', async () => {
    const id = await held({
      codes: ['near_blocked_question', 'description_asks_blocked', 'scam_score'],
      findings: [
        { code: 'near_blocked_question', rule: 'salary_history', field: 'why' },
        { code: 'description_asks_blocked', rule: 'salary_history' },
        { code: 'scam_score', rule: 'payment_request' },
      ],
      description: `We build <b>bridges</b>.\n${ASK}`,
    });
    const page = await rig.call('bob', 'GET', '/job-checks');
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(`data-job="${id}"`);
    expect(page.body).toContain(QUESTION);
    expect(page.body).toContain(`<td>${ASK}</td>`);
    expect(page.body).toContain('payment_request');
    expect(page.body).toContain('Held &amp; Co');
    expect(page.body).toContain('&lt;b&gt;bridges');
    expect(page.body).not.toContain('owner@held.test');
    expect(page.body).not.toContain(owner);
    expect((await rig.call('bob', 'GET', '/')).body).toContain('/job-checks');
  });

  it('only an admin sees the queue or decides, and only with a key touch for this very decision', async () => {
    const id = await held({ codes: ['scam_score'] });
    const other = await held({ codes: ['scam_score'] });
    expect((await rig.call('alice', 'GET', '/job-checks')).statusCode).toBe(403);
    expect((await rig.call('alice', 'GET', '/')).body).not.toContain('/job-checks');
    expect((await decide('alice', id, 'clear', 'not_a_scam')).statusCode).toBe(403);
    for (const then of [
      { jobId: other },
      { revision: 2 },
      { decision: 'send_back', reason: 'looks_like_a_scam' },
      { reason: 'company_confirmed' },
    ])
      expect((await decide('bob', id, 'clear', 'not_a_scam', 1, then)).statusCode).toBe(400);
    expect((await decide('bob', id, 'clear', 'looks_like_a_scam')).statusCode).toBe(400);
    const csrf = await rig.csrfOf('bob');
    const untouched = await rig.call('bob', 'POST', '/job-checks/decide/verify', {
      json: { jobId: id, revision: 1, decision: 'clear', reason: 'not_a_scam', response: {} },
      csrf,
    });
    expect(untouched.statusCode).toBe(400);
    expect((await row(id))?.['status']).toBe('held');
    expect(await rig.audit('employer_job.clear')).toEqual([]);
  });

  it('T-968 AC 5: letting a job through sends it back to the checks for this revision only, audited twice', async () => {
    const id = await held({ codes: ['near_blocked_question', 'scam_score'] });
    expect((await decide('bob', id, 'clear', 'question_is_fine')).statusCode).toBe(200);
    expect(await row(id)).toEqual({
      status: 'checking',
      hold_codes: [],
      cleared_codes: ['near_blocked_question', 'scam_score'],
      cleared_revision: 1,
      revision: 1,
    });
    expect(await orgAudit(id)).toEqual([{ action: 'job.staff_cleared', employer_user_id: null }]);
    const [staff] = await rig.audit('employer_job.clear');
    expect(staff?.staff_user_id).toBe(rig.ids.bob);
    expect(staff?.detail).toBe(
      `job=${id} revision=1 reason=question_is_fine codes=near_blocked_question,scam_score`,
    );
    expect(staff?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    // Decided once: a second tab changes nothing.
    expect((await decide('bob', id, 'send_back', 'refused_question')).statusCode).toBe(409);
    expect((await row(id))?.['status']).toBe('checking');
  });

  it('T-968 AC 2: a refused question cannot be let through, on the page or by the function', async () => {
    for (const code of ['blocked_question', 'flag_without_reason', 'form_mismatch']) {
      const id = await held({ codes: ['scam_score', code] });
      const page = (await rig.call('bob', 'GET', '/job-checks')).body;
      const forms = [
        ...page.matchAll(new RegExp(`data-job="${id}"[^>]*data-decision="(\\w+)"`, 'g')),
      ];
      expect(forms.map((m) => m[1])).toEqual(['send_back']);
      expect((await decide('bob', id, 'clear', 'question_is_fine')).statusCode).toBe(403);
      expect((await row(id))?.['status']).toBe('held');
      expect((await decide('bob', id, 'send_back', 'refused_question')).statusCode).toBe(200);
    }
  });

  it('sending back makes a draft that still names its codes; an edit in between is stale', async () => {
    const id = await held({ codes: ['description_asks_blocked'] });
    await rig.db.pool.query(`UPDATE employer_jobs SET description = 'New text' WHERE id = $1`, [
      id,
    ]);
    expect((await decide('bob', id, 'send_back', 'text_needs_change')).statusCode).toBe(409);
    expect((await decide('bob', id, 'send_back', 'text_needs_change', 2)).statusCode).toBe(200);
    expect(await row(id)).toMatchObject({
      status: 'draft',
      hold_codes: ['description_asks_blocked'],
      cleared_codes: [],
    });
    expect((await orgAudit(id)).map((a) => a.action)).toEqual(['job.staff_sent_back']);
  });
});
