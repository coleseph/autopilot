import { beforeEach, describe, expect, it, vi } from 'vitest';

const beginPhoneFlow = vi.fn();
vi.mock('../../../lib/inbox-api.js', () => ({ beginPhoneFlow }));
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));

const { GET } = await import('./route.js');
const { NextRequest } = await import('next/server');

const TICKET = 'T'.repeat(32);
const COOKIE = 'C'.repeat(43);
const call = (qs: string) => GET(new NextRequest(`https://app.test/m/gmail-start${qs}`));

beforeEach(() => {
  beginPhoneFlow.mockReset();
});

describe('phone Gmail start (T-926)', () => {
  it('trades the ticket, sets the flow cookie and redirects to Google', async () => {
    beginPhoneFlow.mockResolvedValue({
      ok: true,
      value: { googleUrl: 'https://accounts.google.com/o/oauth2/v2/auth?x=1', flowCookie: COOKIE },
    });
    const res = await call(`?t=${TICKET}`);
    expect(res.status).toBe(303);
    expect(res.headers.get('location')).toBe('https://accounts.google.com/o/oauth2/v2/auth?x=1');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const set = res.headers.get('set-cookie') ?? '';
    expect(set).toContain(`__Host-ap_gmail_flow=${COOKIE}`);
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/Secure/i);
    expect(set).toMatch(/SameSite=lax/i);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(/Max-Age=600/);
    expect(beginPhoneFlow).toHaveBeenCalledWith({}, TICKET);
  });

  it('never redirects anywhere but Google, whatever the API returns', async () => {
    for (const googleUrl of [
      'https://evil.example/o/oauth2/v2/auth',
      'https://accounts.google.com.evil.example/x',
      'http://accounts.google.com/x',
    ]) {
      beginPhoneFlow.mockResolvedValue({ ok: true, value: { googleUrl, flowCookie: COOKIE } });
      const res = await call(`?t=${TICKET}`);
      expect(res.headers.get('location')).toBe('/m/gmail-refused');
      expect(res.headers.get('set-cookie')).toBeNull();
    }
  });

  it('shows the one refusal page, with no cookie, when the ticket is bad or the API refuses it', async () => {
    for (const qs of ['', '?t=short', `?t=${TICKET}`]) {
      beginPhoneFlow.mockResolvedValue({ ok: false, reason: 'forbidden' });
      const res = await call(qs);
      expect(res.status).toBe(303);
      expect(res.headers.get('location')).toBe('/m/gmail-refused');
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect(beginPhoneFlow).toHaveBeenCalledTimes(1);
  });
});
