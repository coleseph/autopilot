/**
 * T-728: the core journey on the real processes, on loopback only (docs/design/T-728.md section 3).
 * Run with `pnpm test:system` against a Postgres in DATABASE_URL (a fresh database is created).
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startFixtureServer, type FixtureServer } from '../../fixtures/ats/src/index.js';
import { openDevObjectDir } from '../../packages/files/src/index.js';
import {
  startSystemFixtures,
  type BoardVendor,
  type SystemFixtures,
} from '../../fixtures/system/src/index.js';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { runMigrate } from '../../apps/api/src/migrate-main.js';
import { createTestDatabase, type TestDatabase } from '../../packages/db/src/__tests__/db.js';
import { importTitleCatalog } from '../../packages/db/src/seed/titles/import.js';
import { makePdf, RESUME_LINES } from '../../apps/workers/src/resume/sandbox/__tests__/fixtures.js';
import { API, grantAi, newTrace, signIn, traced, WEB, type Api } from './session.js';
import { egressSummary, s3LogFindings } from './steps/checks.js';
import { closeJobByRemovingPosting, type ClosureDb } from './steps/closure.js';
import {
  confirmationMovesApplication,
  connectGmail,
  triageEmail,
  type OutcomeDb,
} from './steps/gmail.js';
import { startSystemStack, type SystemStack } from './stack.js';
import {
  FIXTURE_BOARD,
  FIXTURE_VARIANT,
  fixtureJobId,
  launchExtension,
  openAndWaitForFill,
  pairExtension,
  pressSubmit,
  signInExtension,
  unpackedExtensionId,
  type ExtensionBrowser,
} from './steps/extension.js';
import { findByTrace, traceGaps, type TraceDb } from './steps/trace.js';
import { step, timings, waitFor } from './wait.js';

const BASE = process.env['DATABASE_URL'];
// Locally the journey skips without a database; in CI a missing DATABASE_URL is a broken job.
if (BASE === undefined && process.env['CI'] === 'true')
  throw new Error('DATABASE_URL is unset in CI: the system journey would be skipped');
const run = describe.runIf(BASE !== undefined);

/** T-805 AC 2's reads (raw SQL stays in this file: semgrep sql-raw-outside-db). */
function traceDb(db: pg.Pool): TraceDb {
  return {
    events: async (t) =>
      (
        await db.query<{ event: string }>(
          'SELECT event FROM application_events WHERE trace_id = $1',
          [t],
        )
      ).rows.map((r) => r.event),
    audit: async (t) =>
      (
        await db.query<{ action: string }>('SELECT action FROM audit_events WHERE trace_id = $1', [
          t,
        ])
      ).rows.map((r) => r.action),
    outbox: async (t) =>
      (
        await db.query<{ topic: string; key: string }>(
          'SELECT topic, idempotency_key AS key FROM outbox WHERE trace_id = $1',
          [t],
        )
      ).rows,
    workflows: async (keys) =>
      (
        await db.query<{ id: string }>(
          'SELECT workflow_uuid AS id FROM dbos.workflow_status WHERE workflow_uuid = ANY($1)',
          [keys],
        )
      ).rows.map((r) => r.id),
    steps: async (keys) =>
      (
        await db.query<{ id: string }>(
          'SELECT DISTINCT workflow_uuid AS id FROM dbos.operation_outputs WHERE workflow_uuid = ANY($1)',
          [keys],
        )
      ).rows.map((r) => r.id),
    llmCalls: async (t) =>
      (
        await db.query<{ n: number }>(
          'SELECT count(*)::int AS n FROM llm_calls WHERE trace_id = $1',
          [t],
        )
      ).rows[0]?.n ?? 0,
  };
}

