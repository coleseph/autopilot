/**
 * T-107 integration tests (real Postgres 16): applyTransition writes the state,
 * the event and the outbox in one transaction; direct state writes are rejected
 * (AC 2); the outbox leases, retries and dedupes.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { randomUUID } from 'node:crypto';
import { InvalidTransitionError } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyTransition, ClientKeyReusedError } from './applications.js';
import {
  approvalIsCurrent,
  approvedAt,
  isApprovedForSubmit,
  reviseIfApproved,
} from './approval.js';
import { loadApplicationDraft, saveApplicationDraft } from './application-drafts.js';
import { recordUsage } from './billing.js';
import { saveDraftEdit } from './review-actions.js';
import { type Database } from './client.js';
import { claimOutbox, enqueueOutbox, markOutboxDelivered, markOutboxFailed } from './outbox.js';
import { withSystemTx, withUserTx } from './tx.js';
import {
  createTestDatabase,
  DATABASE_URL,
  insertTestSnapshot,
  TEST_TERMS_FLAGS,
  type TestDatabase,
  loginDatabase,
} from './__tests__/db.js';

function code(err: unknown): string | undefined {
  const e = err as { code?: string; cause?: { code?: string } };
  return e.code ?? e.cause?.code;
}

describe.skipIf(DATABASE_URL === undefined)('T-107 state machine persistence', () => {
  let tdb: TestDatabase;
  let db: Database;
  // System scopes run on the worker login: the app login cannot SET ROLE autopilot_worker.
  let wdb: Database;
  const user = randomUUID();
  const actor = `user:${user}` as const;
  const trace = testTraceOrigin('a'.repeat(32));
  let appId: string;

  const state = async (id = appId) =>
    (await tdb.pool.query<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))
      .rows[0]?.state;
  const newApp = async (lane = 'one_tap', initial = 'matched') =>
    (
      await tdb.pool.query<{ id: string }>(
        "INSERT INTO applications (user_id, state, lane, ats) VALUES ($1, $2, $3, 'greenhouse') RETURNING id",
        [user, initial, lane],
      )
    ).rows[0]?.id as string;
  const step = (event: Parameters<typeof applyTransition>[1]['event'], extra: object = {}) =>
    withUserTx(db, user, (tx) =>
      applyTransition(tx, { applicationId: appId, event, actor, trace, ...extra }),
    );

  beforeAll(async () => {
    tdb = await createTestDatabase();
    db = await loginDatabase(tdb, 'app');
    wdb = await loginDatabase(tdb, 'worker');
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      user,
      `w_${user}`,
      'person@example.test',
    ]);
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    appId = await newApp();
  });

  it('submit_interrupted hands an Auto application back as One-tap, never Auto (T-409)', async () => {
    const id = await newApp('auto');
    const run = (event: Parameters<typeof applyTransition>[1]['event'], extra: object = {}) =>
      withUserTx(db, user, (tx) =>
        applyTransition(tx, { applicationId: id, event, actor, trace, ...extra }),
      );
    for (const e of ['queue', 'start_draft', 'draft_ready', 'route_to_lane'] as const) await run(e);
    expect(await state(id)).toBe('auto_ready');
    await run('start_submit');
    await run('submit_interrupted', { reason: 'captcha_or_login_wall' });
    expect(await state(id)).toBe('needs_you');
    await run('resolve_needs_you');
    expect(await state(id)).toBe('awaiting_review');
  });

  it('T-759 AC 4: an attempt interrupted after the click leaves the Auto lane at once and stays One-tap in review', async () => {
    const id = await newApp('auto');
    const run = (event: Parameters<typeof applyTransition>[1]['event'], extra: object = {}) =>
      withUserTx(db, user, (tx) =>
        applyTransition(tx, { applicationId: id, event, actor, trace, ...extra }),
      );
    const lane = async () =>
      (await tdb.pool.query<{ lane: string }>('SELECT lane FROM applications WHERE id = $1', [id]))
        .rows[0]?.lane;
    for (const e of [
      'queue',
      'start_draft',
      'draft_ready',
      'route_to_lane',
      'start_submit',
    ] as const)
      await run(e);
    expect(await lane()).toBe('auto');
    await run('submit_interrupted', { reason: 'submit_interrupted' });
    expect(await lane()).toBe('one_tap');
    await run('resolve_needs_you');
    expect([await state(id), await lane()]).toEqual(['awaiting_review', 'one_tap']);
  });

  it('demote_lane makes an Auto application One-tap for good (T-409)', async () => {
    const id = await newApp('auto');
    const run = (event: Parameters<typeof applyTransition>[1]['event'], extra: object = {}) =>
      withUserTx(db, user, (tx) =>
        applyTransition(tx, { applicationId: id, event, actor, trace, ...extra }),
      );
    for (const e of ['queue', 'start_draft', 'draft_ready', 'route_to_lane'] as const) await run(e);
    expect(await state(id)).toBe('auto_ready');
    const res = await run('demote_lane', { reason: 'lane_policy' });
    expect(res.effects).toEqual([]);
    const row = await tdb.pool.query<{ state: string; lane: string }>(
      'SELECT state, lane FROM applications WHERE id = $1',
      [id],
    );
    expect(row.rows[0]).toEqual({ state: 'awaiting_review', lane: 'one_tap' });
  });

  it('walks the One-tap happy path and records every edge', async () => {
    await insertTestSnapshot(tdb.pool, user, appId);
    for (const e of [
      'queue',
      'start_draft',
      'draft_ready',
      'route_to_lane',
      'approve',
      'start_submit',
      'submit_succeeded',
    ] as const) {
      await step(e);
    }
    expect(await state()).toBe('submitted');
    const events = await tdb.pool.query<{
      from_state: string;
      to_state: string;
      actor: string;
      trace_id: string;
    }>(
      'SELECT from_state, to_state, actor, trace_id FROM application_events WHERE application_id = $1 ORDER BY created_at, id',
      [appId],
    );
    expect(events.rows.map((r) => `${r.from_state}>${r.to_state}`)).toEqual([
      'matched>queued',
      'queued>drafting',
      'drafting>drafted',
      'drafted>awaiting_review',
      'awaiting_review>approved',
      'approved>submitting',
      'submitting>submitted',
    ]);
    expect(new Set(events.rows.map((r) => r.actor))).toEqual(new Set([actor]));
    expect(events.rows.every((r) => r.trace_id === trace.traceId)).toBe(true);
    const topics = await tdb.pool.query<{ topic: string }>(
      "SELECT topic FROM outbox WHERE payload->>'applicationId' = $1 ORDER BY created_at, topic",
      [appId],
    );
    expect(topics.rows.map((r) => r.topic).sort()).toEqual(
      [
        'application.approved',
        'notify.status_change',
        'workflow.draft',
        'workflow.ghost_timer',
      ].sort(),
    );
  });

  it('meters a submit once per application, in the same transaction (T-508)', async () => {
    await insertTestSnapshot(tdb.pool, user, appId);
    for (const e of [
      'queue',
      'start_draft',
      'draft_ready',
      'route_to_lane',
      'approve',
      'start_submit',
      'submit_succeeded',
    ] as const) {
      await step(e);
    }
    const rows = await tdb.pool.query<{ meter: string; quantity: string; meter_state: string }>(
      'SELECT meter, quantity::text, meter_state FROM usage_ledger WHERE source_id = $1',
      [appId],
    );
    expect(rows.rows).toEqual([
      { meter: 'applications_submitted', quantity: '1', meter_state: 'pending' },
    ]);
    const again = await withUserTx(db, user, (tx) =>
      recordUsage(tx, {
        userId: user,
        meter: 'applications_submitted',
        quantity: 1,
        sourceId: appId,
        at: new Date(),
      }),
    );
    expect(again).toBe(false);
  });

  it('applies inside a savepoint (nested transaction) too', async () => {
    await withUserTx(db, user, (tx) =>
      tx.transaction((inner) =>
        applyTransition(inner, { applicationId: appId, event: 'queue', actor, trace }),
      ),
    );
    expect(await state()).toBe('queued');
  });

  it('rejects an illegal edge and leaves no trace of it', async () => {
    await expect(step('submit_succeeded')).rejects.toBeInstanceOf(InvalidTransitionError);
    expect(await state()).toBe('matched');
    const n = await tdb.pool.query('SELECT 1 FROM application_events WHERE application_id = $1', [
      appId,
    ]);
    expect(n.rowCount).toBe(0);
  });

  describe('T-708 approval', () => {
    const toReview = async () => {
      for (const e of ['queue', 'start_draft', 'draft_ready', 'route_to_lane'] as const)
        await step(e);
    };
    const count = async (q: string) => (await tdb.pool.query(q, [appId])).rowCount ?? 0;

    it('a repeat with the same client key writes nothing and answers the stored event (AC 2)', async () => {
      await toReview();
      const key = randomUUID();
      const first = await step('approve', { clientKey: key });
      const again = await step('approve', { clientKey: key });
      expect(first.replayed).toBe(false);
      expect(again).toMatchObject({ replayed: true, eventId: first.eventId, to: 'approved' });
      expect(again.effects).toEqual([]);
      expect(
        await count(
          "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'approve'",
        ),
      ).toBe(1);
      expect(
        await count(
          "SELECT 1 FROM outbox WHERE topic = 'application.approved' AND payload->>'applicationId' = $1",
        ),
      ).toBe(1);
      // A new key on an approved application is a real second approve: the edge refuses it.
      await expect(step('approve', { clientKey: randomUUID() })).rejects.toBeInstanceOf(
        InvalidTransitionError,
      );
      expect(await withUserTx(db, user, (tx) => isApprovedForSubmit(tx, appId))).toBe(true);
    });

    it('a client key is bound to its event and its actor', async () => {
      await toReview();
      const key = randomUUID();
      await step('approve', { clientKey: key });
      await expect(step('skip', { clientKey: key, reason: 'skip_other' })).rejects.toBeInstanceOf(
        ClientKeyReusedError,
      );
      expect(await state()).toBe('approved');
      await expect(
        withUserTx(db, user, (tx) =>
          applyTransition(tx, {
            applicationId: appId,
            event: 'approve',
            actor: `user:${randomUUID()}`,
            trace,
            clientKey: key,
          }),
        ),
      ).rejects.toBeInstanceOf(ClientKeyReusedError);
    });

    it('approvedAt and isApprovedForSubmit read only the approved state', async () => {
      await toReview();
      expect(await withUserTx(db, user, (tx) => isApprovedForSubmit(tx, appId))).toBe(false);
      await step('approve');
      const at = await withUserTx(db, user, (tx) => approvedAt(tx, appId));
      expect(at).toBeInstanceOf(Date);
      const revised = await withUserTx(db, user, (tx) =>
        reviseIfApproved(tx, {
          applicationId: appId,
          actor,
          reason: 'draft_edited',
          trace,
        }),
      );
      expect(revised).toBe(true);
      expect(await state()).toBe('awaiting_review');
      expect(await withUserTx(db, user, (tx) => approvedAt(tx, appId))).toBeNull();
      // Not approved: a no-op.
      expect(
        await withUserTx(db, user, (tx) =>
          reviseIfApproved(tx, { applicationId: appId, actor, reason: 'draft_edited', trace }),
        ),
      ).toBe(false);
    });

    it('a new draft run moves the version forward and revises an approval', async () => {
      await toReview();
      const save = () =>
        withUserTx(db, user, (tx) =>
          saveApplicationDraft(tx, {
            trace: testTraceOrigin(),
            userId: user,
            applicationId: appId,
            resume: { roles: [] },
            citedFactIds: [],
          }),
        );
      const version = async () =>
        (await withUserTx(db, user, (tx) => loadApplicationDraft(tx, appId)))?.version;
      await save();
      expect(await version()).toBe(1);
      await step('approve');
      await save();
      expect(await version()).toBe(2);
      expect(await state()).toBe('awaiting_review');
      const ev = await tdb.pool.query<{ actor: string; reason: string }>(
        "SELECT actor, reason FROM application_events WHERE application_id = $1 AND event = 'revise'",
        [appId],
      );
      expect(ev.rows).toEqual([{ actor: 'worker:draft', reason: 'draft_edited' }]);
    });

    describe('a changed or deleted input makes the approval stale (review must-fix 1)', () => {
      const q = (text: string, values: unknown[]) =>
        tdb.pool.query<{ id: string }>(text, values).then((r) => r.rows[0]?.id as string);
      let profileId: string;
      let intentId: string;
      beforeAll(async () => {
        profileId = await q("INSERT INTO profiles (user_id, name) VALUES ($1, 'P') RETURNING id", [
          user,
        ]);
        intentId = await q(
          "INSERT INTO question_intents (key, version, label) VALUES ($1, 1, 'L') RETURNING id",
          [`t708_${randomUUID()}`],
        );
      });
      const current = () => withUserTx(db, user, (tx) => approvalIsCurrent(tx, appId));
      const approveWith = async () => {
        await tdb.pool.query('UPDATE applications SET profile_id = $2 WHERE id = $1', [
          appId,
          profileId,
        ]);
        await toReview();
        await step('approve');
        expect(await current()).toBe(true);
      };
      const inserts = {
        files: () =>
          q(
            "INSERT INTO files (user_id, purpose, object_key, sha256) VALUES ($1, 'resume', $2, $3) RETURNING id",
            [user, `u/${randomUUID()}`, 'a'.repeat(64)],
          ),
        answers: () =>
          q('INSERT INTO answers (user_id, intent_id) VALUES ($1, $2) RETURNING id', [
            user,
            intentId,
          ]),
        profile_answer_overrides: () =>
          q(
            'INSERT INTO profile_answer_overrides (user_id, profile_id, intent_id) VALUES ($1, $2, $3) RETURNING id',
            [user, profileId, intentId],
          ),
        application_answers: () =>
          q(
            "INSERT INTO application_answers (user_id, application_id, field_signature, decision) VALUES ($1, $2, $3, 'derive') RETURNING id",
            [user, appId, randomUUID()],
          ),
      } as const;

      it.each(Object.keys(inserts) as (keyof typeof inserts)[])(
        'a deleted %s row',
        async (table) => {
          const id = await inserts[table]();
          await approveWith();
          await tdb.pool.query(`DELETE FROM ${table} WHERE id = $1`, [id]);
          expect(await current()).toBe(false);
        },
      );

      it.each(Object.keys(inserts) as (keyof typeof inserts)[])(
        'a %s row added after approval',
        async (table) => {
          await approveWith();
          await inserts[table]();
          expect(await current()).toBe(false);
        },
      );

      it('switching the profile after approval', async () => {
        await approveWith();
        const other = await q(
          "INSERT INTO profiles (user_id, name) VALUES ($1, 'P2') RETURNING id",
          [user],
        );
        await tdb.pool.query('UPDATE applications SET profile_id = $2 WHERE id = $1', [
          appId,
          other,
        ]);
        expect(await current()).toBe(false);
      });

      it('switching the resume file an answer attaches after approval', async () => {
        const [f1, f2] = [await inserts.files(), await inserts.files()];
        const ans = await q(
          "INSERT INTO application_answers (user_id, application_id, field_signature, decision, answer_ref) VALUES ($1, $2, $3, 'stored', $4) RETURNING id",
          [user, appId, randomUUID(), `file:${f1}`],
        );
        await approveWith();
        await tdb.pool.query('UPDATE application_answers SET answer_ref = $2 WHERE id = $1', [
          ans,
          `file:${f2}`,
        ]);
        expect(await current()).toBe(false);
      });

      it('re-pointing the job at another form schema after approval (T-408 follow-up)', async () => {
        const schema = (sig: string) =>
          q(
            "INSERT INTO form_schemas (ats, signature, schema, source, version) VALUES ('greenhouse', $1, '{}'::jsonb, 'api', 1) RETURNING id",
            [sig],
          );
        const [s1, s2] = [await schema(`api:${randomUUID()}`), await schema(`api:${randomUUID()}`)];
        const job = await q(
          "INSERT INTO jobs (title, terms_flags, form_schema_id) VALUES ('Engineer', $1, $2) RETURNING id",
          [JSON.stringify(TEST_TERMS_FLAGS), s1],
        );
        await tdb.pool.query('UPDATE applications SET job_id = $2 WHERE id = $1', [appId, job]);
        await approveWith();
        await tdb.pool.query('UPDATE jobs SET form_schema_id = $2 WHERE id = $1', [job, s2]);
        expect(await current()).toBe(false);
      });

      it('an unrelated user change leaves the approval current', async () => {
        await approveWith();
        await tdb.pool.query("INSERT INTO profiles (user_id, name) VALUES ($1, 'Other')", [user]);
        expect(await current()).toBe(true);
      });

      describe('the facts the draft cites (T-704)', () => {
        const fact = (text: string) =>
          q('INSERT INTO experience_facts (user_id, text) VALUES ($1, $2) RETURNING id', [
            user,
            text,
          ]);
        let cited: string;
        let uncited: string;
        beforeEach(async () => {
          cited = await fact('Moved orders to PostgreSQL.');
          uncited = await fact('Ran the on-call rota.');
          await withUserTx(db, user, (tx) =>
            saveApplicationDraft(tx, {
              trace: testTraceOrigin(),
              userId: user,
              applicationId: appId,
              resume: { roles: [] },
              citedFactIds: [cited],
            }),
          );
          await approveWith();
        });

        it('a cited fact deleted after approval', async () => {
          await tdb.pool.query('DELETE FROM experience_facts WHERE id = $1', [cited]);
          expect(await current()).toBe(false);
        });

        it('a cited fact edited after approval', async () => {
          await tdb.pool.query("UPDATE experience_facts SET text = 'Led it.' WHERE id = $1", [
            cited,
          ]);
          expect(await current()).toBe(false);
        });

        it('a cited fact marked never-use after approval', async () => {
          await tdb.pool.query('UPDATE experience_facts SET never_use = true WHERE id = $1', [
            cited,
          ]);
          expect(await current()).toBe(false);
        });

        it('another user’s fact id is never stored, so it cannot enter the fingerprint', async () => {
          const other = randomUUID();
          await tdb.pool.query(
            'INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)',
            [other, `w_${other}`, `${other}@x.test`],
          );
          const foreign = await q(
            'INSERT INTO experience_facts (user_id, text) VALUES ($1, $2) RETURNING id',
            [other, 'Not yours.'],
          );
          await withUserTx(db, user, (tx) =>
            saveApplicationDraft(tx, {
              trace: testTraceOrigin(),
              userId: user,
              applicationId: appId,
              resume: { roles: [] },
              citedFactIds: [cited, foreign],
            }),
          );
          const stored = await tdb.pool.query<{ ids: string[] }>(
            'SELECT cited_fact_ids AS ids FROM application_drafts WHERE application_id = $1',
            [appId],
          );
          expect(stored.rows[0]?.ids).toEqual([cited]);
          // The save revised the beforeEach approval; approve this draft again.
          await step('approve');
          expect(await current()).toBe(true);
          await tdb.pool.query("UPDATE experience_facts SET text = 'Changed.' WHERE id = $1", [
            foreign,
          ]);
          await tdb.pool.query('DELETE FROM experience_facts WHERE id = $1', [foreign]);
          expect(await current()).toBe(true);
        });

        it('a review edit re-derives the cited facts, so editing a newly cited fact voids it', async () => {
          const added = await fact('Cut p99 latency by 40%.');
          const other = randomUUID();
          await tdb.pool.query(
            'INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)',
            [other, `w_${other}`, `${other}@x.test`],
          );
          const foreign = await q(
            'INSERT INTO experience_facts (user_id, text) VALUES ($1, $2) RETURNING id',
            [other, 'Not yours.'],
          );
          await withUserTx(db, user, async (tx) => {
            await reviseIfApproved(tx, {
              applicationId: appId,
              actor,
              reason: 'draft_edited',
              trace,
            });
            await saveDraftEdit(tx, {
              applicationId: appId,
              resume: {
                summary: null,
                sections: [{ bullets: [{ text: 'x', factIds: [added, foreign] }] }],
                skills: [],
              },
              coverLetter: { text: 'y', factIds: [cited] },
              clientKey: randomUUID(),
            });
          });
          const stored = await tdb.pool.query<{ ids: string[] }>(
            'SELECT cited_fact_ids AS ids FROM application_drafts WHERE application_id = $1',
            [appId],
          );
          expect(stored.rows[0]?.ids).toEqual([added, cited].sort());
          await step('approve');
          expect(await current()).toBe(true);
          await tdb.pool.query('UPDATE experience_facts SET text = $2 WHERE id = $1', [
            foreign,
            'Changed.',
          ]);
          expect(await current()).toBe(true);
          await tdb.pool.query("UPDATE experience_facts SET text = 'Cut it.' WHERE id = $1", [
            added,
          ]);
          expect(await current()).toBe(false);
        });

        it('a touch that leaves the cited fact saying the same, or an uncited edit, keeps it', async () => {
          // The embedding pass and verification move updated_at without changing what it says.
          await tdb.pool.query(
            'UPDATE experience_facts SET user_verified_at = now() WHERE id = $1',
            [cited],
          );
          await tdb.pool.query("UPDATE experience_facts SET text = 'Other.' WHERE id = $1", [
            uncited,
          ]);
          expect(await current()).toBe(true);
        });
      });
    });

    it('needs-you after approval resumes to review, not to approved', async () => {
      await toReview();
      await step('approve');
      await step('raise_needs_you', { reason: 'missing_answer' });
      await step('resolve_needs_you');
      expect(await state()).toBe('awaiting_review');
    });
  });

  it('resumes needs_you to the state that raised it', async () => {
    await step('queue');
    await step('start_draft');
    await step('raise_needs_you', { reason: 'unmapped_required_field' });
    expect(await state()).toBe('needs_you');
    await step('resolve_needs_you');
    expect(await state()).toBe('drafting');
  });

  describe('direct writes are rejected (AC 2)', () => {
    it('as the app role', async () => {
      const attempt = withUserTx(db, user, (tx) =>
        tx.execute(sql`UPDATE applications SET state = 'submitted' WHERE id = ${appId}`),
      );
      await expect(attempt.catch(code)).resolves.toBe('42501');
    });

    it('as the schema owner / superuser connection', async () => {
      await expect(
        tdb.pool
          .query("UPDATE applications SET state = 'offer' WHERE id = $1", [appId])
          .catch(code),
      ).resolves.toBe('42501');
    });

    it('with the flag set for another row', async () => {
      const other = await newApp();
      const attempt = withUserTx(db, user, async (tx) => {
        await tx.execute(sql`SELECT set_config('app.state_transition', ${other}, true)`);
        await tx.execute(sql`UPDATE applications SET state = 'queued' WHERE id = ${appId}`);
      });
      await expect(attempt.catch(code)).resolves.toBe('42501');
    });

    it('with the flag set but no application_events row (checked at commit)', async () => {
      const attempt = withUserTx(db, user, async (tx) => {
        await tx.execute(sql`SELECT set_config('app.state_transition', ${appId}, true)`);
        await tx.execute(sql`UPDATE applications SET state = 'queued' WHERE id = ${appId}`);
      });
      await expect(attempt.catch(code)).resolves.toBe('23000');
      expect(await state()).toBe('matched');
    });

    it('when inserting a row in a non-initial state', async () => {
      await expect(newApp('one_tap', 'submitted').catch(code)).resolves.toBe('42501');
    });

    it('other columns still update normally', async () => {
      await withUserTx(db, user, (tx) =>
        tx.execute(sql`UPDATE applications SET lane = 'manual' WHERE id = ${appId}`),
      );
      const r = await tdb.pool.query<{ lane: string }>(
        'SELECT lane FROM applications WHERE id = $1',
        [appId],
      );
      expect(r.rows[0]?.lane).toBe('manual');
    });
  });

  describe('outbox', () => {
    const drain = <T>(fn: Parameters<typeof withSystemTx<T>>[2]) =>
      withSystemTx(wdb, { scope: 'outbox_drain', reason: 'test', trace: testTraceOrigin() }, fn);

    it('dedupes on the idempotency key and rejects non-id payload fields', async () => {
      const key = `k-${randomUUID()}`;
      for (let i = 0; i < 2; i += 1) {
        await withUserTx(db, user, (tx) =>
          enqueueOutbox(tx, {
            trace: testTraceOrigin(),
            userId: user,
            topic: 'workflow.draft',
            payload: { applicationId: appId, userId: user },
            idempotencyKey: key,
          }),
        );
      }
      const n = await tdb.pool.query('SELECT 1 FROM outbox WHERE idempotency_key = $1', [key]);
      expect(n.rowCount).toBe(1);
      await expect(
        withUserTx(db, user, (tx) =>
          enqueueOutbox(tx, {
            trace: testTraceOrigin(),
            userId: user,
            topic: 'workflow.draft',
            payload: { applicationId: appId, userId: user, email: 'x@y.z' } as never,
            idempotencyKey: `k-${randomUUID()}`,
          }),
        ),
      ).rejects.toThrow();
    });

    it('leases, retries with backoff and marks delivered', async () => {
      await tdb.pool.query("UPDATE outbox SET status = 'delivered'");
      await step('queue');
      const first = await drain((tx) => claimOutbox(tx));
      expect(first.map((m) => m.topic)).toEqual(['workflow.draft']);
      expect(await drain((tx) => claimOutbox(tx))).toEqual([]); // leased
      const [msg] = first;
      if (msg === undefined) throw new Error('no message');
      await drain((tx) => markOutboxFailed(tx, msg));
      const due = await tdb.pool.query<{ secs: number }>(
        'SELECT extract(epoch FROM available_at - now())::int AS secs FROM outbox WHERE id = $1',
        [msg.id],
      );
      expect(due.rows[0]?.secs).toBeGreaterThan(20);
      await tdb.pool.query('UPDATE outbox SET available_at = now() WHERE id = $1', [msg.id]);
      const again = await drain((tx) => claimOutbox(tx));
      expect(again.map((m) => [m.id, m.attempts])).toEqual([[msg.id, 2]]);
      // The first claim is stale now: settling it is a no-op (T-711 fencing).
      expect(await drain((tx) => markOutboxDelivered(tx, [msg]))).toBe(0);
      expect(await drain((tx) => markOutboxDelivered(tx, again))).toBe(1);
      const st = await tdb.pool.query<{ status: string }>(
        'SELECT status FROM outbox WHERE id = $1',
        [msg.id],
      );
      expect(st.rows[0]?.status).toBe('delivered');
    });

    it('a payload tampered into an invalid shape goes dead instead of being delivered', async () => {
      await tdb.pool.query("UPDATE outbox SET status = 'delivered'");
      await tdb.pool.query(
        "INSERT INTO outbox (user_id, topic, payload, idempotency_key, status) VALUES ($1, 'workflow.draft', '{\"note\":\"free text\"}', $2, 'pending')",
        [user, `bad-${randomUUID()}`],
      );
      expect(await drain((tx) => claimOutbox(tx))).toEqual([]);
      const dead = await tdb.pool.query("SELECT 1 FROM outbox WHERE status = 'dead'");
      expect(dead.rowCount).toBe(1);
    });
  });
});
