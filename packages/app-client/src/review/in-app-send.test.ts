import { ApiError } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { Call } from '../call.js';
import { fail } from '../outcome.js';
import { ID, setup } from '../testing/section-setup.js';
import {
  SEND_CLOSED,
  buildReviewView,
  loadReview,
  outcomeOf,
  refusalText,
  sendNote,
  sendRefusalOf,
  sendRefusalText,
  sendReview,
  inAppSendView,
  type ReviewData,
  type InAppSendPress,
} from './index.js';

const FORM = '018f0000-0000-7000-8000-0000000000f1';
const press: InAppSendPress = {
  applicationId: ID,
  draftVersion: 3,
  formVersionId: FORM,
  clientKey: '018f0000-0000-7000-8000-0000000000b2',
  withCoverTemplate: false,
  confirmEmployer: false,
};
const refusal = (status: number, code: string, details: { path: string; code: string }[] = []) =>
  new ApiError(status, { error: { code, message: 'x', details } } as never);
const throwing =
  (err: Error): Call =>
  async (fn) => {
    try {
      return {
        ok: true,
        value: await fn({ baseUrl: 'https://api.test', fetch: () => Promise.reject(err) }),
      };
    } catch {
      return fail('unavailable');
    }
  };

async function inApp(over: Partial<ReviewData> = {}): Promise<ReviewData> {
  const res = await loadReview(setup().call, ID);
  if (!res.ok) throw new Error('load failed');
  const certifications = ['I certify that this is true.'];
  return {
    ...res.value,
    inApp: { formVersionId: FORM, takingApplications: true, certifications },
    ...over,
  };
}

describe('sending an application in the app (T-969)', () => {
  it('sends once, naming the draft and the form that were on screen', async () => {
    const { api, call } = setup();
    expect(await sendReview(call, press)).toEqual({
      ok: true,
      value: { ok: true, sentAt: '2026-12-31T10:00:00.000Z' },
    });
    await sendReview(call, { ...press, withCoverTemplate: true });
    await sendReview(call, { ...press, confirmEmployer: true });
    expect(api.seen).toEqual(Array(3).fill(`POST /v1/applications/${ID}/review/send`));
    const bodies = api.bodies.map((b) => JSON.parse(b) as unknown);
    const body = { clientKey: press.clientKey, draftVersion: 3, formVersionId: FORM };
    expect(bodies).toEqual([
      body,
      { ...body, approveCoverTemplate: true },
      { ...body, confirmEmployer: true },
    ]);
  });

  it('gives every refusal its own words, and leaves a lost answer to the call', async () => {
    const cases: [ApiError, string][] = [
      [refusal(409, 'conflict', [{ path: 'send', code: 'form_changed' }]), 'form_changed'],
      [refusal(409, 'conflict', [{ path: 'send', code: 'changed_meanwhile' }]), 'draft_changed'],
      [refusal(409, 'conflict', [{ path: 'send', code: 'job_not_listed' }]), 'closed'],
      [
        refusal(409, 'conflict', [{ path: 'employer', code: 'employer_confirm_needed' }]),
        'employer_confirm_needed',
      ],
      [refusal(409, 'conflict', [{ path: 'send', code: 'already_delivered' }]), 'already_applied'],
      [refusal(409, 'conflict', [{ path: 'q1', code: 'needs_you_open' }]), 'needs_you_open'],
      [refusal(409, 'conflict', [{ path: 'state', code: 'submitted' }]), 'state'],
      [refusal(409, 'conflict', [{ path: 'send', code: 'toString' }]), 'not_sent'],
      [refusal(409, 'conflict'), 'not_sent'],
      [refusal(429, 'rate_limited'), 'busy'],
    ];
    for (const [err, kind] of cases)
      expect(await sendReview(throwing(err), press)).toEqual({
        ok: true,
        value: { ok: false, kind },
      });
    expect(sendRefusalOf(refusal(500, 'internal'))).toBeNull();
    expect(await sendReview(throwing(new TypeError('network')), press)).toEqual(
      fail('unavailable'),
    );
  });

  it('says that nothing was sent only where that is certain', () => {
    expect(sendRefusalText('closed')).toMatch(/Nothing was sent\.$/u);
    for (const kind of ['state', 'already_applied'] as const)
      expect(sendRefusalText(kind)).not.toContain('Nothing was sent');
    expect(sendNote('Acme')).toContain('straight to Acme');
    expect(sendNote('')).toContain('straight to the company');
  });

  it('offers Send with every certifying statement while the application waits', async () => {
    const data = await inApp();
    expect(buildReviewView(data).send).toEqual({
      formVersionId: FORM,
      certifications: ['I certify that this is true.'],
      waiting: true,
      blocker: null,
    });
    expect(buildReviewView({ ...data, state: 'submitted' }).send?.waiting).toBe(false);
    expect(buildReviewView({ ...data, inApp: null }).send).toBeNull();
    expect(buildReviewView({ ...data, inApp: undefined }).send).toBeNull();
  });

  it('T-998 AC 9: warns in the words of Send when this may be the current employer', async () => {
    const data = await inApp({ atExcludedEmployer: true });
    expect(buildReviewView(data).employerWarning).toContain('You can still send it yourself');
    expect(buildReviewView({ ...data, inApp: null }).employerWarning).toContain('still approve it');
  });

  it('keeps Send off when the job is closed, has no form, or the draft is not ready', () => {
    const open = { formVersionId: FORM, takingApplications: true, certifications: [] };
    const blocker = (over: object, approve: string | null = null) =>
      inAppSendView({ inApp: { ...open, ...over } }, approve)?.blocker;
    expect(blocker({ takingApplications: false })).toBe(SEND_CLOSED);
    expect(blocker({ formVersionId: null }, 'Fix it')).toBe(SEND_CLOSED);
    expect(blocker({}, 'Fix it')).toBe('Fix it');
    expect(blocker({})).toBeNull();
  });

  it('words the refusal of a plain approval for a job in the app', () => {
    const out = outcomeOf(refusal(409, 'conflict', [{ path: 'application', code: 'send_in_app' }]));
    expect(out).toEqual({ ok: false, kind: 'send_in_app' });
    expect(refusalText(out)).toContain('inside Autopilot');
  });
});
