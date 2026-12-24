import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { clearClientCaches } from './client-cache.js';
import { buildCsp, HSTS_VALUE, newNonce, securityHeaders } from './csp.js';
import { findSection, isActive, NAV_SECTIONS } from './nav.js';
import { scrubReport } from './scrub.js';
import { e2eSessionAllowed } from './session.js';

describe('CSP', () => {
  it('production allows scripts and styles only by nonce, with no unsafe-* sources (AC 2)', () => {
    const csp = buildCsp({ nonce: 'abc', dev: false, apiOrigin: 'https://api.example.test' });
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).toContain("script-src 'self' 'nonce-abc' 'strict-dynamic'");
    expect(csp).toContain("style-src 'self' 'nonce-abc'");
    expect(csp).toContain("connect-src 'self' https://api.example.test");
    expect(csp).toContain("media-src 'self' blob:");
    expect(csp).toContain("worker-src 'self';");
    expect(csp).toContain("manifest-src 'self';");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain('upgrade-insecure-requests');
  });
  it('development relaxes only what the dev server needs, and scripts still need the nonce', () => {
    const csp = buildCsp({ nonce: 'abc', dev: true });
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).toMatch(/script-src [^;]*'nonce-abc'/);
    expect(csp).not.toMatch(/script-src [^;]*unsafe-inline/);
  });
  it('allows no third-party origins (no scripts or trackers, T-005 S1)', () => {
    const csp = buildCsp({ nonce: 'n', dev: false });
    expect(csp).not.toMatch(/https?:\/\//);
  });
  it('nonces are 128 random bits and differ per call', () => {
    const a = newNonce();
    expect(atob(a)).toHaveLength(16);
    expect(newNonce()).not.toBe(a);
  });
  it('sets the standard security headers', () => {
    expect(securityHeaders()).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'strict-origin-when-cross-origin',
    });
  });
});

describe('navigation (AC 3)', () => {
  it('has the eleven sections of doc 07 section 2 in order', () => {
    expect(NAV_SECTIONS.map((s) => s.label)).toEqual([
      'Today',
      'Jobs',
      'Applications',
      'Interviews',
      'Profiles',
      'Experience',
      'Answers',
      'Inbox',
      'Insights',
      'Agents',
      'Settings',
    ]);
  });
  it('Today is the home page and the rest live at /slug', () => {
    expect(NAV_SECTIONS[0]?.href).toBe('/');
    expect(NAV_SECTIONS.slice(1).every((s) => s.href === `/${s.slug}`)).toBe(true);
  });
  it('matches the spec table row by row', () => {
    const spec = readFileSync(
      fileURLToPath(new URL('../../../../docs/plan/07_UX_SPEC.md', import.meta.url)),
      'utf8',
    );
    const rows = [...spec.matchAll(/^\| \*\*([^*]+)\*\*/gm)].map((m) =>
      m[1]?.replace(' (home)', ''),
    );
    expect(NAV_SECTIONS.map((s) => s.label)).toEqual(rows.slice(0, NAV_SECTIONS.length));
  });
  it('finds sections and marks the active link', () => {
    expect(findSection('jobs')?.label).toBe('Jobs');
    expect(findSection('today')).toBeUndefined();
    expect(findSection('nope')).toBeUndefined();
    expect(isActive('/', '/')).toBe(true);
    expect(isActive('/', '/jobs')).toBe(false);
    expect(isActive('/jobs', '/jobs/123')).toBe(true);
    expect(isActive('/jobs', '/jobsite')).toBe(false);
  });
});

describe('client storage hygiene (TM-WEB-04)', () => {
  it('logout clears local, session, IndexedDB and Cache storage', async () => {
    const calls: string[] = [];
    await clearClientCaches({
      localStorage: { clear: () => calls.push('local') },
      sessionStorage: { clear: () => calls.push('session') },
      indexedDB: {
        databases: () => Promise.resolve([{ name: 'a' }, { name: undefined }, { name: 'b' }]),
        deleteDatabase: (n) => calls.push(`idb:${n}`),
      },
      caches: {
        keys: () => Promise.resolve(['c1']),
        delete: (n) => {
          calls.push(`cache:${n}`);
          return Promise.resolve(true);
        },
      },
    });
    expect(calls).toEqual(['local', 'session', 'idb:a', 'idb:b', 'cache:c1']);
  });
  it('tolerates browsers without some stores', async () => {
    await expect(clearClientCaches({})).resolves.toBeUndefined();
  });
  it('no source file outside client-cache.ts and the sign-out button reads or writes browser storage', () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && !name.includes('.test.')) files.push(p);
      }
    };
    walk(root);
    const offenders = files.filter(
      (f) =>
        /\b(localStorage|sessionStorage|indexedDB)\b/.test(readFileSync(f, 'utf8')) &&
        !/client-cache\.ts$|sign-out-button\.tsx$/.test(f),
    );
    expect(offenders).toEqual([]);
  });
});

