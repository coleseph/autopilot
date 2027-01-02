import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

const get = (path: string, cookie?: string) =>
  proxy(new NextRequest(`https://autopilot.test${path}`, cookie ? { headers: { cookie } } : {}));

describe('T-867 AC 5: / for a visitor and for a signed-in person', () => {
  it('shows the landing page chat to a visitor with no session', () => {
    const res = get('/');
    expect(res.headers.get('x-middleware-rewrite')).toBe('https://autopilot.test/start');
  });

  it('leaves Today to a signed-in person', () => {
    const res = get('/', '__Host-ap_session=abc');
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('rewrites nothing else', () => {
    expect(get('/login').headers.get('x-middleware-rewrite')).toBeNull();
    expect(get('/applications').headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('still sets the security headers on the rewritten page', () => {
    expect(get('/').headers.get('content-security-policy')).toContain("default-src 'self'");
  });
});
