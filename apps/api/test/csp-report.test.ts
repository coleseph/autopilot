import { describe, expect, it } from 'vitest';
import { testApp } from './helpers';

/** T-804: the CSP violation report route. */
const CSP_LEGACY = {
  'csp-report': {
    'document-uri':
      'https://app.example.test/applications/018f0000-0000-7000-8000-000000000001/copy?token=secret#frag',
    'effective-directive': 'script-src-elem',
    'violated-directive': "script-src-elem 'self' 'nonce-abc'",
    'blocked-uri': 'https://evil.example.net/x.js?cookie=1',
    'original-policy': "default-src 'self'",
    referrer: 'https://app.example.test/?q=1',
    'script-sample': 'alert(document.cookie)',
  },
};

async function setup() {
  const logs: Record<string, unknown>[] = [];
  const app = await testApp({
    logger: {
      error: () => undefined,
      warn: () => undefined,
      info: (o) => void logs.push(o),
    },
  });
  const post = (payload: string | Buffer, type = 'application/csp-report', extra = {}) =>
    app.inject({
      method: 'POST',
      url: '/v1/csp-report',
      headers: { 'content-type': type, ...extra },
      payload,
    });
  return { app, logs, post };
}

describe('POST /v1/csp-report (T-804)', () => {
  it('accepts a report-uri report with no session and keeps three closed fields (T-804 AC 2, 3)', async () => {
    const { logs, post } = await setup();
    const res = await post(JSON.stringify(CSP_LEGACY));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(logs).toEqual([
      {
        event: 'csp_violation',
        directive: 'script-src-elem',
        blocked: 'https://evil.example.net',
        path: '/applications/:id/copy',
      },
    ]);
    const text = JSON.stringify(logs);
    for (const leaked of ['token', 'secret', 'cookie', 'alert', 'frag', 'nonce', 'q=1'])
      expect(text).not.toContain(leaked);
  });

  it('reads a Reporting API batch, keeps at most ten, and ignores other report types', async () => {
    const { logs, post } = await setup();
    const entry = (type: string, directive: string, blocked: string) => ({
      type,
      url: 'https://app.example.test/',
      body: {
        effectiveDirective: directive,
        blockedURL: blocked,
        documentURL: 'https://app.example.test/jobs?cursor=abc',
      },
    });
    const batch = [
      entry('deprecation', 'script-src', 'inline'),
      ...Array.from({ length: 12 }, () => entry('csp-violation', 'img-src', 'data')),
    ];
    const res = await post(JSON.stringify(batch), 'application/reports+json');
    expect(res.statusCode).toBe(200);
    expect(logs.length).toBe(9);
    expect(logs[0]).toMatchObject({ directive: 'img-src', blocked: 'data', path: '/jobs' });
  });

  it('maps an unknown directive to other, an extension to browser-extension, and a keyword to itself', async () => {
    const { logs, post } = await setup();
    const one = (directive: string, blocked: string) =>
      post(
        JSON.stringify({
          'csp-report': {
            'effective-directive': directive,
            'blocked-uri': blocked,
            'document-uri': 'https://app.example.test/',
          },
        }),
      );
    await one('made-up-src', 'chrome-extension://abc/inject.js');
    await one('script-src', 'eval');
    await one('script-src', '');
    expect(logs.map((l) => [l.directive, l.blocked])).toEqual([
      ['other', 'browser-extension'],
      ['script-src', 'eval'],
      ['script-src', 'inline'],
    ]);
  });

  it('turns every segment that is not a plain lower-case word into :id (tokens, digits, mixed case)', async () => {
    const { logs, post } = await setup();
    for (const doc of [
      'https://app.example.test/u/3q2Zx9aaBBccDDeeFF',
      'https://app.example.test/auth/magic/abcdefghijklmnopqrstuvwxyzabcdefghij',
      'https://app.example.test/v1/Jobs/12',
      'https://app.example.test/settings/privacy?x=1',
    ])
      await post(
        JSON.stringify({
          'csp-report': {
            'effective-directive': 'img-src',
            'blocked-uri': 'data',
            'document-uri': doc,
          },
        }),
      );
    expect(logs.map((l) => l.path)).toEqual([
      '/u/:id',
      '/auth/magic/:id',
      '/:id/:id/:id',
      '/settings/privacy',
    ]);
  });

  it('answers the same, and counts nothing, for a body that is not a report', async () => {
    const { logs, post } = await setup();
    for (const body of ['not json', '[]', '{"a":1}', '{"csp-report":"x"}', '']) {
      const res = await post(body);
      expect(res.statusCode, body).toBe(200);
    }
    expect(logs).toEqual([]);
  });

  it('refuses a body over 8 KiB (413) and a content type it does not take (415)', async () => {
    const { post } = await setup();
    expect((await post('x'.repeat(8 * 1024 + 1))).statusCode).toBe(413);
    expect((await post('{}', 'text/plain')).statusCode).toBe(415);
    expect((await post('{}', 'application/json')).statusCode).toBe(200);
  });

  it('is rate limited per address on its own class (T-804 AC 3)', async () => {
    const { post } = await setup();
    const codes: number[] = [];
    for (let i = 0; i < 32; i++) codes.push((await post('{}')).statusCode);
    expect(codes.slice(0, 30).every((c) => c === 200)).toBe(true);
    expect(codes[30]).toBe(429);
  });

  it('ignores a session: the same answer with a user header and cookies (T-804 AC 3)', async () => {
    const { post, logs } = await setup();
    const res = await post(JSON.stringify(CSP_LEGACY), 'application/csp-report', {
      'x-test-user': '018f0000-0000-7000-8000-00000000000a',
      cookie: '__Host-ap_session=abc',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.stringify(logs)).not.toMatch(/018f0000|abc/);
  });
});
