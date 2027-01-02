/**
 * T-1011 part 1 on real Postgres: the Send view and the stored press. A press is tied to exactly
 * what the screen showed, is refused when anything on it changed, cannot be stored twice, and is
 * never offered with the switch closed, sending stopped or terms that need the person.
 */
import { AppError, type SendView } from '@autopilot/contracts';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import {
  approvalIsCurrent,
  reviseIfApproved,
  saveApplicationDraft,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { sql } from 'drizzle-orm';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { sendPress, sendView, type SendPressDeps, type SendPressInput } from './send-press';

const it = originIt(vitestIt);

const TERMS = JSON.stringify({
  v: 1,
  source: 'test',
  access: 'public_api',
  automatedApply: 'allowed',
  attributionRequired: false,
  rawRetentionDays: 90,
  reviewedAt: '2026-12-19',
});
const field = (key: string, label: string, more: Record<string, unknown> = {}) => ({
  key,
  signature: `gh:${key}`,
  label,
  family: 'text',
  answerType: 'text',
  options: [],
  required: true,
  section: 'standard',
  sensitivity: 'S1',
  ...more,
});
const CERTIFY = 'I certify that everything in this application is true and complete.';
const FORM = (certify = CERTIFY) => ({
  version: 1,
  ats: 'greenhouse',
  source: 'api',
  fields: [
    field('email', 'Email', { answerType: 'email' }),
    field('certify', certify, { family: 'boolean', answerType: 'yes_no' }),
  ],
});

describe.skipIf(DATABASE_URL === undefined)('T-1011 press Send in our app (real Postgres)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let role = '';
  let fact = '';
  let profile = '';
  let company = '';
  let n = 0;
  const open = { runner: true, killed: false };
  const deps: SendPressDeps = {
    runnerOpen: () => Promise.resolve(open.runner),
    autoKilled: () => Promise.resolve(open.killed),
    allowFixtureHosts: true,
  };
  const q = async <T = { id: string }>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query(text, values)).rows as T[];
  const one = async (text: string, values: unknown[] = []): Promise<string> =>
    (await q(text, values))[0]?.id ?? '';
  const as = <T>(user: string, f: (tx: Tx) => Promise<T>): Promise<T> => data.withUserTx(user, f);
  const view = async (app: string, d = deps): Promise<SendView> => {
    const v = await as(a, (tx) => sendView(tx, a, app, d));
    if (v === null) throw new Error('no view');
    return v;
  };
  const codeOf = async (p: Promise<unknown>): Promise<string> => {
    try {
      await p;
    } catch (e) {
      if (e instanceof AppError) return `${e.code}:${e.details?.[0]?.code ?? ''}`;
      throw e;
    }
    return 'no error';
  };
  const bodyOf = (v: SendView, over: Partial<SendPressInput> = {}): SendPressInput => ({
    clientKey: randomUUID(),
    draftVersion: v.draftVersion ?? 0,
    viewHash: v.viewHash ?? '0'.repeat(64),
    statements: v.statements.map((s) => ({ key: s.key, hash: s.hash, agreed: true as const })),
    client: 'web',
    ...over,
  });
  const press = (app: string, body: SendPressInput, d = deps) =>
    as(a, (tx) => sendPress(tx, a, app, body, d));
  const presses = (app: string) =>
    q<{ status: string; void_reason: string | null; client: string }>(
      'SELECT status, void_reason, client FROM send_presses WHERE application_id = $1 ORDER BY pressed_at, id',
      [app],
    );
  const stateOf = async (app: string) =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [app]))[0]?.state;

  /** An application in review on a form with one statement to certify, placed as a certification click. */
  const makeApp = async (
    opts: { reasons?: string[]; form?: unknown; certifyIntent?: string | null } = {},
  ): Promise<{ app: string; job: string }> => {
    n += 1;
    const schema = await one(
      "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', $1, $2::jsonb, 'api', 1) RETURNING id",
      [`form:press-${String(n)}`, JSON.stringify(opts.form ?? FORM())],
    );
    const job = await one(
      `INSERT INTO jobs (title, company_id, external_id, canonical_url, terms_flags, content_hash, form_schema_id)
       VALUES ('Backend Engineer', $1, $2, $3, $4::jsonb, $5, $6) RETURNING id`,
      [
        company,
        `x${String(n)}`,
        `http://127.0.0.1:4000/jobs/${String(n)}`,
        TERMS,
        `sp${String(n)}`,
        schema,
      ],
    );
    const app = await one(
      "INSERT INTO applications (user_id, job_id, profile_id, state, lane, ats, placement_reasons) VALUES ($1,$2,$3,'queued','one_tap','greenhouse',$4) RETURNING id",
      [a, job, profile, opts.reasons ?? ['certification_question']],
    );
    await tdb.pool.query(
      `BEGIN; SELECT set_config('app.state_transition', '${app}', true);
       UPDATE applications SET state='awaiting_review' WHERE id='${app}';
       INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
       VALUES ('${a}','${app}','queued','awaiting_review','x','system'); COMMIT;`,
    );
    await as(a, (tx) =>
      saveApplicationDraft(tx, {
        trace: testTraceOrigin(),
        userId: a,
        applicationId: app,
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
              bullets: [{ text: 'Moved orders to PostgreSQL.', factIds: [fact] }],
            },
          ],
          skills: [],
        },
        citedFactIds: [fact],
      }),
    );
    const certifyIntent =
      opts.certifyIntent === undefined ? 'accuracy_attestation' : opts.certifyIntent;
    await q(
      `INSERT INTO application_answers (user_id, application_id, field_signature, intent_key, decision, status)
       VALUES ($1,$2,'gh:email','email','stored','ready'), ($1,$2,'gh:certify',$3,'needs_you','ready')`,
      [a, app, certifyIntent],
    );
    return { app, job };
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 6 });
    for (const [id, name] of [
      [a, 'a'],
      [b, 'b'],
    ] as const)
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${name}${id.slice(0, 4)}`,
        `${name}@example.test`,
      ]);
    role = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1,'Engineer','Acme','2021-03-01',true) RETURNING id",
      [a],
    );
    fact = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1,$2,'Moved orders to PostgreSQL',now()) RETURNING id",
      [a, role],
    );
    company = await one("INSERT INTO companies (name) VALUES ('Example Co') RETURNING id");
    profile = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1,'main',true) RETURNING id",
      [a],
    );
    await q(
      `INSERT INTO question_intents (key, version, label, risk_class, sensitivity, answer_type) VALUES
         ('email', 1, 'email', 'safe', 'S2', 'email'),
         ('accuracy_attestation', 1, 'accuracy', 'risky', 'S1', 'yes_no')
       ON CONFLICT DO NOTHING`,
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  it('shows the statement word for word and stores one press for exactly that screen', async () => {
    const { app } = await makeApp();
    const v = await view(app);
    expect(v).toMatchObject({ offered: true, refusal: null, draftVersion: 1, press: null });
    expect(v.statements).toHaveLength(1);
    expect(v.statements[0]?.text).toBe(CERTIFY);
    expect(v.viewHash).toMatch(/^[0-9a-f]{64}$/u);
    // The same screen has the same name; nothing is written by looking.
    expect((await view(app)).viewHash).toBe(v.viewHash);

    const done = await press(app, bodyOf(v, { client: 'mobile' }));
    expect(done.state).toBe('approved');
    expect(await stateOf(app)).toBe('approved');
    expect(await presses(app)).toEqual([
      { status: 'pending', void_reason: null, client: 'mobile' },
    ]);
    // The press and the approval name the same version of the inputs.
    const same = await q<{ same: boolean; statements: { text: string }[]; route: string }>(
      `SELECT p.inputs_hash = ap.approval_inputs AS same, p.statements, p.route
         FROM send_presses p JOIN applications ap ON ap.id = p.application_id WHERE ap.id = $1`,
      [app],
    );
    expect(same[0]?.same).toBe(true);
    expect(same[0]?.route).toBe('runner');
    expect(same[0]?.statements.map((s) => s.text)).toEqual([CERTIFY]);
    expect(await as(a, (tx) => approvalIsCurrent(tx, app))).toBe(true);
    const audit = await q<{ action: string }>(
      "SELECT action FROM audit_events WHERE user_id = $1 AND target_id = $2 AND action LIKE 'application.%' ORDER BY action",
      [a, app],
    );
    expect(audit.map((r) => r.action)).toEqual(['application.approve', 'application.send_press']);
    // The view now reports the press and offers no second one.
    expect(await view(app)).toMatchObject({
      offered: false,
      refusal: 'not_in_review',
      press: { status: 'pending' },
    });
  });

  it('T-1011 AC 4: a statement is agreed to only by the person, for its own words', async () => {
    const { app } = await makeApp();
    const v = await view(app);
    // Not agreed at all, agreed for other words, agreed twice for one key, or one too many.
    expect(await codeOf(press(app, bodyOf(v, { statements: [] })))).toBe(
      'conflict:statement_not_agreed',
    );
    const s = v.statements[0] ?? { key: '', hash: '' };
    const agreed = (key: string, hash: string) => ({ key, hash, agreed: true as const });
    for (const statements of [
      [agreed(s.key, 'f'.repeat(64))],
      [agreed('e'.repeat(64), s.hash)],
      [agreed(s.key, s.hash), agreed(s.key, s.hash)],
      [agreed(s.key, s.hash), agreed('e'.repeat(64), s.hash)],
    ])
      expect(await codeOf(press(app, bodyOf(v, { statements })))).toBe(
        'conflict:statement_not_agreed',
      );
    expect(await presses(app)).toEqual([]);
    expect(await stateOf(app)).toBe('awaiting_review');
  });

  it('T-1011 AC 2: a changed word, answer or draft between the screen and the press stores nothing', async () => {
    // The statement's words change (a new stored form for the job).
    const one_ = await makeApp();
    const v1 = await view(one_.app);
    const changed = await one(
      "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', 'form:press-changed', $1::jsonb, 'api', 1) RETURNING id",
      [JSON.stringify(FORM('I certify that everything here is true, and I agree to the terms.'))],
    );
    await q('UPDATE jobs SET form_schema_id = $1 WHERE id = $2', [changed, one_.job]);
    expect(await codeOf(press(one_.app, bodyOf(v1)))).toBe('conflict:view_changed');
    // An answer changes.
    const two = await makeApp();
    const v2 = await view(two.app);
    await q(
      "UPDATE application_answers SET updated_at = now() + interval '1 second' WHERE application_id = $1 AND field_signature = 'gh:email'",
      [two.app],
    );
    expect(await codeOf(press(two.app, bodyOf(v2)))).toBe('conflict:view_changed');
    // Another draft version than the one shown.
    const three = await makeApp();
    const v3 = await view(three.app);
    expect(await codeOf(press(three.app, bodyOf(v3, { draftVersion: 2 })))).toBe(
      'conflict:view_changed',
    );
    for (const x of [one_, two, three]) {
      expect(await presses(x.app)).toEqual([]);
      expect(await stateOf(x.app)).toBe('awaiting_review');
    }
    // The person is shown the new screen and can press that.
    const again = await view(two.app);
    expect(again.viewHash).not.toBe(v2.viewHash);
    await press(two.app, bodyOf(again));
    expect(await presses(two.app)).toHaveLength(1);
  });

  it('T-1011 AC 3: a press cannot cover another application or be stored twice, also when pressed twice at once', async () => {
    const first = await makeApp();
    const second = await makeApp();
    const v = await view(first.app);
    // The first application's screen does not press the second.
    expect(await codeOf(press(second.app, bodyOf(v)))).toBe('conflict:view_changed');
    expect(await presses(second.app)).toEqual([]);
    // Two presses at once, with two keys: one is stored, the other is refused.
    const results = await Promise.all([
      codeOf(press(first.app, bodyOf(v))),
      codeOf(press(first.app, bodyOf(v))),
    ]);
    expect(results.sort()).toEqual(['conflict:not_in_review', 'no error']);
    expect(await presses(first.app)).toHaveLength(1);
    // The same key again answers the stored press and writes nothing.
    const third = await makeApp();
    const v3 = await view(third.app);
    const body = bodyOf(v3);
    const stored = await press(third.app, body);
    expect(await press(third.app, body)).toEqual(stored);
    expect(await presses(third.app)).toHaveLength(1);
    // Another person cannot see or press it.
    expect(await data.withUserTx(b, (tx) => sendView(tx, b, third.app, deps))).toBeNull();
    expect(
      await codeOf(data.withUserTx(b, (tx) => sendPress(tx, b, third.app, bodyOf(v3), deps))),
    ).toBe('not_found:');
  });

  it('T-1011 AC 5: with the switch closed, sending stopped or terms that need the person, Send is not offered and a direct press is refused', async () => {
    const { app } = await makeApp();
    const offered = await view(app);
    const cases: [string, SendPressDeps][] = [
      ['route_closed', { ...deps, runnerOpen: () => Promise.resolve(false) }],
      ['route_closed', { ...deps, runnerOpen: () => Promise.reject(new Error('unreadable')) }],
      ['sending_stopped', { ...deps, autoKilled: () => Promise.resolve(true) }],
      ['sending_stopped', { ...deps, autoKilled: () => Promise.reject(new Error('unreadable')) }],
      // Without the fixture allowance the loopback posting has no terms entry that allows a send.
      ['terms', { ...deps, allowFixtureHosts: false }],
    ];
    for (const [refusal, d] of cases) {
      const v = await view(app, d);
      expect(v, refusal).toMatchObject({ offered: false, refusal, statements: [], viewHash: null });
      expect(await codeOf(press(app, bodyOf(offered), d)), refusal).toBe(`conflict:${refusal}`);
    }
    expect(await presses(app)).toEqual([]);
    expect(await stateOf(app)).toBe('awaiting_review');
  });

  it('is not offered where a press cannot meet the reason for the click', async () => {
    // A check that needs a person, an account, or a rollout that is not open: the own browser.
    for (const reason of ['interactive_check', 'account_required', 'system_not_open']) {
      const { app } = await makeApp({ reasons: ['certification_question', reason] });
      expect((await view(app)).refusal, reason).toBe('needs_own_browser');
    }
    // No stored reason: the placement is unknown.
    expect((await view((await makeApp({ reasons: [] })).app)).refusal).toBe('needs_own_browser');
    // A question no intent matched that reads like a certification is never an ordinary question.
    const unmatched = await makeApp({ certifyIntent: null, reasons: ['review_chosen'] });
    expect((await view(unmatched.app)).refusal).toBe('needs_own_browser');
    // A field of the form with no answer row, or a form that cannot be read.
    const missing = await makeApp();
    await q(
      "DELETE FROM application_answers WHERE application_id = $1 AND field_signature = 'gh:email'",
      [missing.app],
    );
    expect((await view(missing.app)).refusal).toBe('form_not_ready');
    const unreadable = await makeApp({ form: { fields: 'nope' } });
    expect((await view(unreadable.app)).refusal).toBe('system_not_covered');
    // A question still waiting for the person.
    const asking = await makeApp();
    await q(
      "UPDATE application_answers SET status = 'needs_you' WHERE application_id = $1 AND field_signature = 'gh:email'",
      [asking.app],
    );
    expect((await view(asking.app)).refusal).toBe('answers_open');
  });

  it('T-1011 (T-998 AC 9): a job at the employer the person excluded is not offered Send, and a direct press is refused', async () => {
    const { app } = await makeApp();
    expect((await view(app)).offered).toBe(true);
    const offered = bodyOf(await view(app));
    await q(
      "INSERT INTO employer_answers (user_id, kind, answer, employer_name, name_key, company_id) VALUES ($1,'employer','never','Example Co','example co',$2)",
      [a, company],
    );
    try {
      expect(await view(app)).toMatchObject({
        offered: false,
        refusal: 'employer_confirm_needed',
        statements: [],
        viewHash: null,
      });
      expect(await codeOf(press(app, offered))).toBe('conflict:employer_confirm_needed');
      expect(await presses(app)).toEqual([]);
      expect(await stateOf(app)).toBe('awaiting_review');
    } finally {
      await q('DELETE FROM employer_answers WHERE user_id = $1', [a]);
    }
  });

  it('a press is void once the draft it covered is revised, and its content can never be rewritten', async () => {
    const { app } = await makeApp();
    await press(app, bodyOf(await view(app)));
    // The app role may settle a press but not change what it says.
    await expect(
      as(a, (tx) => tx.execute(sql`UPDATE send_presses SET statements = '[]'::jsonb`)),
    ).rejects.toThrow();
    await expect(
      as(a, (tx) => tx.execute(sql`UPDATE send_presses SET view_hash = inputs_hash`)),
    ).rejects.toThrow();
    await expect(as(a, (tx) => tx.execute(sql`DELETE FROM send_presses`))).rejects.toThrow();
    // Its outcome columns it may write (the same statement shape, an allowed column).
    await as(a, (tx) => tx.execute(sql`UPDATE send_presses SET updated_at = now() WHERE false`));
    await as(a, (tx) =>
      reviseIfApproved(tx, {
        applicationId: app,
        actor: `user:${a}`,
        reason: 'answers_changed',
        trace: testTraceOrigin(),
      }),
    );
    expect(await presses(app)).toEqual([{ status: 'void', void_reason: 'revised', client: 'web' }]);
    expect((await view(app)).press).toBeNull();
    // The person can press again for the new screen; the old press stays void.
    await press(app, bodyOf(await view(app)));
    expect((await presses(app)).map((p) => p.status)).toEqual(['void', 'pending']);
  });
});