/** Raw SQL seams for step 8 (semgrep allows SQL only in this file). */
/** Step 7b's reads (raw SQL stays in this file: semgrep sql-raw-outside-db). */
function outcomeDb(db: pg.Pool): OutcomeDb {
  return {
    pool: db,
    application: async (id) => {
      const r = await db.query<{ state: string; company: string; ats: string }>(
        `SELECT a.state, coalesce(c.normalized_name, lower(c.name)) AS company, a.ats
           FROM applications a JOIN jobs j ON j.id = a.job_id JOIN companies c ON c.id = j.company_id
          WHERE a.id = $1`,
        [id],
      );
      const row = r.rows[0];
      if (row === undefined) throw new Error('the application has no job with a company');
      return row;
    },
    makeMailboxDue: async () => {
      await db.query("UPDATE gmail_connections SET last_sync_at = NULL WHERE status = 'active'");
    },
    notice: async (applicationId, emailEventId) => {
      const r = await db.query<{ to_state: string }>(
        `SELECT payload->>'toState' AS to_state FROM outbox
          WHERE topic = 'notify.status_change' AND payload->>'applicationId' = $1
            AND payload->>'emailEventId' = $2`,
        [applicationId, emailEventId],
      );
      const row = r.rows[0];
      return row === undefined ? null : { toState: row.to_state };
    },
  };
}

function closureDb(db: pg.Pool): ClosureDb {
  return {
    pool: db,
    makeBoardDue: async (id) => {
      await db.query('UPDATE company_boards SET due_at = now() WHERE id = $1', [id]);
    },
    backdateAbsence: async (id, hours) => {
      await db.query(
        `UPDATE jobs SET first_missing_at = first_missing_at - make_interval(hours => $2::int)
           - interval '1 minute' WHERE id = $1`,
        [id, hours],
      );
    },
    job: async (id) => {
      const r = await db.query<{ missing: number; closed: boolean }>(
        'SELECT missing_count AS missing, closed_at IS NOT NULL AS closed FROM jobs WHERE id = $1',
        [id],
      );
      return { missingCount: r.rows[0]?.missing ?? 0, closed: r.rows[0]?.closed ?? false };
    },
    application: async (id) => {
      const r = await db.query<{ state: string; reason: string | null }>(
        `SELECT a.state, (SELECT e.reason FROM application_events e WHERE e.application_id = a.id
                           ORDER BY e.created_at DESC LIMIT 1) AS reason
           FROM applications a WHERE a.id = $1`,
        [id],
      );
      return { state: r.rows[0]?.state ?? 'missing', reason: r.rows[0]?.reason ?? null };
    },
  };
}

/** A Greenhouse Job Board API question, as both fixture servers write it. */
type FixtureQuestion = {
  readonly label: string;
  readonly required: boolean;
  readonly fields: readonly {
    readonly name: string;
    readonly type: string;
    readonly values?: readonly { readonly label: string; readonly value: number | string }[];
  }[];
};

function never(): never {
  throw new Error('earlier steps did not run');
}

