/** T-412 review data on real Postgres: what the route returns, who may see it, and what never leaves. */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { UserKey } from '@autopilot/crypto';
import {
  claimMailAddress,
  encryptField,
  mailAddressRef,
  saveApplicationDraft,
  type DataAccess,
} from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplicationsService } from './service';

const TERMS = JSON.stringify({
  v: 1,
  source: 'test',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});

describe.skipIf(DATABASE_URL === undefined)('T-412 application review', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let app = '';
  let fact1 = '';
  /** The key service is asked only for an address that is sealed; every such call is counted. */
  let keyCalls = 0;
  const keyOf = (id: string) => new UserKey(id, 1, Buffer.alloc(32, 7));
  const svc = createApplicationsService(undefined, {
    db: { withUserTx: (u, fn) => data.withUserTx(u, fn), ping: () => Promise.resolve() },
    keys: { get: (id) => Promise.resolve(((keyCalls += 1), keyOf(id))) },
  });
  const one = async (text: string, values: unknown[] = []): Promise<string> =>
    (await tdb.pool.query<{ id: string }>(text, values)).rows[0]?.id ?? '';

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    const role = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1,'Engineer','Acme','2021-03-01',true) RETURNING id",
      [a],
    );
    fact1 = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1,$2,'Moved orders to PostgreSQL',now()) RETURNING id",
      [a, role],
    );
    await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1,$2,'Not cited here',now()) RETURNING id",
      [a, role],
    );
    const company = await one("INSERT INTO companies (name) VALUES ('Example Co') RETURNING id");
    const job = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Backend Engineer',$1,$2::jsonb,'rv1') RETURNING id",
      [company, TERMS],
    );
    await tdb.pool.query(
      `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
       VALUES ('rv1', 1, $1::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
      [JSON.stringify([{ text: 'PostgreSQL', kind: 'skill', required: true, years: null }])],
    );
    app = await one(
      "INSERT INTO applications (user_id, job_id, state, lane, ats) VALUES ($1,$2,'queued','one_tap','greenhouse') RETURNING id",
      [a, job],
    );
    await data.withUserTx(a, async (tx) => {
      await saveApplicationDraft(tx, {
        trace: testTraceOrigin(),
        userId: a,
        applicationId: app,
        citedFactIds: [],
        resume: {
          summary: null,
          sections: [
            {
              roleId: role,
              header: {
                title: 'Engineer',
                employer: 'Acme',
                startDate: '2021-03-01',
                endDate: null,
                isCurrent: true,
              },
              bullets: [{ text: 'Moved orders to PostgreSQL.', factIds: [fact1] }],
            },
          ],
          skills: ['PostgreSQL'],
        },
        fieldLabels: {
          sig_name: 'Full name',
          sig_vet: 'Veteran status',
          sig_new: 'Why us?',
          sig_crim: 'Criminal history',
          sig_mystery: 'Something new',
        },
      });
    });
    await tdb.pool.query(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('criminal_history', 1, 'Criminal history', 'high', 'S3', 'text'), ('full_name', 1, 'Full name', 'low', NULL, 'text'), ('veteran_status', 1, 'Veteran', 'high', 'S3', 'text')",
    );
    for (const [sig, intent, decision, status, ref, value] of [
      ['sig_name', 'full_name', 'stored', 'ready', 'account:full_name', null],
      ['sig_vet', 'veteran_status', 'derive', 'ready', null, 'I am a protected veteran'],
      ['sig_new', null, 'needs_you', 'needs_you', null, null],
      ['sig_crim', 'criminal_history', 'derive', 'ready', null, 'CONVICTION-TEXT'],
      ['sig_mystery', 'brand_new_intent', 'derive', 'ready', null, 'MYSTERY-TEXT'],
    ] as const) {
      await tdb.pool.query(
        `INSERT INTO application_answers (user_id, application_id, field_signature, intent_key, decision, status, answer_ref, value)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [a, app, sig, intent, decision, status, ref, value],
      );
    }
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('returns the posting, the resume, only the cited facts and every answer with its source', async () => {
    const r = await svc.openReview(a, app);
    expect(r?.posting).toEqual({
      title: 'Backend Engineer',
      company: 'Example Co',
      requirements: ['PostgreSQL'],
    });
    expect(r?.resume.sections[0]?.bullets[0]?.factIds).toEqual([fact1]);
    expect(r?.context.facts.map((f) => f.id)).toEqual([fact1]);
    expect(r?.coverLetter).toBeNull();
    // T-982: no form is saved for this job, so nothing is claimed about a place for a letter.
    expect(r?.noCoverPlace).toBe(false);
    expect(r?.answers.map((x) => [x.fieldLabel, x.source])).toEqual([
      ['Full name', 'bank'],
      ['Veteran status', 'derived'],
      ['Why us?', 'needs_you'],
      ['Criminal history', 'derived'],
      ['Something new', 'derived'],
    ]);
  });

  it('T-982: says there is no place for a letter only when a readable form has none', async () => {
    const field = (key: string, label: string, family: string) => ({
      key,
      signature: `s:${key}`,
      label,
      family,
      answerType: family === 'file' ? 'file' : 'text',
      options: [],
      required: false,
      section: 'standard',
      sensitivity: 'S1',
    });
    const jobOf = async (fields: unknown[], sig: string): Promise<string> => {
      const form = await one(
        "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', $1, $2::jsonb, 'api', 1) RETURNING id",
        [sig, JSON.stringify({ version: 1, ats: 'greenhouse', source: 'api', fields })],
      );
      return form;
    };
    const original = (
      await tdb.pool.query<{ form_schema_id: string | null; job_id: string }>(
        'SELECT j.form_schema_id, j.id AS job_id FROM applications a JOIN jobs j ON j.id = a.job_id WHERE a.id = $1',
        [app],
      )
    ).rows[0];
    const setForm = (form: string | null) =>
      tdb.pool.query('UPDATE jobs SET form_schema_id = $2 WHERE id = $1', [original?.job_id, form]);
    try {
      await setForm(await jobOf([field('first_name', 'First name', 'text')], 'nop'));
      expect((await svc.openReview(a, app))?.noCoverPlace).toBe(true);
      await setForm(await jobOf([field('cover_letter', 'Cover Letter', 'file')], 'yep'));
      expect((await svc.openReview(a, app))?.noCoverPlace).toBe(false);
    } finally {
      await setForm(original?.form_schema_id ?? null);
    }
  });

  it('never returns the value of a sensitive answer or of one that needs the user', async () => {
    const r = await svc.openReview(a, app);
    const vet = r?.answers.find((x) => x.fieldLabel === 'Veteran status');
    expect(vet).toMatchObject({ sensitive: true, value: null });
    expect(JSON.stringify(r)).not.toContain('protected veteran');
    // S3 by the catalog but not self-ID, and an intent the catalog does not know: both fail closed.
    expect(r?.answers.find((x) => x.fieldLabel === 'Criminal history')).toMatchObject({
      sensitive: true,
      value: null,
    });
    expect(r?.answers.find((x) => x.fieldLabel === 'Something new')).toMatchObject({
      sensitive: true,
      value: null,
    });
    expect(JSON.stringify(r)).not.toMatch(/CONVICTION-TEXT|MYSTERY-TEXT/);
    expect(r?.answers.find((x) => x.fieldLabel === 'Full name')?.sensitive).toBe(false);
    expect(r?.answers.find((x) => x.fieldLabel === 'Why us?')?.value).toBeNull();
  });

  it('shows the value behind a saved answer, and hides one that is encrypted or S3', async () => {
    const phone = await one(
      "INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES ('phone', 1, 'Phone', 'standard', 'S2', 'text') RETURNING id",
    );
    const crim = await one("SELECT id FROM question_intents WHERE key = 'criminal_history'");
    const saved = await one(
      "INSERT INTO answers (user_id, intent_id, value, source) VALUES ($1,$2,'555 0100','user') RETURNING id",
      [a, phone],
    );
    const secret = await one(
      "INSERT INTO answers (user_id, intent_id, enc_value, source) VALUES ($1,$2,'\\x01','user') RETURNING id",
      [a, crim],
    );
    const file = await one(
      "INSERT INTO files (user_id, purpose, original_filename, mime_sniffed, size_bytes, scan_status, object_key, sha256) VALUES ($1,'resume','cv.pdf','application/pdf',10,'clean','k1','x') RETURNING id",
      [a],
    );
    const refs = [
      ['z_email', 'phone', 'account:email'],
      ['z_phone', 'phone', `answer:${saved}`],
      ['z_file', 'phone', `file:${file}`],
      ['z_secret', 'phone', `answer:${secret}`],
    ] as const;
    for (const [sig, intent, ref] of refs)
      await tdb.pool.query(
        `INSERT INTO application_answers (user_id, application_id, field_signature, intent_key, decision, status, answer_ref)
         VALUES ($1,$2,$3,$4,'stored','ready',$5)`,
        [a, app, sig, intent, ref],
      );
    const r = await svc.openReview(a, app);
    expect(r?.answers.slice(-4).map((x) => [x.source, x.value, x.sensitive])).toEqual([
      ['bank', 'a@example.test', false],
      ['bank', '555 0100', false],
      ['bank', 'cv.pdf', false],
      ['bank', null, true],
    ]);
  });

  it('T-1014: shows which address goes on the form, opened for its owner only', async () => {
    const id = randomUUID();
    const address = 'jane.doe.k7m2q9xa@replies.example.test';
    const hash = 'ab'.repeat(32);
    await data.withUserTx(a, async (tx) => {
      const claimed = await claimMailAddress(tx, {
        id,
        userId: a,
        way: 'application',
        domain: 'replies.example.test',
        encAddress: encryptField(keyOf(a), mailAddressRef(a, id), address),
        addressHash: hash,
        mailboxHash: null,
      });
      expect(claimed).toBe(true);
    });
    expect(keyCalls).toBe(0);
    await tdb.pool.query(
      `UPDATE application_answers SET answer_ref = $2 WHERE application_id = $1 AND field_signature = 'z_email'`,
      [app, `mail_address:${id}`],
    );
    const review = await svc.openReview(a, app);
    const shown = review?.answers.filter((x) => x.value === address);
    // The approval covers a second address too, so the page has to name it.
    expect(review?.secondAddress).toBe(
      (await tdb.pool.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [a]))
        .rows[0]?.email,
    );
    expect(shown).toMatchObject([{ source: 'bank', sensitive: false }]);
    expect(keyCalls).toBe(1);
    // A closed address takes no mail, so the form may not carry it: the person is asked again.
    await tdb.pool.query(
      `UPDATE mail_addresses SET state = 'closed', closed_at = now() WHERE id = $1`,
      [id],
    );
    const closed = await svc.openReview(a, app);
    expect(JSON.stringify(closed)).not.toContain(address);
  });

  it('returns nothing for another user, and nothing before a draft exists', async () => {
    expect(await svc.openReview(b, app)).toBeNull();
    const bare = await one(
      "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1,'queued','one_tap','greenhouse') RETURNING id",
      [a],
    );
    expect(await svc.openReview(a, bare)).toBeNull();
  });

  it('refuses to save a draft for an application the user does not own', async () => {
    await expect(
      data.withUserTx(b, (tx) =>
        saveApplicationDraft(tx, {
          userId: b,
          applicationId: app,
          resume: {},
          citedFactIds: [],
          trace: testTraceOrigin(),
        }),
      ),
    ).rejects.toThrow('application not found');
  });
});
