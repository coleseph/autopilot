import { ApiError } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { fail } from '../outcome.js';
import { ID, setup } from '../testing/section-setup.js';
import {
  approveCoverTemplate,
  approveReview,
  loadResumeFile,
  loadReview,
  outcomeOf,
  resumeOutcomeOf,
  saveReviewEdit,
  skipReview,
} from './index.js';

const KEY = '018f0000-0000-7000-8000-0000000000b2';

const refusal = (status: number, code: string, details: { path: string; code: string }[]) =>
  new ApiError(status, { error: { code, message: 'x', details } } as never);

/** A call whose route throws `err`, run the way `run` maps a thrown error. */
const throwing =
  (err: Error): Call =>
  async (fn) => {
    try {
      return {
        ok: true,
        value: await fn({ baseUrl: 'https://api.test', fetch: () => Promise.reject(err) }),
      };
    } catch (e) {
      return e === err && err instanceof ApiError && err.body.error.code === 'unauthenticated'
        ? fail('signed_out')
        : fail('unavailable');
    }
  };

describe('review through a Call (T-905)', () => {
  it('T-745: approving with the first cover letter sends approveCoverTemplate in the same body', async () => {
    const bodies: string[] = [];
    const call: Call = async (fn) => {
      try {
        return {
          ok: true,
          value: await fn({
            baseUrl: 'https://api.test',
            fetch: ((_url: unknown, init?: { body?: unknown }) => {
              bodies.push(typeof init?.body === 'string' ? init.body : '');
              return Promise.resolve(
                new Response(JSON.stringify({ ok: true }), {
                  status: 200,
                  headers: { 'content-type': 'application/json' },
                }),
              );
            }) as never,
          }),
        };
      } catch {
        return fail('unavailable');
      }
    };
    await approveReview(call, ID, 3, KEY, true);
    await approveReview(call, ID, 3, KEY);
    await approveReview(call, ID, 3, KEY, false, true);
    expect(bodies[2]).toContain('"confirmEmployer":true');
    expect(bodies[1]).not.toContain('confirmEmployer');
    expect(bodies[0]).toContain('"approveCoverTemplate":true');
    expect(bodies[1]).not.toContain('approveCoverTemplate');
  });

  it('loads the review data with a null summary and sends each decision once', async () => {
    const { api, call } = setup();
    const loaded = await loadReview(call, ID);
    if (!loaded.ok) throw new Error('load failed');
    expect(loaded.value.resume.summary).toBeNull();
    expect(loaded.value.draftVersion).toBe(3);
    expect(loaded.value.answers.find((a) => a.sensitive)?.value).toBeNull();
    expect(await saveReviewEdit(call, ID, loaded.value, KEY)).toEqual({
      ok: true,
      value: { ok: true },
    });
    expect(await approveCoverTemplate(call, ID)).toEqual({ ok: true, value: { ok: true } });
    expect(await approveReview(call, ID, 3, KEY)).toEqual({ ok: true, value: { ok: true } });
    expect(await skipReview(call, ID, 'not-a-reason', KEY)).toEqual({
      ok: true,
      value: { ok: true },
    });
    expect(api.seen).toEqual([
      `GET /v1/applications/${ID}/review`,
      `PUT /v1/applications/${ID}/review/draft`,
      `POST /v1/applications/${ID}/review/approve-cover`,
      `POST /v1/applications/${ID}/review/approve`,
      `POST /v1/applications/${ID}/review/skip`,
    ]);
    const [edit, , approve, skip] = api.bodies.map((b) => JSON.parse(b) as Record<string, unknown>);
    expect(edit).toMatchObject({ clientKey: KEY, baseVersion: 3 });
    // The approval names the draft version that was on screen.
    expect(approve).toEqual({ clientKey: KEY, draftVersion: 3 });
    expect(skip).toEqual({ clientKey: KEY, reason: 'skip_other' });
  });

  it('downloads the resume file', async () => {
    const { api, call } = setup();
    const res = await loadResumeFile(call, ID, 'pdf');
    expect(res).toMatchObject({ ok: true, value: { ok: true, file: { size: 18 } } });
    expect(api.seen).toEqual([`GET /v1/applications/${ID}/review/resume`]);
  });

  it('returns the route refusals as values and leaves every other failure to the call', async () => {
    const stale = refusal(409, 'conflict', [{ path: 'draftVersion', code: 'draft_changed' }]);
    expect(await approveReview(throwing(stale), ID, 3, KEY)).toEqual({
      ok: true,
      value: { ok: false, kind: 'draft_changed' },
    });
    const refused = refusal(400, 'invalid_request', [
      { path: 'sections[0].bullets[0]', code: 'invented_number' },
    ]);
    expect(await saveReviewEdit(throwing(refused), ID, {} as never, KEY)).toMatchObject({
      ok: true,
      value: { ok: false, kind: 'edit_refused' },
    });
    // Signed out or no response is the call's own failure, so the phone can tell them apart.
    expect(
      await skipReview(throwing(refusal(401, 'unauthenticated', [])), ID, 'skip_other', KEY),
    ).toEqual(fail('signed_out'));
    expect(await approveReview(throwing(new TypeError('network')), ID, 3, KEY)).toEqual(
      fail('unavailable'),
    );
  });
});

describe('outcomeOf (T-708 error mapping)', () => {
  it('maps a refused edit to its lines and spans, without text', () => {
    const err = new ApiError(400, {
      error: {
        code: 'invalid_request',
        message: 'x',
        details: [
          { path: 'sections[0].bullets[0]', code: 'invented_number', span: { start: 3, end: 5 } },
        ],
      },
    } as never);
    expect(outcomeOf(err)).toEqual({
      ok: false,
      kind: 'edit_refused',
      issues: [
        { path: 'sections[0].bullets[0]', code: 'invented_number', span: { start: 3, end: 5 } },
      ],
    });
  });

  it('maps each 409 code the screen acts on, and anything else to unavailable', () => {
    for (const code of [
      'draft_changed',
      'cover_template_pending',
      'no_cover_letter',
      'client_key_reused',
    ])
      expect(outcomeOf(refusal(409, 'conflict', [{ path: 'x', code }]))).toEqual({
        ok: false,
        kind: code,
      });
    expect(
      outcomeOf(
        refusal(409, 'conflict', [
          { path: 'item-1', code: 'needs_you_open' },
          { path: 'sig_2', code: 'needs_you_open' },
        ]),
      ),
    ).toEqual({ ok: false, kind: 'needs_you_open', items: ['item-1', 'sig_2'] });
    expect(outcomeOf(refusal(409, 'conflict', [{ path: 'state', code: 'approved' }]))).toEqual({
      ok: false,
      kind: 'state',
    });
    expect(outcomeOf(new Error('boom'))).toEqual({ ok: false, kind: 'unavailable' });
    expect(outcomeOf(refusal(500, 'internal', []))).toEqual({ ok: false, kind: 'unavailable' });
  });

  it('maps the resume download refusals', () => {
    expect(
      resumeOutcomeOf(refusal(409, 'conflict', [{ path: 'resume', code: 'too_long' }])),
    ).toEqual({
      ok: false,
      kind: 'render_refused',
    });
    expect(resumeOutcomeOf(refusal(429, 'rate_limited', []))).toEqual({ ok: false, kind: 'busy' });
    expect(resumeOutcomeOf(refusal(404, 'not_found', []))).toEqual({
      ok: false,
      kind: 'not_found',
    });
    expect(resumeOutcomeOf(new Error('boom'))).toEqual({ ok: false, kind: 'unavailable' });
  });
});
