import {
  filesCreateUpload,
  practiceAnswer,
  practiceGet,
  practiceQueue,
  practiceVoiceStatus,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { API_FAILURES, R1, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const route =
  await import('../../apps/web/src/app/(app)/interviews/practice/[sessionId]/voice/route.js');
const { getPracticeSource } = await import('../../apps/web/src/practice/source.js');
const api = useWebHarness();

const post = (
  sessionId: string,
  init: { body?: BodyInit | null; type?: string; query?: string; origin?: string | null } = {},
) =>
  route.POST(
    new Request(`http://app.test/voice?${init.query ?? 'durationMs=5000'}`, {
      method: 'POST',
      headers: {
        host: 'app.test',
        ...(init.origin === null ? {} : { origin: init.origin ?? 'http://app.test' }),
        'content-type': init.type ?? 'audio/webm;codecs=opus',
      },
      body: init.body === undefined ? new Uint8Array([1, 2, 3]) : init.body,
    }),
    { params: Promise.resolve({ sessionId }) },
  );
const reason = async (res: Response): Promise<string> =>
  ((await res.json()) as { reason?: string }).reason ?? 'ok';

describe('voice answer route (T-811)', () => {
  it('refuses a request from another origin, a signed-out visitor and a malformed session id', async () => {
    expect(await reason(await post(R1, { origin: 'http://evil.test' }))).toBe('forbidden');
    expect(await reason(await post(R1, { origin: null }))).toBe('forbidden');
    expect((await post('x')).status).toBe(404);
    api.current().signOut();
    expect((await post(R1)).status).toBe(401);
  });

  it('refuses an audio type, a duration or a body the policy does not take, before the API', async () => {
    expect((await post(R1, { type: 'text/plain' })).status).toBe(422);
    expect((await post(R1, { query: 'durationMs=0' })).status).toBe(422);
    expect((await post(R1, { query: 'durationMs=99999999' })).status).toBe(422);
    expect((await post(R1, { body: new Uint8Array() })).status).toBe(422);
    expect(api.current().calls.filter((c) => c.includes('/practice')).length).toBe(0);
  });

  it('turns an API failure into a closed status and reason, never the API text', async () => {
    const status = { unauthenticated: 401, rate_limited: 429, unavailable: 502, internal: 502 };
    for (const [code] of API_FAILURES) {
      api.current().failNext({ route: filesCreateUpload, code });
      const res = await post(R1);
      expect(res.status).toBe(status[code]);
      expect(JSON.stringify(await res.json())).not.toMatch(/planted|trace/);
    }
  });

  it('starts by asking the API for an upload slot', async () => {
    api.current().failNext({ route: filesCreateUpload, code: 'internal' });
    expect((await post(R1)).status).toBe(502);
    expect(api.current().called(filesCreateUpload)).toBe(true);
    expect(api.current().called(practiceAnswer)).toBe(false);
  });
});

describe('practice source reads through the API (T-811)', () => {
  it('loads the queue, the voice status and a session; a failure is a closed reason', async () => {
    const source = getPracticeSource();
    expect((await source.queue()).ok).toBe(true);
    expect((await source.voiceStatus()).ok).toBe(true);
    expect((await source.get(R1)).ok).toBe(true);
    for (const [route, run] of [
      [practiceQueue, () => source.queue()],
      [practiceVoiceStatus, () => source.voiceStatus()],
      [practiceGet, () => source.get(R1)],
    ] as const) {
      api.current().failNext({ route, code: 'internal' });
      expect(await run()).toEqual({ ok: false, reason: 'unavailable' });
    }
  });
});
