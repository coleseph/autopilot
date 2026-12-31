/**
 * T-968 part 3 over a real database, as the deployed employer login: the job and form routes.
 * - AC 2 (API half): a blocked question is refused at save and at publish, by its wording and by
 *   the job's place; a flagged one needs a reason, which is audited.
 * - AC 3: a second publish makes version 2, and version 1 still reads as it was answered.
 * - AC 4: no publish without a pay range. AC 6: an unverified organisation drafts and cannot publish.
 */
import { DATABASE_URL } from '@autopilot/db/testing';
import { describe, expect, it } from 'vitest';
import { codes, custom, form, library, PAY, useJobsRig } from './__tests__/jobs-rig';

describe.skipIf(DATABASE_URL === undefined)('T-968 employer job routes', () => {
  const rig = useJobsRig();

  describe('T-968 AC 2: blocked and flagged questions', () => {
    it('T-968 AC 2: a blocked question is refused at save, and nothing is stored', async () => {
      const { owner, call, newJob } = rig();
      const id = await newJob({}, form(library('email')));
      for (const [label, rule] of [
        ['What is your current salary?', 'salary_history'],
        ['How much did you make at your last job? Salary history please', 'salary_history'],
        ['What year of birth should we note?', 'date_of_birth'],
        ['Have you ever been convicted of a felony?', 'criminal_history'],
        ['Do you have a disability?', 'health_disability'],
      ] as const) {
        const r = await call(owner, 'PUT', `/${id}/form`, form(custom('x', label)));
        expect([label, r.status, r.body.error?.code]).toEqual([label, 400, 'invalid_request']);
        expect(codes(r), label).toContain(`questions.x.${rule}:blocked_question`);
        expect(JSON.stringify(r.body)).not.toContain(label);
      }
      const job = await call(owner, 'GET', `/${id}`);
      expect(job.body['form']).toEqual(form(library('email')));
    });

    it('T-968 AC 2: a question that the job’s place blocks is refused at publish, though it was saved for another place', async () => {
      const { owner, place, call, newJob, publish } = rig();
      const ask = custom('bg', 'Do you consent to a background check?');
      const id = await newJob({}, form(library('email'), ask));
      const flagged = await call(owner, 'GET', `/${id}`);
      expect(flagged.body['findings']).toEqual([
        {
          questionId: 'bg',
          verdict: 'flag',
          codes: ['background_check_timing'],
          useLibrary: null,
        },
      ]);
      const reason = [{ questionId: 'bg', because: 'client_requirement' }];
      for (const p of [place.fresno, place.brooklyn]) {
        const moved = await call(owner, 'PATCH', `/${id}`, { placeIds: [p] });
        expect(moved.body['findings']).toMatchObject([{ questionId: 'bg', verdict: 'block' }]);
        const r = await publish(id, reason);
        expect([r.status, codes(r)]).toEqual([
          400,
          ['questions.bg.background_check_timing:blocked_question'],
        ]);
      }
      // Remote in the US counts as every US place.
      await call(owner, 'PATCH', `/${id}`, { placeIds: [], workplace: 'remote' });
      expect((await publish(id, reason)).status).toBe(400);
      await call(owner, 'PATCH', `/${id}`, { remoteCountries: ['CA'] });
      expect((await publish(id, reason)).status).toBe(200);
    });

    it('T-968 AC 2: a blocked question in a stored draft is refused at publish', async () => {
      const { tdb, newJob, publish } = rig();
      const id = await newJob({}, form(library('email')));
      await tdb.pool.query(`UPDATE employer_form_drafts SET draft = $2::jsonb WHERE job_id = $1`, [
        id,
        JSON.stringify({
          libraryVersion: 1,
          questions: [custom('x', 'What is your current salary?')],
          selfId: false,
        }),
      ]);
      const r = await publish(id);
      expect(codes(r)).toContain('questions.x.salary_history:blocked_question');
    });

    it('T-968 section 4: a flagged question needs a reason, and the reason is audited without the question', async () => {
      const { owner, call, newJob, publish, audits } = rig();
      const id = await newJob({}, form(custom('grad', 'What year did you graduate?')));
      const refused = await publish(id);
      expect([refused.status, codes(refused)]).toEqual([
        400,
        ['questions.grad:flag_reason_required'],
      ]);
      expect((await publish(id, [{ questionId: 'grad', because: 'curious' }])).status).toBe(400);
      const ok = await publish(id, [{ questionId: 'grad', because: 'required_by_law' }]);
      expect(ok.body).toEqual({ status: 'checking', version: 1 });
      const versions = await call(owner, 'GET', `/${id}/versions`);
      const v = (versions.body['items'] as { id: string }[])[0]?.id ?? '';
      expect(await audits(v)).toEqual([
        { action: 'job.flag_reason.required_by_law', subject_id: `${v}:grad` },
      ]);
    });

    it('T-968 D5: a custom question with a library twin is pointed at it, never forced', async () => {
      const { owner, call, newJob } = rig();
      const id = await newJob();
      const r = await call(owner, 'PUT', `/${id}/form`, form(custom('li', 'LinkedIn profile URL')));
      expect(r.status).toBe(200);
      expect(r.body['findings']).toEqual([
        { questionId: 'li', verdict: 'allow', codes: [], useLibrary: 'linkedin_url' },
      ]);
    });
  });

  it('T-968 AC 3: publishing a changed form makes version 2, and version 1 still shows its own questions', async () => {
    const { owner, recruiter, viewer, call, newJob, publish } = rig();
    const id = await newJob({}, form(library('email'), custom('team', 'Which team?')));
    expect((await publish(id)).body).toEqual({ status: 'checking', version: 1 });
    // The same form again is the same version.
    expect((await publish(id)).body).toMatchObject({ version: 1 });
    await call(owner, 'PUT', `/${id}/form`, form(library('phone')));
    const preview = await call(viewer, 'GET', `/${id}/preview`);
    expect(preview.body['questions']).toMatchObject([
      { key: 'lib_phone', group: 'library', mark: 'from_profile' },
    ]);
    expect((await publish(id, [], recruiter)).body).toMatchObject({ version: 2 });
    const items = (await call(viewer, 'GET', `/${id}/versions`)).body['items'] as {
      id: string;
      n: number;
      live: boolean;
    }[];
    expect(items.map((v) => [v.n, v.live])).toEqual([
      [2, true],
      [1, false],
    ]);
    const v1 = await call(viewer, 'GET', `/${id}/versions/${items[1]?.id ?? ''}`);
    expect(v1.body['questions']).toMatchObject([
      { key: 'lib_email', mark: 'from_profile' },
      { key: 'custom_team', label: 'Which team?', group: 'custom', mark: 'asked' },
    ]);
    // A version of one job is not readable through another.
    const other = await newJob();
    expect((await call(owner, 'GET', `/${other}/versions/${items[0]?.id ?? ''}`)).status).toBe(404);
  });

  it('T-968 AC 4: a job without a pay range, a description, a place or a form is refused with every reason at once', async () => {
    const { owner, call, newJob, publish } = rig();
    const made = await call(owner, 'POST', '', { title: 'Empty' });
    const id = made.body['id'] as string;
    const r = await publish(id);
    expect([r.status, codes(r)]).toEqual([
      400,
      [
        'pay:pay_range_required',
        'description:description_required',
        'placeIds:place_required',
        'form:form_required',
      ],
    ]);
    const full = await newJob({}, form(library('email')));
    await call(owner, 'PATCH', `/${full}`, { pay: null });
    expect(codes(await publish(full))).toEqual(['pay:pay_range_required']);
    await call(owner, 'PATCH', `/${full}`, { pay: PAY });
    expect((await publish(full)).status).toBe(200);
    // Once in checks, none of them can be taken away.
    for (const [patch, code] of [
      [{ pay: null }, 'pay:pay_range_required'],
      [{ description: ' ' }, 'description:description_required'],
      [{ placeIds: [] }, 'placeIds:place_required'],
    ] as const) {
      const taken = await call(owner, 'PATCH', `/${full}`, patch);
      expect([taken.status, codes(taken)]).toEqual([400, [code]]);
    }
  });

  it('T-968 AC 6: an unverified organisation can draft, preview and save, and gets 403 org_unverified on publish and reopen', async () => {
    const { tdb, org, owner, call, newJob, publish } = rig();
    for (const status of ['unverified', 'pending', 'rejected', 'lapsed']) {
      await tdb.pool.query('UPDATE employer_orgs SET verification_status = $2 WHERE id = $1', [
        org,
        status,
      ]);
      const id = await newJob({}, form(library('email')));
      expect((await call(owner, 'GET', `/${id}/preview`)).status).toBe(200);
      const p = await publish(id);
      expect([status, p.status, p.body.error?.code]).toEqual([status, 403, 'org_unverified']);
      const re = await call(owner, 'POST', `/${id}/reopen`, { closingAt: null });
      expect([re.status, re.body.error?.code]).toEqual([403, 'org_unverified']);
      expect((await call(owner, 'GET', `/${id}`)).body['status']).toBe('draft');
    }
  });
});