describe('error report scrubbing (TM-WEB-05)', () => {
  it('drops request data, user, breadcrumbs and extras, and masks sensitive strings', () => {
    const out = scrubReport({
      message: 'failed for jane.doe@example.com with Bearer abcdefghijklmnop',
      level: 'error',
      request: { url: 'https://app.example.test/jobs?email=jane@example.com#x', cookies: 'sid=1' },
      user: { email: 'jane.doe@example.com', ip_address: '1.2.3.4' },
      breadcrumbs: [{ message: 'clicked jane@example.com' }],
      extra: { ssn: '123-45-6789' },
      exception: { values: [{ type: 'TypeError', value: 'call 555-123-4567 failed' }] },
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain('jane');
    expect(text).not.toContain('abcdefghijklmnop');
    expect(text).not.toContain('555-123-4567');
    expect(text).not.toContain('123-45-6789');
    expect(text).not.toContain('sid=1');
    expect(out).not.toHaveProperty('user');
    expect(out).not.toHaveProperty('request');
    expect(out.url).toBe('https://app.example.test/jobs');
    expect(out.level).toBe('error');
  });
});

describe('test-session gate', () => {
  it('needs the flag and an explicit non-prod environment', () => {
    expect(e2eSessionAllowed({ AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'test' })).toBe(true);
    expect(e2eSessionAllowed({ AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'local' })).toBe(true);
    expect(e2eSessionAllowed({ AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'prod' })).toBe(false);
    expect(e2eSessionAllowed({ AUTOPILOT_E2E_SESSION: '1', AUTOPILOT_ENV: 'staging' })).toBe(false);
    expect(e2eSessionAllowed({ AUTOPILOT_E2E_SESSION: '1' })).toBe(false);
    expect(e2eSessionAllowed({ AUTOPILOT_ENV: 'test' })).toBe(false);
  });
});

describe('HSTS and violation reports (T-804)', () => {
  it('names the API report route in a production CSP, and not in development or with no API origin (T-804 AC 2)', () => {
    const csp = buildCsp({ nonce: 'n', dev: false, apiOrigin: 'https://api.example.test' });
    expect(csp).toContain('report-uri https://api.example.test/v1/csp-report');
    expect(
      buildCsp({ nonce: 'n', dev: true, apiOrigin: 'https://api.example.test' }),
    ).not.toContain('report-uri');
    expect(buildCsp({ nonce: 'n', dev: false })).not.toContain('report-uri');
  });

  it('keeps no unsafe-inline or unsafe-eval with the report directive added (T-804 AC 4)', () => {
    const csp = buildCsp({ nonce: 'n', dev: false, apiOrigin: 'https://api.example.test' });
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('sends Strict-Transport-Security on every path of a production build, and not otherwise (T-804 AC 1)', async () => {
    const config = (await import('../../next.config.js')).default;
    const headersFor = async (env: string) => {
      vi.stubEnv('NODE_ENV', env);
      const rules = await (config.headers?.() ?? Promise.resolve([]));
      vi.unstubAllEnvs();
      return rules.filter((r) =>
        r.headers.some((h) => h.key.toLowerCase() === 'strict-transport-security'),
      );
    };
    const prod = await headersFor('production');
    expect(prod).toHaveLength(1);
    expect(prod[0]?.source).toBe('/:path*');
    expect(prod[0]?.headers).toEqual([{ key: 'Strict-Transport-Security', value: HSTS_VALUE }]);
    expect(HSTS_VALUE).toBe('max-age=63072000; includeSubDomains');
    expect(await headersFor('development')).toEqual([]);
    expect(await headersFor('test')).toEqual([]);
  });
});
