import { describe, expect, it } from 'vitest';
import { audioType, submitVoice } from './practice-api.js';

describe('submitVoice (T-602 part 4b)', () => {
  const deps = (calls: string[], put = 200) => ({
    apiOrigin: 'https://api.test',
    cookieHeader: '__Host-ap_csrf=csrf1; ap_session=s1',
    fetch: ((url: string | URL | Request, init?: RequestInit) => {
      const u = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
      calls.push(`${init?.method ?? 'GET'} ${u}`);
      const json = (b: unknown) =>
        Promise.resolve(
          new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } }),
        );
      if (u === 'https://store.test/put') {
        expect((init?.headers as Record<string, string>)['x-amz-tagging']).toBe('retention=24h');
        return Promise.resolve(new Response(null, { status: put }));
      }
      if (u.endsWith('/v1/files/uploads'))
        return json({
          fileId: '018f0000-0000-7000-8000-0000000000f1',
          uploadUrl: 'https://store.test/put',
          uploadHeaders: { 'x-amz-tagging': 'retention=24h' },
          expiresInSeconds: 300,
        });
      if (u.endsWith('/complete'))
        return json({ fileId: '018f0000-0000-7000-8000-0000000000f1', status: 'pending' });
      if (u.includes('/v1/files/018f0000-0000-7000-8000-0000000000f1'))
        return json({
          fileId: '018f0000-0000-7000-8000-0000000000f1',
          status: 'clean',
          purpose: 'audio',
          sizeBytes: 3,
        });
      return json({
        id: '018f0000-0000-7000-8000-0000000000a1',
        mode: 'voice',
        status: 'transcribing',
        failure: null,
        questionKey: 'common:q1',
        questionText: 'Q',
        transcript: null,
        score: null,
        createdAt: '2026-12-19T00:00:00.000Z',
      });
    }) as typeof fetch,
  });
  const audio = {
    bytes: new Uint8Array([1, 2, 3]),
    contentType: 'audio/webm;codecs=opus',
    durationMs: 4000,
  };
  const sid = '018f0000-0000-7000-8000-0000000000a1';

  it('uploads, completes, then answers with the file', async () => {
    const calls: string[] = [];
    const out = await submitVoice(deps(calls), sid, audio);
    expect(out.ok).toBe(true);
    expect(calls).toEqual([
      'POST https://api.test/v1/files/uploads',
      'PUT https://store.test/put',
      expect.stringMatching(/^POST .*\/complete$/),
      expect.stringMatching(/^GET .*\/v1\/files\/018f0000-0000-7000-8000-0000000000f1$/),
      expect.stringMatching(/^POST .*\/answer$/),
    ]);
  });

  it('never answers when the upload fails, and refuses types the policy does not take', async () => {
    const calls: string[] = [];
    expect((await submitVoice(deps(calls, 403), sid, audio)).ok).toBe(false);
    expect(calls.some((c) => c.endsWith('/answer'))).toBe(false);
    expect(await submitVoice(deps([]), sid, { ...audio, contentType: 'text/html' })).toEqual({
      ok: false,
      reason: 'invalid',
    });
    expect(audioType('audio/webm;codecs=opus')).toBe('audio/webm');
    expect(audioType('audio/mpeg')).toBeNull();
  });
});
