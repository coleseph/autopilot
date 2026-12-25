import { AI_CONSENT_VERSION, currentDisclosure } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { answerAiConsent, loadAiConsent, withdrawAiConsent } from './ai-consent-api.js';

const ORIGIN = 'http://api.internal';
const COOKIES = '__Host-ap_session=s1; __Host-ap_csrf=tok';
const view = (answer: 'granted' | 'declined' | null) => ({
  version: AI_CONSENT_VERSION,
  disclosure: currentDisclosure(),
  answer,
  answeredVersion: answer === null ? null : AI_CONSENT_VERSION,
  answeredAt: answer === null ? null : '2026-12-24T12:00:00.000Z',
});
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const err = (status: number, code: string) =>
  json({ error: { code, message: 'm', traceId: 't', details: [] } }, status);

function recorder(handler: (method: string, url: string) => Response) {
  const calls: { method: string; url: string; body: string }[] = [];
  const f = ((url: string, init: RequestInit) => {
    const method = init.method ?? 'GET';
    calls.push({ method, url, body: typeof init.body === 'string' ? init.body : '' });
    return Promise.resolve(handler(method, url));
  }) as unknown as typeof fetch;
  return { deps: { apiOrigin: ORIGIN, cookieHeader: COOKIES, fetch: f }, calls };
}

describe('AI consent calls (T-924)', () => {
  it('reads the view with the visitor cookies', async () => {
    const r = recorder(() => json(view(null)));
    const out = await loadAiConsent(r.deps);
    expect(out).toMatchObject({ ok: true, value: { answer: null, version: AI_CONSENT_VERSION } });
    expect(r.calls[0]?.url).toBe(`${ORIGIN}/v1/ai-consent`);
  });

  it('sends the answer with the version that was shown and the web client', async () => {
    const r = recorder(() => json(view('granted')));
    const out = await answerAiConsent(r.deps, 'granted', AI_CONSENT_VERSION);
    expect(out).toMatchObject({ ok: true, value: { answer: 'granted' } });
    expect(r.calls[0]?.method).toBe('PUT');
    expect(JSON.parse(r.calls[0]?.body ?? '{}')).toEqual({
      answer: 'granted',
      version: AI_CONSENT_VERSION,
      client: 'web',
    });
  });

  it('maps refusals to the closed failure reasons', async () => {
    expect(await answerAiConsent(recorder(() => err(409, 'conflict')).deps, 'granted', 1)).toEqual({
      ok: true,
      value: 'stale',
    });
    expect(
      await answerAiConsent(recorder(() => err(429, 'rate_limited')).deps, 'granted', 1),
    ).toEqual({
      ok: false,
      reason: 'limit_reached',
    });
    expect(await answerAiConsent(recorder(() => err(500, 'internal')).deps, 'granted', 1)).toEqual({
      ok: false,
      reason: 'unavailable',
    });
  });

  it('withdraws through DELETE as the web client', async () => {
    const r = recorder(() => json({ ...view('declined'), stopped: ['Drafts'] }));
    const out = await withdrawAiConsent(r.deps);
    expect(out).toMatchObject({ ok: true, value: { answer: 'declined', stopped: ['Drafts'] } });
    expect(r.calls[0]?.method).toBe('DELETE');
    expect(r.calls[0]?.url).toContain('client=web');
  });
});
