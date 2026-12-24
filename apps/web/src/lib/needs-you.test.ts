/** T-410 Today queue: API calls carry the visitor's cookies and the exact body; words never show codes. */
import { DRAFT_ITEM_REASONS, type NeedsYouItem } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { loadNeedsYou, resolveNeedsYou } from './needs-you-api.js';
import { itemHeading, OUTCOME_TEXT, reasonText } from './needs-you-view.js';

const ORIGIN = 'http://api.internal';
const COOKIES = '__Host-ap_session=s1; __Host-ap_csrf=tok; tracker=evil';
const ID = '0190f000-0000-7000-8000-00000000000b';
const APP = '0190f000-0000-7000-8000-00000000000c';
const ITEM: NeedsYouItem = {
  id: ID,
  applicationId: APP,
  kind: 'field',
  reason: 'unknown_question',
  questionText: 'Why us?',
  options: [],
  intentKey: null,
  suggestion: null,
  job: { title: 'Backend Engineer', company: 'Example Payments' },
  canSave: false,
  sensitive: false,
  createdAt: '2026-12-19T00:00:00.000Z',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function recorder(handler: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => {
    calls.push({ url, init });
    return Promise.resolve(handler());
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe('needs-you api calls', () => {
  it('lists items with the app cookies only', async () => {
    const { f, calls } = recorder(() => json({ items: [ITEM] }));
    const res = await loadNeedsYou({ apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: f });
    expect(res).toEqual({ ok: true, value: [ITEM] });
    expect(calls[0]?.url).toBe(`${ORIGIN}/v1/needs-you?limit=50`);
    expect((calls[0]?.init.headers as Record<string, string>)['cookie']).toBe(
      '__Host-ap_session=s1; __Host-ap_csrf=tok',
    );
  });

  it('resolves with the action, text and save choice, and returns the outcome', async () => {
    const { f, calls } = recorder(() =>
      json({ itemId: ID, applicationId: APP, resolution: 'answered_saved', outcome: 'resumed' }),
    );
    const res = await resolveNeedsYou({ apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: f }, ID, {
      action: 'answer',
      text: 'Two weeks',
      save: true,
    });
    expect(res).toEqual({ ok: true, value: 'resumed' });
    expect(calls[0]?.url).toBe(`${ORIGIN}/v1/needs-you/${ID}/resolve`);
    expect(JSON.parse(calls[0]?.init.body as string)).toEqual({
      action: 'answer',
      text: 'Two weeks',
      save: true,
    });
    expect((calls[0]?.init.headers as Record<string, string>)['x-csrf-token']).toBe('tok');
  });

  it('maps a conflict and a signed-out answer to closed reasons', async () => {
    const conflict = recorder(() =>
      json({ error: { code: 'conflict', message: 'm', traceId: 't' } }, 409),
    );
    expect(
      await resolveNeedsYou({ apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: conflict.f }, ID, {
        action: 'done',
      }),
    ).toEqual({ ok: false, reason: 'limit_reached' });
    expect(await loadNeedsYou({ apiOrigin: ORIGIN, cookieHeader: 'tracker=1' })).toEqual({
      ok: false,
      reason: 'signed_out',
    });
  });
});

describe('needs-you words', () => {
  it('explains known reasons and never shows an unknown code', () => {
    expect(reasonText('captcha_or_login_wall')).toContain('only you can do');
    expect(reasonText('brand_new_code')).toBe('This needs your input.');
    expect(reasonText('constructor')).toBe('This needs your input.');
  });

  it.each(DRAFT_ITEM_REASONS)('explains the draft reason %s in words (T-810)', (reason) => {
    expect(reasonText(reason)).not.toBe('This needs your input.');
    expect(reasonText(reason)).not.toMatch(/_/);
  });

  it('names the job and company when known', () => {
    expect(itemHeading(ITEM)).toBe('Backend Engineer at Example Payments');
    expect(itemHeading({ ...ITEM, job: null })).toBe('Application');
    expect(itemHeading({ ...ITEM, job: { title: 'SRE', company: null } })).toBe('SRE');
  });

  it('has a message for every outcome', () => {
    for (const o of ['waiting', 'resuming', 'resumed', 'withdrawn', 'none'] as const)
      expect(OUTCOME_TEXT[o].length).toBeGreaterThan(0);
  });
});
