import { describe, expect, it, vi } from 'vitest';
import {
  approvedRedirect,
  declinedRedirect,
  pairExtension,
  parsePairRequest,
  redirectAllowlist,
} from './extension-pair.js';

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const OK = `https://${ID}.chromiumapp.org/pair`;
const allow = redirectAllowlist(
  `prod=${OK}, https://evil.example/pair https://${'q'.repeat(32)}.chromiumapp.org/pair BAD=x`,
);
const good = { redirect_uri: OK, code_challenge: 'a'.repeat(43), state: 's'.repeat(43) };

describe('extension pair request (T-408 §4)', () => {
  it('allowlist keeps only well-formed extension redirects', () => {
    expect([...allow]).toEqual([[OK, 'prod']]);
    expect([...redirectAllowlist(OK)]).toEqual([[OK, 'extension']]);
    expect(redirectAllowlist(`Prod=${OK}`).size).toBe(0);
    expect(redirectAllowlist(undefined).size).toBe(0);
  });

  it('accepts an allowlisted request', () => {
    expect(parsePairRequest(good, allow)).toEqual({
      ok: true,
      request: {
        codeChallenge: 'a'.repeat(43),
        redirectUri: OK,
        state: 's'.repeat(43),
        build: 'prod',
        extensionId: ID,
        reconnect: false,
        deviceLabel: null,
      },
    });
  });

  it('T-726: reads the reconnect prompt and the device label as display data only', () => {
    const r = parsePairRequest(
      { ...good, prompt: 'reconnect', device_label: '  Work laptop ' },
      allow,
    );
    expect(r).toMatchObject({ ok: true, request: { reconnect: true, deviceLabel: 'Work laptop' } });
    for (const bad of ['', 'x'.repeat(81), 'a\u0000b', ['a', 'b']]) {
      expect(parsePairRequest({ ...good, device_label: bad }, allow)).toMatchObject({
        ok: true,
        request: { reconnect: false, deviceLabel: null },
      });
    }
    expect(parsePairRequest({ ...good, prompt: 'other' }, allow)).toMatchObject({
      request: { reconnect: false },
    });
  });

  it.each([
    ['a website', 'https://evil.example/pair'],
    ['another extension', `https://${'b'.repeat(32)}.chromiumapp.org/pair`],
    ['another path', `https://${ID}.chromiumapp.org/other`],
    ['a suffix', `${OK}?x=1`],
    ['http', OK.replace('https', 'http')],
    ['a list', [OK, OK]],
    ['missing', undefined],
  ])('refuses a redirect_uri that is %s', (_n, redirect_uri) => {
    expect(parsePairRequest({ ...good, redirect_uri }, allow)).toEqual({
      ok: false,
      reason: 'redirect_not_allowed',
    });
  });

  it('refuses with no allowlist configured', () => {
    expect(parsePairRequest(good, redirectAllowlist(''))).toEqual({
      ok: false,
      reason: 'redirect_not_allowed',
    });
  });

  it.each([
    { code_challenge: 'short' },
    { code_challenge: undefined },
    { state: 'x' },
    { state: '<script>'.repeat(4) },
  ])('refuses a malformed request %j', (over) => {
    expect(parsePairRequest({ ...good, ...over }, allow)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('builds the approved and declined redirects', () => {
    const r = parsePairRequest(good, allow);
    if (!r.ok) throw new Error('expected ok');
    expect(approvedRedirect(r.request, 'c'.repeat(32))).toBe(
      `${OK}?code=${'c'.repeat(32)}&state=${'s'.repeat(43)}`,
    );
    expect(declinedRedirect(r.request)).toBe(`${OK}?error=access_denied&state=${'s'.repeat(43)}`);
  });

  it('pairExtension calls the step-up pair route with the visitor cookies', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ code: 'c'.repeat(32), expiresIn: 120 }), { status: 200 }),
      ),
    );
    const res = await pairExtension(
      {
        apiOrigin: 'https://api.example',
        cookieHeader: '__Host-ap_session=x; __Host-ap_csrf=t',
        fetch,
      },
      { codeChallenge: 'a'.repeat(43), deviceLabel: 'Chrome' },
      '__Host-ap_stepup=y',
    );
    expect(res).toEqual({ ok: true, value: { code: 'c'.repeat(32), expiresIn: 120 } });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://api.example/v1/auth/extension/pair');
    const headers = init?.headers as Record<string, string>;
    expect(headers.cookie).toContain('__Host-ap_stepup=y');
    expect(headers['x-csrf-token']).toBe('t');
  });
});

describe('pair failure text', () => {
  it('covers every failure reason the API client returns', async () => {
    const { PAIR_FAILURE_TEXT } = await import('./extension-pair.js');
    for (const r of [
      'signed_out',
      'step_up_required',
      'enroll_factor',
      'limit_reached',
      'invalid',
      'not_found',
      'unavailable',
    ]) {
      expect(Object.hasOwn(PAIR_FAILURE_TEXT, r)).toBe(true);
    }
  });

  it('unknown or prototype keys get the generic text', async () => {
    const { pairFailureText } = await import('./extension-pair.js');
    for (const r of ['constructor', '__proto__', 'toString', 'nope']) {
      expect(pairFailureText(r)).toMatch(/^Something went wrong/);
    }
    expect(pairFailureText('signed_out')).toMatch(/^Your session has ended/);
  });
});
