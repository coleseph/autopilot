import { beforeEach, describe, expect, it, vi } from 'vitest';

const requireSession = vi.fn();
const completeConnect = vi.fn();
const stashPhoneCallback = vi.fn();
vi.mock('../../../../lib/session.js', () => ({ requireSession }));
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/inbox-api.js', () => ({ completeConnect, stashPhoneCallback }));

const { GET } = await import('./route.js');
const { NextRequest } = await import('next/server');

const PHONE = `m.${'S'.repeat(32)}`;
const WEB = 'W'.repeat(32);
const COOKIE = 'C'.repeat(43);
const NONCE = 'N'.repeat(43);
const call = (qs: string, cookie?: string) =>
  GET(
    new NextRequest(`https://app.test/inbox/callback${qs}`, {
      headers: cookie === undefined ? {} : { cookie: `__Host-ap_gmail_flow=${cookie}` },
    }),
  );

beforeEach(() => {
  requireSession.mockReset();
  completeConnect.mockReset();
  stashPhoneCallback.mockReset();
});

describe('Gmail callback, phone branch (T-926)', () => {
  it('T-926 AC 1: hands the code and the flow cookie to the API, clears the cookie and returns to the app link', async () => {
    stashPhoneCallback.mockResolvedValue({ ok: true, value: { returnNonce: NONCE } });
    const res = await call(`?code=abc&state=${PHONE}`, COOKIE);
    expect(requireSession).not.toHaveBeenCalled();
    expect(stashPhoneCallback).toHaveBeenCalledWith(
      {},
      { state: PHONE, code: 'abc', flowCookie: COOKIE },
    );
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe(`/m/gmail-return?r=${NONCE}`);
    expect(res.headers.get('location')).not.toContain('abc');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('set-cookie')).toMatch(/__Host-ap_gmail_flow=;.*Max-Age=0/);
  });

  it('T-926 AC 2: a declined consent is handed over as declined, with no code', async () => {
    stashPhoneCallback.mockResolvedValue({ ok: true, value: { returnNonce: NONCE } });
    const res = await call(`?error=access_denied&state=${PHONE}`, COOKIE);
    expect(stashPhoneCallback).toHaveBeenCalledWith(
      {},
      { state: PHONE, declined: true, flowCookie: COOKIE },
    );
    expect(res.headers.get('location')).toBe(`/m/gmail-return?r=${NONCE}`);
  });

  it('T-926 AC 1: no flow cookie (the victim browser) means no call to the API and the refusal page', async () => {
    for (const cookie of [undefined, 'short']) {
      const res = await call(`?code=abc&state=${PHONE}`, cookie);
      expect(res.headers.get('location')).toBe('/m/gmail-refused');
    }
    expect(stashPhoneCallback).not.toHaveBeenCalled();
  });

  it('T-926 AC 1: an API refusal shows the refusal page', async () => {
    stashPhoneCallback.mockResolvedValue({ ok: false, reason: 'forbidden' });
    const res = await call(`?code=abc&state=${PHONE}`, COOKIE);
    expect(res.headers.get('location')).toBe('/m/gmail-refused');
  });

  it('a web state still needs the web session and goes the old way', async () => {
    completeConnect.mockResolvedValue({ ok: true, value: {} });
    const res = await call(`?code=abc&state=${WEB}`);
    expect(requireSession).toHaveBeenCalledTimes(1);
    expect(stashPhoneCallback).not.toHaveBeenCalled();
    expect(res.headers.get('location')).toBe('/inbox?notice=connected');
  });
});
