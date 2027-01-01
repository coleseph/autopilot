/**
 * T-708 review actions on real Postgres (docs/design/T-708.md section 8): an edit is re-checked by
 * the server, an approval covers exactly the draft the user saw, and every action is idempotent on
 * its client key, audited, and invisible to other users.
 */
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { originIt } from '@autopilot/observability/testing';
import { AppError } from '@autopilot/contracts';
import { approvalIsCurrent, saveApplicationDraft, type DataAccess } from '@autopilot/db';
import { normalizeCompanyName } from '@autopilot/core';
import {
  createTestDatabase,
  DATABASE_URL,
  type TestDatabase,
  loginDataAccess,
} from '@autopilot/db/testing';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createApplicationsService } from './service';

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

describe.skipIf(DATABASE_URL === undefined)('T-708 review actions', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const a = randomUUID();
  const b = randomUUID();
  let role = '';
  let fact1 = '';
  let job = '';
  let profile = '';
  const svc = createApplicationsService();
  const key = (): string => randomUUID();
  const q = async <T = { id: string }>(text: string, values: unknown[] = []): Promise<T[]> =>
    (await tdb.pool.query(text, values)).rows as T[];
  const one = async (text: string, values: unknown[] = []): Promise<string> =>
    (await q<{ id: string }>(text, values))[0]?.id ?? '';
  const stateOf = async (id: string): Promise<string> =>
    (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [id]))[0]?.state ??
    '';
  const as = <T>(user: string, f: (tx: never) => Promise<T>): Promise<T> =>
    data.withUserTx(user, (tx) => f(tx as never));
  const detailsOf = async (p: Promise<unknown>): Promise<AppError> => {
    try {
      await p;
    } catch (e) {
      if (e instanceof AppError) return e;
      throw e;
    }
    throw new Error('expected an AppError');
  };
  const resume = (text = 'Moved orders to PostgreSQL.', factIds = [fact1]) => ({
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
        bullets: [{ text, factIds }],
      },
    ],
    skills: [] as string[],
  });
  const COVER = {
    text: 'Dear Hiring Team,\n\nI moved orders to PostgreSQL.\n\nSincerely,\nSam',
    factIds: [] as string[],
  };

  /** Puts an application in a state the way only the transition gate may (test setup). */
  const force = async (id: string, to: string): Promise<void> => {
    if (to === 'queued') return;
    await tdb.pool.query(
      `BEGIN; SELECT set_config('app.state_transition', '${id}', true);
       UPDATE applications SET state='${to}' WHERE id='${id}';
       INSERT INTO application_events (user_id, application_id, from_state, to_state, event, actor)
       VALUES ('${a}','${id}','queued','${to}','x','system'); COMMIT;`,
    );
  };

  /** A fresh application in awaiting_review with a draft at version 1. */
  const makeApp = async (opts: { cover?: boolean; state?: string } = {}): Promise<string> => {
    const id = await one(
      "INSERT INTO applications (user_id, job_id, profile_id, state, lane, ats) VALUES ($1,$2,$3,'queued','one_tap','greenhouse') RETURNING id",
      [a, job, profile],
    );
    await force(id, opts.state ?? 'awaiting_review');
    await data.withUserTx(a, (tx) =>
      saveApplicationDraft(tx, {
        trace: testTraceOrigin(),
        userId: a,
        applicationId: id,
        resume: resume(),
        ...(opts.cover === true ? { coverLetter: { ...COVER, factIds: [fact1] } } : {}),
        citedFactIds: [fact1],
      }),
    );
    return id;
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'app', { max: 4 });
    for (const [id, n] of [
      [a, 'a'],
      [b, 'b'],
    ] as const) {
      await q('INSERT INTO users (id, workos_user_id, email) VALUES ($1,$2,$3)', [
        id,
        `w_${n}${id.slice(0, 4)}`,
        `${n}@example.test`,
      ]);
    }
    role = await one(
      "INSERT INTO experience_items (user_id, title, employer, start_date, is_current) VALUES ($1,'Engineer','Acme','2021-03-01',true) RETURNING id",
      [a],
    );
    fact1 = await one(
      "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1,$2,'Moved orders to PostgreSQL',now()) RETURNING id",
      [a, role],
    );
    const company = await one("INSERT INTO companies (name) VALUES ('Example Co') RETURNING id");
    job = await one(
      "INSERT INTO jobs (title, company_id, terms_flags, content_hash) VALUES ('Backend Engineer',$1,$2::jsonb,'ra1') RETURNING id",
      [company, TERMS],
    );
    await q(
      `INSERT INTO job_enrichments (content_hash, enrichment_version, requirements, knockouts, prompt_versions, cost_usd_micros)
       VALUES ('ra1', 1, $1::jsonb, '[]'::jsonb, '{}'::jsonb, 0)`,
      [JSON.stringify([{ text: 'PostgreSQL', kind: 'skill', required: true, years: null }])],
    );
    profile = await one(
      "INSERT INTO profiles (user_id, name, is_default) VALUES ($1,'main',true) RETURNING id",
      [a],
    );
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  describe('edit', () => {
    it('AC 1: a bullet with no fact id is refused with its path and span, and the draft is unchanged', async () => {
      const app = await makeApp();
      const text = 'Moved orders to PostgreSQL and cut costs by 90 percent.';
      const err = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, {
            clientKey: key(),
            baseVersion: 1,
            resume: resume(text, []),
          }),
        ),
      );
      expect(err.code).toBe('invalid_request');
      const uncited = err.details?.find((d) => d.code === 'uncited');
      expect(uncited?.path).toBe('sections[0].bullets[0]');
      expect(uncited?.span).toEqual({ start: 0, end: text.length });
      // Codes, paths and offsets only: the claim is never echoed.
      expect(JSON.stringify(err.details)).not.toContain('PostgreSQL');
      const [draft] = await q<{
        version: number;
        resume: { sections: { bullets: { text: string }[] }[] };
      }>('SELECT version, resume FROM application_drafts WHERE application_id = $1', [app]);
      expect(draft?.version).toBe(1);
      expect(draft?.resume.sections[0]?.bullets[0]?.text).toBe('Moved orders to PostgreSQL.');
    });

    it('points at an invented number inside a cited bullet', async () => {
      const app = await makeApp();
      const text = 'Moved orders to PostgreSQL for 90 teams.';
      const err = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, { clientKey: key(), baseVersion: 1, resume: resume(text) }),
        ),
      );
      const d = err.details?.find((x) => x.code === 'invented_number');
      expect(d).toBeDefined();
      expect(text.slice(d?.span?.start, d?.span?.end)).toBe('90');
    });

    it('T-844: an edit keeps a project a project, also from a client that leaves the kind out', async () => {
      const app = await makeApp();
      const project = await one(
        "INSERT INTO experience_items (user_id, title, kind) VALUES ($1,'Bus tracker','project') RETURNING id",
        [a],
      );
      const built = await one(
        "INSERT INTO experience_facts (user_id, experience_item_id, text, user_verified_at) VALUES ($1,$2,'Built a bus tracker',now()) RETURNING id",
        [a, project],
      );
      const header = {
        title: 'Bus tracker',
        employer: null,
        startDate: null,
        endDate: null,
        isCurrent: false,
      };
      const edit = (baseVersion: number, kind?: 'role') =>
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, {
            clientKey: key(),
            baseVersion,
            resume: {
              summary: null,
              sections: [
                {
                  roleId: project,
                  header: { ...header, kind },
                  bullets: [{ text: 'Built a bus tracker', factIds: [built] }],
                },
              ],
              skills: [],
            },
          }),
        );
      const err = await detailsOf(edit(1, 'role'));
      expect(err.details?.map((d) => d.code)).toEqual(['kind_mismatch']);
      await edit(1);
      const [draft] = await q<{ resume: { sections: { header: { kind?: string } }[] } }>(
        'SELECT resume FROM application_drafts WHERE application_id = $1',
        [app],
      );
      expect(draft?.resume.sections[0]?.header.kind).toBe('project');
    });

    it('saves a supported edit as the next version, leaves the state, and audits it', async () => {
      const app = await makeApp();
      const k = key();
      const r = await as(a, (tx) =>
        svc.reviewEdit(tx, a, app, {
          clientKey: k,
          baseVersion: 1,
          resume: resume('Moved orders to PostgreSQL'),
        }),
      );
      expect(r).toEqual({ version: 2, state: 'awaiting_review' });
      const audit = await q(
        "SELECT 1 FROM audit_events WHERE action = 'application.review.edit' AND target_id = $1",
        [app],
      );
      expect(audit).toHaveLength(1);
      // A repeat of the same edit answers the same result instead of draft_changed (review 11.3).
      const again = await as(a, (tx) =>
        svc.reviewEdit(tx, a, app, {
          clientKey: k,
          baseVersion: 1,
          resume: resume('Moved orders to PostgreSQL'),
        }),
      );
      expect(again).toEqual({ version: 2, state: 'awaiting_review' });
      expect(
        (
          await q<{ version: number }>(
            'SELECT version FROM application_drafts WHERE application_id = $1',
            [app],
          )
        )[0]?.version,
      ).toBe(2);
    });

    it('answers draft_changed on a stale base version', async () => {
      const app = await makeApp();
      await as(a, (tx) =>
        svc.reviewEdit(tx, a, app, { clientKey: key(), baseVersion: 1, resume: resume() }),
      );
      const err = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, { clientKey: key(), baseVersion: 1, resume: resume() }),
        ),
      );
      expect(err.code).toBe('conflict');
      expect(err.details).toEqual([{ path: 'baseVersion', code: 'draft_changed' }]);
    });

    it('refuses an edit outside review, with the state', async () => {
      const app = await makeApp({ state: 'queued' });
      const err = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, { clientKey: key(), baseVersion: 1, resume: resume() }),
        ),
      );
      expect(err.details).toEqual([{ path: 'state', code: 'queued' }]);
    });

    it('checks an edited cover letter and refuses one when none was drafted', async () => {
      const noCover = await makeApp();
      const e1 = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, noCover, {
            clientKey: key(),
            baseVersion: 1,
            resume: resume(),
            coverLetter: { ...COVER, factIds: [fact1] },
          }),
        ),
      );
      expect(e1.details).toEqual([{ path: 'coverLetter', code: 'not_drafted' }]);

      const app = await makeApp({ cover: true });
      const bad = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, {
            clientKey: key(),
            baseVersion: 1,
            resume: resume(),
            coverLetter: {
              text: 'Dear Hiring Team,\n\nI moved orders to PostgreSQL and cut costs by 90 percent.\n\nSincerely,\nSam',
              factIds: [fact1],
            },
          }),
        ),
      );
      expect(bad.details?.some((d) => d.path.startsWith('coverLetter.sentences'))).toBe(true);
      const foreign = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, {
            clientKey: key(),
            baseVersion: 1,
            resume: resume(),
            coverLetter: { text: COVER.text, factIds: [randomUUID()] },
          }),
        ),
      );
      expect(foreign.details).toContainEqual(
        expect.objectContaining({ path: 'coverLetter.factIds', code: 'unknown_fact' }),
      );
      const ok = await as(a, (tx) =>
        svc.reviewEdit(tx, a, app, {
          clientKey: key(),
          baseVersion: 1,
          resume: resume(),
          coverLetter: { text: COVER.text, factIds: [fact1] },
        }),
      );
      expect(ok.version).toBe(2);
    });
  });

  describe('approve', () => {
    it('AC 2: two approves with one key give one transition, one event, one outbox row and one audit row', async () => {
      const app = await makeApp();
      const k = key();
      const first = await as(a, (tx) =>
        svc.reviewApprove(tx, a, app, { clientKey: k, draftVersion: 1 }),
      );
      const second = await as(a, (tx) =>
        svc.reviewApprove(tx, a, app, { clientKey: k, draftVersion: 1 }),
      );
      expect(first.state).toBe('approved');
      expect(second).toEqual(first);
      expect(await stateOf(app)).toBe('approved');
      expect(
        await q(
          "SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'approve'",
          [app],
        ),
      ).toHaveLength(1);
      expect(
        await q(
          "SELECT 1 FROM outbox WHERE topic = 'application.approved' AND payload->>'applicationId' = $1",
          [app],
        ),
      ).toHaveLength(1);
      expect(
        await q(
          "SELECT 1 FROM audit_events WHERE action = 'application.approve' AND target_id = $1",
          [app],
        ),
      ).toHaveLength(1);
      // A different key on an approved application is a state refusal.
      const err = await detailsOf(
        as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
      );
      expect(err.details).toEqual([{ path: 'state', code: 'approved' }]);
    });

    it('T-998 AC 9: approving by hand a job at the excluded employer needs the confirmation, and is audited as such', async () => {
      await q(
        "INSERT INTO employer_answers (user_id, kind, answer, employer_name, name_key) VALUES ($1,'employer','never','Example Co',$2)",
        [a, normalizeCompanyName('Example Co')],
      );
      try {
        const app = await makeApp();
        const err = await detailsOf(
          as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
        );
        expect(err.details).toEqual([{ path: 'employer', code: 'employer_confirm_needed' }]);
        expect(await stateOf(app)).toBe('awaiting_review');
        const done = await as(a, (tx) =>
          svc.reviewApprove(tx, a, app, {
            clientKey: key(),
            draftVersion: 1,
            confirmEmployer: true,
          }),
        );
        expect(done.state).toBe('approved');
        expect(
          await q(
            "SELECT 1 FROM audit_events WHERE action = 'application.approve_excluded_employer' AND target_id = $1",
            [app],
          ),
        ).toHaveLength(1);
      } finally {
        await q('DELETE FROM employer_answers WHERE user_id = $1', [a]);
      }
    });

    it('CO-16: a posting the scam score hides cannot be prepared or approved; a reviewer clear lifts it', async () => {
      const app = await makeApp();
      await q(
        `INSERT INTO posting_report_flags (job_id, report_count, auto_signals, auto_flagged_at, auto_content_hash)
         VALUES ($1, 0, ARRAY['payment_request'], now(), 'h1')`,
        [job],
      );
      const flagged = [{ path: 'job', code: 'posting_flagged' }];
      const refused = await detailsOf(
        as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
      );
      expect(refused.details).toEqual(flagged);
      expect(await stateOf(app)).toBe('awaiting_review');
      const prep = await detailsOf(as(a, (tx) => svc.prepareAnswers(tx, a, app)));
      expect(prep.details).toEqual(flagged);
      // The detail shows the application with a flag the page turns into a banner.
      expect((await as(a, (tx) => svc.detail(tx, a, app)))?.postingUnderReview).toBe(true);

      await q('UPDATE posting_report_flags SET auto_cleared_at = now() WHERE job_id = $1', [job]);
      expect((await as(a, (tx) => svc.detail(tx, a, app)))?.postingUnderReview).toBe(false);
      const ok = await as(a, (tx) =>
        svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 }),
      );
      expect(ok.state).toBe('approved');
      await q('DELETE FROM posting_report_flags WHERE job_id = $1', [job]);
    });

    it('AC 3: refuses while a needs-you item or answer is open, naming ids and never labels or values', async () => {
      const app = await makeApp();
      const item = await one(
        "INSERT INTO needs_you_items (user_id, application_id, kind, question_text, field_signature) VALUES ($1,$2,'field','Why us SECRET-LABEL?','sig_why') RETURNING id",
        [a, app],
      );
      await q(
        `INSERT INTO application_answers (user_id, application_id, field_signature, decision, status)
         VALUES ($1,$2,'sig_open','needs_you','needs_you')`,
        [a, app],
      );
      const err = await detailsOf(
        as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
      );
      expect(err.code).toBe('conflict');
      expect(err.details?.map((d) => d.path).sort()).toEqual([item, 'sig_open'].sort());
      expect(err.details?.every((d) => d.code === 'needs_you_open')).toBe(true);
      expect(JSON.stringify(err)).not.toContain('SECRET-LABEL');
      expect(await stateOf(app)).toBe('awaiting_review');
    });

    it('answers draft_changed for a version the user did not see', async () => {
      const app = await makeApp();
      const err = await detailsOf(
        as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 7 })),
      );
      expect(err.details).toEqual([{ path: 'draftVersion', code: 'draft_changed' }]);
    });

    it('holds the first cover letter until the template is approved, then approves', async () => {
      const app = await makeApp({ cover: true });
      const err = await detailsOf(
        as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
      );
      expect(err.details).toEqual([{ path: 'coverLetter', code: 'cover_template_pending' }]);
      expect(await as(a, (tx) => svc.reviewApproveCover(tx, a, app))).toEqual({
        firstApprovalPending: false,
      });
      // Idempotent: a second call writes no second audit row.
      await as(a, (tx) => svc.reviewApproveCover(tx, a, app));
      expect(
        await q(
          "SELECT 1 FROM audit_events WHERE action = 'application.cover_template.approve' AND target_id = $1",
          [app],
        ),
      ).toHaveLength(1);
      const ok = await as(a, (tx) =>
        svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 }),
      );
      expect(ok.state).toBe('approved');
      // Release the profile for later tests.
      await q('UPDATE profiles SET cover_template_approved_at = NULL WHERE id = $1', [profile]);
    });

    describe('T-745: one approval for the letter and the application', () => {
      const approvalOf = async () =>
        (
          await q<{ cover_template_approved_at: Date | null }>(
            'SELECT cover_template_approved_at FROM profiles WHERE id = $1',
            [profile],
          )
        )[0]?.cover_template_approved_at ?? null;
      const reset = () =>
        q('UPDATE profiles SET cover_template_approved_at = NULL WHERE id = $1', [profile]);

      it('T-745 AC 1: one press approves the first letter and the application, both audited', async () => {
        await reset();
        const app = await makeApp({ cover: true });
        const ok = await as(a, (tx) =>
          svc.reviewApprove(tx, a, app, {
            clientKey: key(),
            draftVersion: 1,
            approveCoverTemplate: true,
          }),
        );
        expect(ok.state).toBe('approved');
        expect(await approvalOf()).not.toBeNull();
        for (const action of ['application.cover_template.approve', 'application.approve']) {
          expect(
            await q('SELECT 1 FROM audit_events WHERE action = $1 AND target_id = $2', [
              action,
              app,
            ]),
          ).toHaveLength(1);
        }
        await reset();
      });

      it('regression: a profile whose template is already approved approves as before, with or without the flag', async () => {
        await reset();
        await q('UPDATE profiles SET cover_template_approved_at = now() WHERE id = $1', [profile]);
        const first = await makeApp({ cover: true });
        const before = await approvalOf();
        await as(a, (tx) =>
          svc.reviewApprove(tx, a, first, {
            clientKey: key(),
            draftVersion: 1,
            approveCoverTemplate: true,
          }),
        );
        const second = await makeApp({ cover: true });
        await as(a, (tx) =>
          svc.reviewApprove(tx, a, second, { clientKey: key(), draftVersion: 1 }),
        );
        // The first approval time is kept and no second template audit row appears.
        expect(await approvalOf()).toEqual(before);
        expect(
          await q(
            "SELECT 1 FROM audit_events WHERE action = 'application.cover_template.approve' AND target_id = ANY($1)",
            [[first, second]],
          ),
        ).toHaveLength(0);
        await reset();
      });

      it('T-745 AC 2: a draft that changed after the page loaded approves nothing, neither letter nor application', async () => {
        await reset();
        const app = await makeApp({ cover: true });
        const err = await detailsOf(
          as(a, (tx) =>
            svc.reviewApprove(tx, a, app, {
              clientKey: key(),
              draftVersion: 2,
              approveCoverTemplate: true,
            }),
          ),
        );
        expect(err.details).toEqual([{ path: 'draftVersion', code: 'draft_changed' }]);
        expect(await approvalOf()).toBeNull();
        expect(
          (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [app]))[0]
            ?.state,
        ).toBe('awaiting_review');
      });

      it('T-745 AC 3: an edit after the one press revokes the application and asks again before sending', async () => {
        await reset();
        const app = await makeApp({ cover: true });
        await as(a, (tx) =>
          svc.reviewApprove(tx, a, app, {
            clientKey: key(),
            draftVersion: 1,
            approveCoverTemplate: true,
          }),
        );
        const saved = await as(a, (tx) =>
          svc.reviewEdit(tx, a, app, {
            clientKey: key(),
            baseVersion: 1,
            resume: resume(),
            coverLetter: { ...COVER, factIds: [fact1] },
          }),
        );
        expect(saved.state).toBe('awaiting_review');
        await reset();
      });

      it('T-745 AC 4: the press turns on no automatic sending and writes no send approval', async () => {
        await reset();
        const app = await makeApp({ cover: true });
        const before = await q<{ n: number }>('SELECT count(*)::int AS n FROM send_approvals');
        await as(a, (tx) =>
          svc.reviewApprove(tx, a, app, {
            clientKey: key(),
            draftVersion: 1,
            approveCoverTemplate: true,
          }),
        );
        expect(await q<{ n: number }>('SELECT count(*)::int AS n FROM send_approvals')).toEqual(
          before,
        );
        expect(
          (await q<{ lane: string }>('SELECT lane FROM applications WHERE id = $1', [app]))[0]
            ?.lane,
        ).toBe('one_tap');
        await reset();
      });

      it('T-745 AC 5: a failure in the middle leaves neither approved', async () => {
        await reset();
        const app = await makeApp({ cover: true });
        // The event row of the transition fails after the template was written in the same press.
        await q(`CREATE OR REPLACE FUNCTION t745_fail() RETURNS trigger LANGUAGE plpgsql AS $$
                 BEGIN RAISE EXCEPTION 'planted failure'; END $$`);
        await q(`CREATE TRIGGER t745_fail BEFORE INSERT ON application_events
                 FOR EACH ROW WHEN (NEW.application_id = '${app}') EXECUTE FUNCTION t745_fail()`);
        try {
          await expect(
            as(a, (tx) =>
              svc.reviewApprove(tx, a, app, {
                clientKey: key(),
                draftVersion: 1,
                approveCoverTemplate: true,
              }),
            ),
          ).rejects.toThrow();
        } finally {
          await q('DROP TRIGGER t745_fail ON application_events');
        }
        expect(await approvalOf()).toBeNull();
        expect(
          (await q<{ state: string }>('SELECT state FROM applications WHERE id = $1', [app]))[0]
            ?.state,
        ).toBe('awaiting_review');
        expect(
          await q(
            "SELECT 1 FROM audit_events WHERE action = 'application.cover_template.approve' AND target_id = $1",
            [app],
          ),
        ).toHaveLength(0);
      });

      it('without the flag the first letter still holds the approval (cover_template_pending)', async () => {
        await reset();
        const app = await makeApp({ cover: true });
        const err = await detailsOf(
          as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
        );
        expect(err.details).toEqual([{ path: 'coverLetter', code: 'cover_template_pending' }]);
        expect(await approvalOf()).toBeNull();
      });
    });

    it('refuses to approve the cover template when there is no cover letter', async () => {
      const app = await makeApp();
      const err = await detailsOf(as(a, (tx) => svc.reviewApproveCover(tx, a, app)));
      expect(err.details).toEqual([{ path: 'coverLetter', code: 'no_cover_letter' }]);
    });

    it('an edit after approve revises it back to review, and the approval no longer holds', async () => {
      const app = await makeApp();
      await as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 }));
      expect(await as(a, (tx) => approvalIsCurrent(tx, app))).toBe(true);
      const r = await as(a, (tx) =>
        svc.reviewEdit(tx, a, app, {
          clientKey: key(),
          baseVersion: 1,
          resume: resume('Moved orders to PostgreSQL'),
        }),
      );
      expect(r).toEqual({ version: 2, state: 'awaiting_review' });
      expect(await stateOf(app)).toBe('awaiting_review');
      expect(await as(a, (tx) => approvalIsCurrent(tx, app))).toBe(false);
      expect(
        await q("SELECT 1 FROM application_events WHERE application_id = $1 AND event = 'revise'", [
          app,
        ]),
      ).toHaveLength(1);
      // The old approval cannot be replayed onto the new draft: it names version 1.
      const err = await detailsOf(
        as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: key(), draftVersion: 1 })),
      );
      expect(err.details).toEqual([{ path: 'draftVersion', code: 'draft_changed' }]);
    });

    it('a key used for one action is refused for another (review 11.2)', async () => {
      const app = await makeApp();
      const k = key();
      await as(a, (tx) => svc.reviewApprove(tx, a, app, { clientKey: k, draftVersion: 1 }));
      const skip = await detailsOf(
        as(a, (tx) => svc.reviewSkip(tx, a, app, { clientKey: k, reason: 'skip_other' })),
      );
      expect(skip.details).toEqual([{ path: 'clientKey', code: 'client_key_reused' }]);
      // And an approve key cannot come back as an edit key either.
      const edit = await detailsOf(
        as(a, (tx) =>
          svc.reviewEdit(tx, a, app, { clientKey: k, baseVersion: 1, resume: resume() }),
        ),
      );
      expect(edit.details).toEqual([{ path: 'clientKey', code: 'client_key_reused' }]);
    });
  });

  describe('skip', () => {
    it.each(['awaiting_review', 'approved', 'manual_prep'])(
      'skips from %s with a reason',
      async (from) => {
        const app = await makeApp({ state: from });
        const k = key();
        const r = await as(a, (tx) =>
          svc.reviewSkip(tx, a, app, { clientKey: k, reason: 'skip_location' }),
        );
        expect(r).toEqual({ state: 'skipped' });
        expect(await stateOf(app)).toBe('skipped');
        // Idempotent on its key: one event, one audit row.
        await as(a, (tx) => svc.reviewSkip(tx, a, app, { clientKey: k, reason: 'skip_location' }));
        expect(
          await q(
            "SELECT reason FROM application_events WHERE application_id = $1 AND event = 'skip'",
            [app],
          ),
        ).toEqual([{ reason: 'skip_location' }]);
        expect(
          await q(
            "SELECT 1 FROM audit_events WHERE action = 'application.skip' AND target_id = $1",
            [app],
          ),
        ).toHaveLength(1);
      },
    );

    it('refuses to skip a withdrawn application', async () => {
      const app = await makeApp({ state: 'withdrawn' });
      const err = await detailsOf(
        as(a, (tx) => svc.reviewSkip(tx, a, app, { clientKey: key(), reason: 'skip_other' })),
      );
      expect(err.code).toBe('conflict');
      expect(err.details).toEqual([{ path: 'state', code: 'withdrawn' }]);
    });
  });

  it('another user sees nothing: every action answers not found', async () => {
    const app = await makeApp();
    const nf = (p: Promise<unknown>) => expect(p).rejects.toMatchObject({ code: 'not_found' });
    await nf(
      as(b, (tx) =>
        svc.reviewEdit(tx, b, app, { clientKey: key(), baseVersion: 1, resume: resume() }),
      ),
    );
    await nf(as(b, (tx) => svc.reviewApproveCover(tx, b, app)));
    await nf(as(b, (tx) => svc.reviewApprove(tx, b, app, { clientKey: key(), draftVersion: 1 })));
    await nf(as(b, (tx) => svc.reviewSkip(tx, b, app, { clientKey: key(), reason: 'skip_other' })));
    expect(await stateOf(app)).toBe('awaiting_review');
  });
});