run('core journey (T-728)', () => {
  // Undefined when beforeAll fails part way; afterAll cleans up what exists.
  let fixtures: SystemFixtures | undefined;
  // The fixture ATS (fixtures/ats): the hosted form the extension fills and the user submits.
  let ats: FixtureServer | undefined;
  let browser: ExtensionBrowser | undefined;
  let stack: SystemStack | undefined;
  let pool: pg.Pool | undefined;
  let tdb: TestDatabase | undefined;
  let api: Api;
  let objectDir: string | undefined;
  let extDir: string | undefined;
  const ctx: {
    profileId?: string;
    importId?: string;
    matchId?: string;
    applicationId?: string;
    draftVersion?: number;
    coverPending?: boolean;
    approved?: boolean;
    /** T-805 AC 2: the traces the journey sent with the accept and approve calls. */
    acceptTrace?: ReturnType<typeof newTrace>;
    approveTrace?: ReturnType<typeof newTrace>;
  } = {};

  beforeAll(async () => {
    // A fresh database, migrated by the deploy's own migrate entry (drizzle, then the DBOS schema
    // granted to autopilot_worker), as the admin login the migrate task uses. The services then
    // connect only through deployed-shaped logins (design section 5, review condition 1).
    tdb = await createTestDatabase({ migrate: false });
    const url = new URL(BASE ?? '');
    url.pathname = `/${tdb.name}`;
    const databaseUrl = url.href;
    const migrated: string[] = [];
    const code = await runMigrate({ DATABASE_URL: databaseUrl }, (l) => migrated.push(l));
    if (code !== 0) throw new Error(`migrate failed: ${migrated.join('; ')}`);
    pool = tdb.pool;
    await importTitleCatalog(pool, []);
    const logins = {
      api: await tdb.loginUrl('app'),
      general: await tdb.loginUrl('worker'),
      privacy: await tdb.loginUrl('privacy'),
      gmail: await tdb.loginUrl('gmail'),
    };
    objectDir = mkdtempSync(join(tmpdir(), 'system-objects-'));
    fixtures = await startSystemFixtures({
      objectDir: await openDevObjectDir(objectDir, 'http://127.0.0.1:0'),
    });
    ats = await startFixtureServer();
    // The API allows the extension's origin, so the unpacked id is fixed by its directory up front.
    extDir = mkdtempSync(join(tmpdir(), 'system-ext-'));
    stack = await startSystemStack({
      databaseUrl,
      logins,
      fixtureOrigin: fixtures.origin,
      objectDir,
      extraEnv: { api: { EXTENSION_ORIGIN: `chrome-extension://${unpackedExtensionId(extDir)}` } },
    });
    // The Question Intent Library comes from the general worker's scheduled seed job (#496), not
    // from the harness: without it even first name and email are `unknown_question` items.
    const db = pool;
    await waitFor('intent catalog seeded by the worker', {
      pool: db,
      timeoutMs: 120_000,
      probe: async () => {
        const r = await db.query<{ n: number }>('SELECT count(*)::int AS n FROM question_intents');
        const n = r.rows[0]?.n ?? 0;
        return { done: n > 0, seen: `${String(n)} intents` };
      },
    });
  }, 420_000);

  afterEach((t) => {
    if (t.task.result?.state !== 'fail') return;
    if (fixtures !== undefined) {
      process.stdout.write(`[fixtures] misses ${JSON.stringify(fixtures.misses)}\n`);
      for (const r of fixtures.requests.slice(-20))
        process.stdout.write(`[fixtures] ${r.method} ${r.host}${r.path}\n`);
    }
    for (const [name, lines] of stack?.logs ?? [])
      for (const l of lines
        .filter((x) => /"level":"(error|warn)"|Error|refused/.test(x))
        .slice(-15))
        process.stdout.write(`[${name}] ${l}\n`);
  });

  afterAll(async () => {
    await browser?.close();
    await stack?.stop();
    await fixtures?.close();
    await ats?.close();
    if (extDir !== undefined) rmSync(extDir, { recursive: true, force: true });
    await tdb?.drop();
    if (objectDir !== undefined) rmSync(objectDir, { recursive: true, force: true });
    for (const t of timings) process.stdout.write(`[system] ${t.step}: ${String(t.ms)} ms\n`);
  }, 60_000);

  it('1. signs in and finishes onboarding', async () => {
    if (pool === undefined) throw new Error('setup did not run');
    ({ api } = await step('sign in', () => signIn({ grantAi: false })));
    // T-924 test 8: a new user is asked, and AI stays off until they answer. The journey answers
    // "Allow AI" at the consent step, before the resume import needs a model.
    const before = await api.auth.me({});
    expect(before.aiAllowed, 'AI is off before the user answers').toBe(false);
    expect(before.aiConsent.ask).toBe(true);
    await step('allow AI', () => grantAi(api));
    expect((await api.auth.me({})).aiAllowed, 'AI is on after Allow AI').toBe(true);
    const { rows } = await pool.query<{ id: string }>(
      `SELECT id FROM title_catalog WHERE lower(title) = 'software engineer' LIMIT 1`,
    );
    const titleId = rows[0]?.id;
    expect(titleId, 'the curated catalog has Software Engineer').toBeDefined();
    const profile = await api.profiles.create({
      // The scripted persona scores in the 60s against the fixture posting; a threshold below
      // that keeps the match in the queue rather than in `held`.
      body: { name: 'Engineering', titles: [{ titleId: titleId ?? '' }], fitThreshold: 50 },
    });
    ctx.profileId = profile.id;
    // Onboarding asks for the legal name; the fill plan answers name fields from the account.
    await api.answers.put({ params: { intentKey: 'first_name' }, body: { value: 'Avery' } });
    await api.answers.put({ params: { intentKey: 'last_name' }, body: { value: 'Example' } });
  });

  it('2. imports a resume', async () => {
    if (pool === undefined) throw new Error('setup did not run');
    const db = pool;
    const pdf = makePdf([RESUME_LINES]);
    const up = await api.files.createUpload({
      body: {
        purpose: 'resume',
        filename: 'resume.pdf',
        contentType: 'application/pdf',
        sizeBytes: pdf.length,
      },
    });
    const put = await fetch(up.uploadUrl, {
      method: 'PUT',
      headers: up.uploadHeaders,
      body: new Uint8Array(pdf),
    });
    expect(put.status).toBe(200);
    await api.files.complete({ params: { id: up.fileId } });
    await waitFor('upload scanned clean', {
      pool: db,
      probe: async () => {
        const f = await api.files.get({ params: { id: up.fileId } });
        return { done: f.status === 'clean', seen: `scan ${f.status}` };
      },
    });
    const imp = await api.experience.importsCreate({ body: { fileId: up.fileId } });
    ctx.importId = imp.id;
    await waitFor('resume import ready for review', {
      pool: db,
      timeoutMs: 120_000,
      probe: async () => {
        const i = await api.experience.importsGet({ params: { importId: imp.id } });
        return {
          done: i.status === 'review' || i.status === 'done',
          seen: `import ${i.status}${i.errorCode === null ? '' : ` (${i.errorCode})`}`,
        };
      },
    });
    // The user reviews the import and confirms each fact; only confirmed facts are citable.
    const bank = await api.experience.get({});
    const facts = bank.items.flatMap((it) => it.facts);
    expect(facts.length, 'the import produced facts').toBeGreaterThanOrEqual(4);
    for (const f of facts)
      await api.experience.factUpdate({ params: { factId: f.id }, body: { verified: true } });
  });
  it('3. discovers a fixture posting and queues it', async () => {
    if (
      pool === undefined ||
      fixtures === undefined ||
      ats === undefined ||
      ctx.profileId === undefined
    )
      throw new Error('earlier steps did not run');
    const db = pool;
    const profileId = ctx.profileId;
    // The posting is the fixture ATS's own job, with that form's questions, so the schema discovery
    // stores is the form the extension later fills (step 6).
    const jobId = fixtureJobId();
    const detail = (await (
      await fetch(
        `${new URL(ats.applyUrl('greenhouse', FIXTURE_VARIANT)).origin}/greenhouse/boards-api/v1/boards/${FIXTURE_BOARD}/jobs/${jobId}?questions=true`,
      )
    ).json()) as { questions: FixtureQuestion[] };
    fixtures.boards.set('greenhouse', FIXTURE_BOARD, [
      {
        id: jobId,
        title: 'Senior Software Engineer',
        workplace: 'remote',
        description:
          'Initrode is hiring a senior software engineer to own latency and billing services. ' +
          'You will work in TypeScript and Postgres, and mentor engineers.',
        // Jobs keep https URLs (packages/sources JobRecord) and fixture postings keep loopback
        // hosts, so https on loopback. Nothing dials it: the fill session matches the page by
        // board and job id, and step 6 opens the fixture ATS's own (http) page for this job.
        applyUrl: `https://127.0.0.1:4443/greenhouse/${FIXTURE_BOARD}/jobs/${jobId}`,
        questions: detail.questions,
      },
    ]);
    // The board is due now; the scheduler's next tick fetches it through the fixture network.
    const company = await db.query<{ id: string }>(
      `INSERT INTO companies (name, normalized_name) VALUES ('Initrode', 'initrode') RETURNING id`,
    );
    await db.query(
      `INSERT INTO company_boards (company_id, ats, slug, due_at, confirmed_via) VALUES ($1, 'greenhouse', $2, now(), 'import')`,
      [company.rows[0]?.id, FIXTURE_BOARD],
    );
    await waitFor('posting discovered', {
      pool: db,
      timeoutMs: 120_000,
      probe: async () => {
        const r = await db.query<{ n: string }>(
          `SELECT count(*)::text AS n FROM jobs WHERE title = 'Senior Software Engineer'`,
        );
        return { done: r.rows[0]?.n === '1', seen: `jobs ${String(r.rows[0]?.n)}` };
      },
    });
    await waitFor('posting queued for the profile', {
      pool: db,
      // Under the 180 s test timeout, so a stuck link fails with its StuckError (AC 3).
      timeoutMs: 150_000,
      probe: async () => {
        const q = await api.queue.list({ params: { profileId }, query: {} });
        return { done: q.items.length > 0, seen: `queue ${String(q.items.length)}` };
      },
    });
    const q = await api.queue.list({ params: { profileId }, query: {} });
    const item = q.items.find((i) => i.title === 'Senior Software Engineer');
    expect(item, 'the fixture posting is in the queue').toBeDefined();
    if (item !== undefined) ctx.matchId = item.matchId;
  });
  it('4. accepts the match and drafts materials that cite only real facts', async () => {
    if (pool === undefined || ctx.matchId === undefined)
      throw new Error('earlier steps did not run');
    const db = pool;
    ctx.acceptTrace = newTrace();
    const accepted = await traced(api, ctx.acceptTrace.traceparent).queue.accept({
      params: { matchId: ctx.matchId },
    });
    expect(accepted.created).toBe(true);
    const applicationId = accepted.applicationId;
    ctx.applicationId = applicationId;
    await waitFor('draft ready for review', {
      pool: db,
      // Under the 180 s test timeout, so a stuck link fails with its StuckError (AC 3).
      timeoutMs: 150_000,
      probe: async () => {
        const r = await db.query<{ state: string }>(
          'SELECT state FROM applications WHERE id = $1',
          [applicationId],
        );
        const state = r.rows[0]?.state ?? 'missing';
        return { done: state === 'awaiting_review', seen: `application ${state}` };
      },
    });
    const review = await api.applications.review({ params: { applicationId } });
    const known = new Set(review.context.facts.map((f) => f.id));
    const bullets = review.resume.sections.flatMap((sec) => sec.bullets);
    expect(bullets.length, 'the tailored resume has bullets').toBeGreaterThan(0);
    for (const b of bullets) {
      expect(b.factIds.length, `"${b.text}" cites a fact`).toBeGreaterThan(0);
      for (const id of b.factIds) expect(known.has(id), `"${b.text}" cites ${id}`).toBe(true);
    }
    for (const id of review.coverLetter?.factIds ?? [])
      expect(known.has(id), `cover letter cites ${id}`).toBe(true);
    ctx.draftVersion = review.draftVersion;
    ctx.coverPending = review.coverLetter?.firstApprovalPending ?? false;
  });

  it('5. approves the draft, with an audit event and the approval fingerprint', async () => {
    if (pool === undefined || ctx.applicationId === undefined || ctx.draftVersion === undefined)
      throw new Error('earlier steps did not run');
    const applicationId = ctx.applicationId;
    // The first cover letter needs its own approval before the application can be approved.
    if (ctx.coverPending)
      await api.applications.reviewApproveCover({ params: { applicationId }, body: {} });
    ctx.approveTrace = newTrace();
    const approved = await traced(api, ctx.approveTrace.traceparent).applications.reviewApprove({
      params: { applicationId },
      body: { clientKey: randomUUID(), draftVersion: ctx.draftVersion },
    });
    expect(approved.state).toBe('approved');
    const row = await pool.query<{ state: string; fingerprint: boolean }>(
      'SELECT state, approval_inputs IS NOT NULL AS fingerprint FROM applications WHERE id = $1',
      [applicationId],
    );
    expect(row.rows[0]).toEqual({ state: 'approved', fingerprint: true });
    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM audit_events WHERE target_id = $1 ORDER BY created_at`,
      [applicationId],
    );
    expect(audit.rows.map((r) => r.action)).toContain('application.approve');
    ctx.approved = true;
  });

  it('6. the extension fills the approved application; the user submits and it is recorded', async () => {
    if (
      pool === undefined ||
      ats === undefined ||
      extDir === undefined ||
      ctx.applicationId === undefined ||
      ctx.approved !== true
    )
      throw new Error('earlier steps did not run');
    const db = pool;
    const dir = extDir;
    const applicationId = ctx.applicationId;
    const tokens = await step('pair the extension', () => pairExtension(api, API, randomUUID()));
    browser = await step('load the extension', () =>
      launchExtension(dir, { api: API, app: WEB, files: fixtures?.origin ?? '' }),
    );
    expect(browser.id, 'the API was booted with this extension origin').toBe(
      unpackedExtensionId(dir),
    );
    await signInExtension(browser.sw, tokens);
    const page = await step('extension fills the form', () =>
      openAndWaitForFill(
        browser?.ctx ?? never(),
        ats?.applyUrl('greenhouse', FIXTURE_VARIANT) ?? '',
      ),
    );
    // The extension filled and stopped: nothing reached the fixture ATS yet.
    expect(ats.store.list({ variantId: FIXTURE_VARIANT })).toEqual([]);
    await pressSubmit(page);
    await waitFor('submit observed', {
      pool: db,
      timeoutMs: 60_000,
      probe: async () => {
        const r = await db.query<{ state: string }>(
          'SELECT state FROM applications WHERE id = $1',
          [applicationId],
        );
        const state = r.rows[0]?.state ?? 'missing';
        return { done: state === 'submitted', seen: `state ${state}` };
      },
    });
    expect(ats.store.list({ variantId: FIXTURE_VARIANT })[0]?.outcome).toBe('accepted');
    const ev = await db.query<{ event: string; reason: string | null }>(
      `SELECT event, reason FROM application_events
        WHERE application_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [applicationId],
    );
    expect(ev.rows[0]).toEqual({ event: 'mark_submitted_manually', reason: 'extension_observed' });
    const snap = await db.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM application_snapshots WHERE application_id = $1',
      [applicationId],
    );
    expect(snap.rows[0]?.n, 'a submission snapshot was stored').toBe(1);
  });

  it('7. connects Gmail and triages a confirmation email, with the connect audited', async () => {
    if (pool === undefined || fixtures === undefined) throw new Error('setup did not run');
    const gmail = fixtures.gmail;
    const connected = await step('gmail connect', () => connectGmail(api, gmail));
    expect(connected.status).toBe('active');
    const audit = await pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM audit_events WHERE action = 'gmail.connect'`,
    );
    expect(audit.rows[0]?.n).toBe('1');
    const triaged = await triageEmail({
      api,
      gmail,
      pool,
      email: {
        from: 'Initrode Recruiting <no-reply@greenhouse.io>',
        subject: 'Thank you for applying to Initrode',
        text: 'Hi, thank you for applying for Senior Software Engineer. We have received your application.',
      },
    });
    expect(triaged).toMatchObject({ category: 'auto_ack', senderDomain: 'greenhouse.io' });
    // Active mode labels it (the sender is not DMARC-authenticated here, so it is never archived).
    expect(triaged.actionTaken).toBe('label');
  });

  it('7b. an authenticated confirmation moves the application to acknowledged, with an undo that works', async () => {
    if (pool === undefined || fixtures === undefined || ctx.applicationId === undefined)
      throw new Error('earlier steps did not run');
    const db = outcomeDb(pool);
    const gmail = fixtures.gmail;
    // Step 7's mail named the same company but was not authenticated: it moved nothing.
    expect((await db.application(ctx.applicationId)).state).toBe('submitted');
    const out = await step('email outcome', () =>
      confirmationMovesApplication({
        api,
        gmail,
        db,
        applicationId: ctx.applicationId ?? '',
        companyName: 'Initrode',
      }),
    );
    expect(out.triaged).toMatchObject({ category: 'auto_ack', actionTaken: 'label_archive' });
    expect(out.moved).toBe('acknowledged');
    // Condition 2: the move is announced, naming the email, so the notice carries the undo.
    expect(out.notice).toEqual({ toState: 'acknowledged' });
    expect(out.undo).toBe('reverted');
    expect(out.afterUndo).toBe('submitted');
  });

  it('8. closes the job when its posting leaves the board, and applies the closure rule', async () => {
    if (pool === undefined || fixtures === undefined || ctx.applicationId === undefined)
      throw new Error('earlier steps did not run');
    const db = pool;
    // The application's own job and board, so step 3 can move the posting to any fixture board.
    const found = await db.query<{ job: string; board: string; ats: BoardVendor; slug: string }>(
      `SELECT j.id AS job, b.id AS board, b.ats, b.slug
         FROM applications a JOIN jobs j ON j.id = a.job_id
         JOIN company_boards b ON b.id = j.board_id
        WHERE a.id = $1`,
      [ctx.applicationId],
    );
    const row = found.rows[0];
    if (row === undefined) throw new Error('the application has no job on a board');
    const out = await closeJobByRemovingPosting({
      db: closureDb(db),
      boards: fixtures.boards,
      board: { id: row.board, vendor: row.ats, token: row.slug },
      jobId: row.job,
      // A complete, non-empty listing: the board keeps an unrelated posting.
      remaining: [
        {
          id: '9100002',
          title: 'Office Manager',
          description: 'Initrode is hiring an office manager for its Springfield office.',
          applyUrl: `https://127.0.0.1:4443/${row.ats}/${row.slug}/jobs/9100002`,
        },
      ],
      applicationId: ctx.applicationId,
    });
    // Before step 6 lands the application is still approved (pre-submit) and moves to needs_you;
    // once it is acknowledged, T-706 leaves it alone.
    if (out.expected === 'unchanged') expect(out.after.state).toBe(out.before.state);
    else expect(out.after).toEqual({ state: 'needs_you', reason: 'job_closed' });
  });
  it('8b. one trace id finds the accept and the approve everywhere they went (T-805 AC 2)', async () => {
    if (pool === undefined || ctx.acceptTrace === undefined)
      throw new Error('earlier steps did not run');
    if (ctx.approveTrace === undefined) throw new Error('the approve step did not run');
    const ids = { accept: ctx.acceptTrace.traceId, approve: ctx.approveTrace.traceId };
    const found = await findByTrace(traceDb(pool), ids);
    expect(traceGaps(found), JSON.stringify(found)).toEqual([]);
  });

  it('9. no process left loopback, no S3 field reached a log, and the sensitive actions are audited (T-810 AC 3)', async () => {
    if (pool === undefined || stack === undefined || ctx.applicationId === undefined)
      throw new Error('earlier steps did not run');
    const db = pool;
    const audit = await db.query<{ action: string }>(
      'SELECT DISTINCT action FROM audit_events WHERE target_id = $1',
      [ctx.applicationId],
    );
    const actions = audit.rows.map((r) => r.action);
    expect(actions).toContain('application.approve');
    expect(actions).toContain('application.submit.observed');
    const gmail = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM audit_events WHERE action = 'gmail.connect'",
    );
    expect(gmail.rows[0]?.n, 'the Gmail connect is audited').toBe(1);
    // The guard prints its count on exit, so the stack stops first (afterAll's stop is then a no-op).
    await browser?.close();
    browser = undefined;
    await stack.stop();
    const egress = egressSummary(stack.logs);
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3LogFindings(stack.logs), 'no S3 field or value in any log').toEqual([]);
  });
});
