/**
 * T-968 part 3 over a real database: who may write, closing and reopening (D12), the hold that a
 * close cannot clear, the daily caps, and what the form builder reads.
 */
import { randomUUID } from 'node:crypto';
import { employerRoutes } from '@autopilot/contracts/employer';
import { DATABASE_URL } from '@autopilot/db/testing';
import { describe, expect, it } from 'vitest';
import {
  codes,
  custom,
  DAY,
  form,
  library,
  PAY,
  type Question,
  useJobsRig,
} from './__tests__/jobs-rig';

describe.skipIf(DATABASE_URL === undefined)(
  'T-968 employer job routes: roles, close and reopen, limits',
  () => {
    const rig = useJobsRig();

    it('T-968 D14: a viewer reads and cannot write; a recruiter writes', async () => {
      const { recruiter, viewer, call, newJob } = rig();
      const id = await newJob({}, form(library('email')));
      for (const [method, path, body] of [
        ['POST', '', { title: 'x' }],
        ['PATCH', `/${id}`, { title: 'x' }],
        ['PUT', `/${id}/form`, form()],
        ['POST', `/${id}/publish`, { flagReasons: [] }],
        ['POST', `/${id}/close`, undefined],
        ['POST', `/${id}/reopen`, { closingAt: null }],
      ] as const)
        expect([path, (await call(viewer, method, path, body)).status]).toEqual([path, 403]);
      expect((await call(viewer, 'GET', '')).body['items']).toHaveLength(1);
      expect((await call(viewer, 'GET', `/${id}/self-id-counts`)).body).toEqual({
        asOf: null,
        cells: [],
      });
      expect((await call(recruiter, 'PATCH', `/${id}`, { title: 'Renamed' })).body['title']).toBe(
        'Renamed',
      );
    });

    it('T-968 D12: close, then reopen into checks; a draft cannot be closed; dates must be ahead', async () => {
      const { owner, call, newJob, publish, audits } = rig();
      const id = await newJob({}, form(library('email')));
      expect((await call(owner, 'POST', `/${id}/close`)).status).toBe(409);
      await publish(id);
      expect((await call(owner, 'POST', `/${id}/close`)).body).toEqual({ status: 'closed' });
      expect((await call(owner, 'POST', `/${id}/close`)).status).toBe(200);
      expect((await publish(id)).status).toBe(409);
      const past = await call(owner, 'POST', `/${id}/reopen`, {
        closingAt: new Date(Date.now() - DAY).toISOString(),
      });
      expect(codes(past)).toEqual(['closingAt:closing_date_past']);
      const closingAt = new Date(Date.now() + 30 * DAY).toISOString();
      expect((await call(owner, 'POST', `/${id}/reopen`, { closingAt })).body).toEqual({
        status: 'checking',
      });
      const job = await call(owner, 'GET', `/${id}`);
      expect(job.body).toMatchObject({ status: 'checking', closedAt: null, closingAt });
      expect((await call(owner, 'POST', `/${id}/reopen`, { closingAt })).status).toBe(409);
      expect((await audits(id)).map((a) => a.action)).toEqual([
        'job.create',
        'job.edit',
        'job.form_edit',
        'job.publish',
        'job.close',
        'job.reopen',
      ]);
      const old = await call(owner, 'PATCH', `/${id}`, { closingAt: '2020-01-01T00:00:00.000Z' });
      expect(codes(old)).toEqual(['closingAt:closing_date_past']);
    });

    it('T-968 section 5: closing and reopening a held job keeps the hold', async () => {
      const { tdb, owner, call, newJob, publish } = rig();
      const id = await newJob({}, form(library('email')));
      await publish(id);
      await tdb.pool.query(
        `UPDATE employer_jobs SET status = 'held', hold_codes = '{scam_score}' WHERE id = $1`,
        [id],
      );
      expect((await publish(id)).status).toBe(409);
      expect((await call(owner, 'POST', `/${id}/close`)).body).toEqual({ status: 'closed' });
      expect((await call(owner, 'POST', `/${id}/reopen`, { closingAt: null })).body).toEqual({
        status: 'held',
      });
      expect((await call(owner, 'GET', `/${id}`)).body).toMatchObject({
        status: 'held',
        holdCodes: ['scam_score'],
      });
    });

    it('T-968 section 7: 20 publishes and 20 reopens a day, then 429', async () => {
      const { tdb, org, owner, recruiter, call, newJob, publish } = rig();
      const id = await newJob({}, form(library('email')));
      for (let i = 1; i <= 21; i += 1) {
        await call(owner, 'PUT', `/${id}/form`, form(custom('q', `Question ${String(i)}`)));
        expect([i, (await publish(id)).status]).toEqual([i, i <= 20 ? 200 : 429]);
      }
      expect((await call(owner, 'GET', `/${id}`)).body['liveVersion']).toBe(20);
      await tdb.pool.query(
        `INSERT INTO employer_audit_events (org_id, employer_user_id, action, trace_id)
       SELECT $1, $2, 'job.reopen', 't' FROM generate_series(1, 20)`,
        [org, recruiter],
      );
      await call(owner, 'POST', `/${id}/close`);
      const reopen = (as: string) => call(as, 'POST', `/${id}/reopen`, { closingAt: null });
      expect((await reopen(recruiter)).status).toBe(429);
      expect((await reopen(owner)).status).toBe(200);
    });

    it('T-968 D4 and D6: a form over the caps, a broken question, a reversed range and an unknown place are refused', async () => {
      const { owner, call, newJob } = rig();
      const id = await newJob();
      const many = Array.from({ length: 31 }, (_, i) =>
        custom(`q${String(i)}`, `Team ${String(i)}`),
      );
      expect(codes(await call(owner, 'PUT', `/${id}/form`, form(...many)))).toEqual([
        'questions:too_many_questions',
      ]);
      const single = { ...custom('pick', 'Pick one'), type: 'single' };
      const broken = await call(owner, 'PUT', `/${id}/form`, form(single as Question));
      expect(codes(broken)).toEqual(['questions.pick:invalid_question']);
      const unknown = await call(owner, 'PATCH', `/${id}`, { placeIds: [randomUUID()] });
      expect(codes(unknown)).toEqual(['placeIds:unknown_place']);
      expect((await call(owner, 'PATCH', `/${id}`, { pay: { ...PAY, min: 200_000 } })).status).toBe(
        400,
      );
      const wide = await call(owner, 'PATCH', `/${id}`, {
        pay: { min: 20, max: 60.5, currency: 'USD', period: 'hour' },
      });
      expect(wide.body['pay']).toEqual({
        min: 20,
        max: 60.5,
        currency: 'USD',
        period: 'hour',
        minAnnual: 41_600,
        maxAnnual: 125_840,
        wide: true,
      });
    });

    it('T-968 D2: the library and the place finder serve the form builder', async () => {
      const { viewer, call } = rig();
      const lib = await call(viewer, 'GET', '/v1/employer/question-library');
      expect(lib.body).toMatchObject({ version: 1, caps: { library: 60, custom: 30, total: 80 } });
      const found = await call(viewer, 'POST', '/v1/employer/places/find', { text: 'AUST' });
      expect((found.body['items'] as { name: string }[]).map((p) => p.name)).toEqual([
        'Austin',
        'Austell',
      ]);
      expect((await call(viewer, 'POST', '/v1/employer/places/find', { text: '%' })).status).toBe(
        400,
      );
    });

    it('T-968: an organisation holds at most 200 drafts', async () => {
      const { tdb, org, owner, call } = rig();
      await tdb.pool.query(
        `INSERT INTO employer_jobs (org_id, title, created_by) SELECT $1, 'd', $2 FROM generate_series(1, 200)`,
        [org, owner],
      );
      expect((await call(owner, 'POST', '', { title: 'One more' })).status).toBe(409);
    });

    it('T-968: every job route is in the employer route table', () => {
      expect(
        Object.values(employerRoutes).filter((c) => c.id.startsWith('employer.jobs.')),
      ).toHaveLength(12);
    });
  },
);
