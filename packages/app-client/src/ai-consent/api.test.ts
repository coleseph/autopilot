import { currentDisclosure } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { answerAiConsent, loadAiConsent, withdrawAiConsent } from './index.js';
import { run } from '../run.js';
import type { Call } from '../call.js';

const view = (answer: 'granted' | 'declined' | null) => ({
  version: 1,
  disclosure: currentDisclosure(),
  answer,
  answeredVersion: answer === null ? null : 1,
  answeredAt: answer === null ? null : '2026-12-31T00:00:00.000Z',
});

/** One call that answers every request with `status` and `body`, and remembers what was asked. */
function rig(status: number, body: unknown) {
  const seen: { key: string; body: string | null }[] = [];
  const fetchFn = (input: string | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input.href);
    seen.push({
      key: `${init?.method ?? 'GET'} ${url.pathname}${url.search}`,
      body: typeof init?.body === 'string' ? init.body : null,
    });
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      }),
    );
  };
  const call: Call = (fn) =>
    run(
      {
        kind: 'bearer',
        preflight: () => null,
        options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchFn as never }),
        randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
      },
      fn,
    );
  return { call, seen };
}

describe('AI consent through a Call (T-924)', () => {
  it('reads the choice and records an answer with the version and the client', async () => {
    const r = rig(200, view('granted'));
    expect(await loadAiConsent(r.call)).toMatchObject({ ok: true, value: { answer: 'granted' } });
    expect(
      await answerAiConsent(r.call, { answer: 'granted', version: 1, client: 'ios' }),
    ).toMatchObject({ ok: true });
    expect(r.seen.map((s) => s.key)).toEqual(['GET /v1/ai-consent', 'PUT /v1/ai-consent']);
    expect(r.seen[1]?.body).toBe(JSON.stringify({ answer: 'granted', version: 1, client: 'ios' }));
  });

  it('T-924 AC 4: a withdrawal names the phone that made it', async () => {
    const r = rig(200, { ...view('declined'), stopped: ['Drafts'] });
    expect(await withdrawAiConsent(r.call, 'android')).toMatchObject({
      ok: true,
      value: { stopped: ['Drafts'] },
    });
    expect(r.seen[0]?.key).toBe('DELETE /v1/ai-consent?client=android');
  });

  it('turns a 409 into stale, and any other refusal into a failure', async () => {
    const stale = rig(409, { error: { code: 'conflict', message: 'x', traceId: 't' } });
    expect(
      await answerAiConsent(stale.call, { answer: 'declined', version: 1, client: 'ios' }),
    ).toEqual({ ok: true, value: 'stale' });
    const missing = rig(404, { error: { code: 'not_found', message: 'x', traceId: 't' } });
    expect(
      (await answerAiConsent(missing.call, { answer: 'declined', version: 1, client: 'ios' })).ok,
    ).toBe(false);
  });
});
