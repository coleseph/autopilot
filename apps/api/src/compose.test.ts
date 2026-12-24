/** T-701: the composition root fails closed in prod even if a config slipped past validation. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { composeApi, CompositionError } from './compose';
import { loadBootConfig, type BootConfig } from './config';

const k = (name: string) => `${name}-`.padEnd(40, 'k');
const LOCAL: BootConfig = loadBootConfig({
  ENV: 'test',
  DATABASE_URL: 'postgres://autopilot@127.0.0.1:1/none',
  API_ORIGIN: 'http://localhost:8080',
  AUTH_PROVIDER: 'fake',
  AUTH_GRANT_KEY: k('grant'),
  AUTH_CSRF_KEY: k('csrf'),
  AUTH_CONTEXT_KEY: k('context'),
  AUTH_REFRESH_PEPPER: k('pepper'),
  AUTH_COUNTER_KEY: k('counter'),
  LOG_LEVEL: 'error',
});

describe('composeApi guards (T-701)', () => {
  it.each(['staging', 'prod'] as const)('refuses every dev stand-in when ENV=%s', (env) => {
    expect(() => composeApi({ ...LOCAL, ENV: env })).toThrow(CompositionError);
  });

  it('refuses prod token signing until the KMS signer exists', () => {
    const prod: BootConfig = {
      ...LOCAL,
      ENV: 'prod',
      AUTH_PROVIDER: 'workos',
      KMS_DATA_KEY_ID: 'alias/autopilot/prod/data',
      AWS_REGION: 'us-east-1',
      WORKOS_API_KEY: 'workos-key-0123456789',
      WORKOS_CLIENT_ID: 'client_0123456789',
      WORKOS_COOKIE_PASSWORD: k('cookie'),
      AUTH_SIGNING_KMS_KEY_ID: 'alias/autopilot/prod/token',
    };
    expect(() => composeApi(prod)).toThrow(/KMS token signer/);
  });

  it('builds the full dev/test graph with every fallback named', () => {
    const composed = composeApi(LOCAL);
    expect(composed.fallbacks).toEqual([
      'local-kms',
      'memory-kv',
      'fake-auth',
      'ephemeral-signing-key',
      'ephemeral-email-fingerprint-key',
      'memory-object-store',
      'ephemeral-contact-key',
      'ephemeral-notify-key',
    ]);
    expect(composed.integrations).toEqual({ gmail: false, stripe: false });
    // T-510 CO-8: the bulk revocation floors are always wired (database-backed, fail closed).
    expect(composed.deps.auth.floors).toBeTypeOf('function');
    // T-705 D6: optional on Database for test fakes, but the real root must wire it, or every user
    // looks inactive to the match fan-out's 30-day filter.
    expect(typeof composed.deps.db.markActive).toBe('function');
    return composed.close();
  });

  it("sends the provider back to the web app's /auth/callback, the route that exists", () => {
    const composed = composeApi({ ...LOCAL, WEB_ORIGIN: 'http://localhost:3000' });
    expect(composed.deps.auth.redirectUri).toBe('http://localhost:3000/auth/callback');
    return composed.close();
  });

  it('with AUTH_DEV_EMAIL, the fake provider signs in straight back at the callback', async () => {
    const composed = composeApi({ ...LOCAL, AUTH_DEV_EMAIL: 'dev@example.test' });
    const { provider, redirectUri } = composed.deps.auth;
    const url = new URL(provider.authorizationUrl({ state: 's1', redirectUri, maxAgeZero: false }));
    expect(`${url.origin}${url.pathname}`).toBe(redirectUri);
    expect(url.searchParams.get('state')).toBe('s1');
    const signIn = await provider.authenticateWithCode(url.searchParams.get('code') ?? '', {
      ip: '127.0.0.1',
      userAgent: 'test',
    });
    expect(signIn.user).toMatchObject({ email: 'dev@example.test', emailVerified: true });
    return composed.close();
  });

  it('with AUTH_DEV_USER_FILE, each sign-in is the user the file names, else AUTH_DEV_EMAIL (T-810)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dev-user-'));
    const file = join(dir, 'user');
    const composed = composeApi({
      ...LOCAL,
      AUTH_DEV_EMAIL: 'dev@example.test',
      AUTH_DEV_USER_FILE: file,
    });
    const { provider, redirectUri } = composed.deps.auth;
    const signInNow = async () => {
      const url = new URL(
        provider.authorizationUrl({ state: 's', redirectUri, maxAgeZero: false }),
      );
      return (
        await provider.authenticateWithCode(url.searchParams.get('code') ?? '', {
          ip: '127.0.0.1',
          userAgent: 'test',
        })
      ).user;
    };
    // No file yet: the default user.
    expect((await signInNow()).email).toBe('dev@example.test');
    writeFileSync(file, 'Second@Example.test\n');
    const second = await signInNow();
    expect(second).toMatchObject({ email: 'second@example.test', emailVerified: true });
    // The same address is the same provider user every time.
    expect((await signInNow()).id).toBe(second.id);
    writeFileSync(file, 'not an address');
    expect((await signInNow()).email).toBe('dev@example.test');
    rmSync(dir, { recursive: true, force: true });
    return composed.close();
  });
});
