/** T-701: the composition root fails closed in prod even if a config slipped past validation. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { FakeTokenKms } from '../test/fake-token-kms';
import { signJwt, verifyJwt } from './auth/jwt';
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

  const versioned = `1:${Buffer.alloc(32, 7).toString('base64')}`;
  const TOKEN_KEY = 'alias/autopilot/prod/token-signing-1';
  /** Everything a prod task gets, through the real boot validation. */
  const prodConfig = (): BootConfig =>
    loadBootConfig({
      ENV: 'prod',
      AUTOPILOT_ENV: 'prod',
      DATABASE_URL: 'postgres://autopilot@127.0.0.1:1/none',
      API_ORIGIN: 'https://api.example.test',
      WEB_ORIGIN: 'https://app.example.test',
      AWS_REGION: 'us-east-1',
      AUTH_PROVIDER: 'workos',
      WORKOS_API_KEY: 'workos-key-0123456789',
      WORKOS_CLIENT_ID: 'client_0123456789',
      WORKOS_COOKIE_PASSWORD: k('cookie'),
      AUTH_GRANT_KEY: k('grant'),
      AUTH_CSRF_KEY: k('csrf'),
      AUTH_CONTEXT_KEY: k('context'),
      AUTH_REFRESH_PEPPER: k('pepper'),
      AUTH_COUNTER_KEY: k('counter'),
      KMS_DATA_KEY_ID: 'alias/autopilot/prod/data',
      S3_QUARANTINE_BUCKET: 'autopilot-prod-quarantine',
      S3_DOCUMENTS_BUCKET: 'autopilot-prod-documents',
      CONTACT_KEYS: versioned,
      NOTIFY_KEYS: versioned,
      EMAIL_FINGERPRINT_KEYS: versioned,
      CLIENT_ASSERTION_KEYS: versioned,
      KV_URL: 'rediss://127.0.0.1:1',
      KV_KEY_SECRET: k('kv'),
      KV_USER: 'autopilot-prod-api',
      KV_CACHE_NAME: 'autopilot-prod-kv',
      MOBILE_REDIRECT_URIS: 'none',
      AUTH_SIGNING_KMS_KEY_ID: TOKEN_KEY,
    });

  it('composes with production settings and signs with KMS, no stand-in used (T-890 AC 1)', async () => {
    const composed = composeApi(prodConfig(), { tokenKms: new FakeTokenKms(TOKEN_KEY) });
    expect(composed.fallbacks).toEqual([]);
    const { signer, verifierKeys } = composed.deps.auth;
    await vi.waitFor(() => {
      expect(verifierKeys.publicKeys.size).toBe(1);
    });
    const iat = Math.floor(Date.now() / 1000);
    const token = await signJwt(signer, { aud: 'a', iss: 'i', iat, exp: iat + 60 });
    const opts = { audience: 'a', issuer: 'i', nowSeconds: iat };
    expect(verifyJwt(token, verifierKeys, opts)).toMatchObject({ aud: 'a' });
    await composed.close();
  });

  it('fails the boot, naming no key, when KMS refuses the signing key (T-890 AC 4)', async () => {
    const composed = composeApi(
      { ...LOCAL, AUTH_SIGNING_KMS_KEY_ID: 'alias/gone', AWS_REGION: 'us-east-1' },
      { tokenKms: new FakeTokenKms(TOKEN_KEY) },
    );
    await expect(composed.ready).rejects.toThrow(
      new CompositionError('the token signing key could not be used'),
    );
    await composed.close();
  });

  it('refuses prod without a KMS signing key, or without the shared store, past validation (T-890 AC 1)', () => {
    const noKey = { ...prodConfig(), AUTH_SIGNING_KMS_KEY_ID: undefined };
    expect(() => composeApi(noKey)).toThrow(/signs tokens with a KMS key only/);
    const pem = '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----';
    expect(() => composeApi({ ...noKey, AUTH_SIGNING_KEY_PEM: pem })).toThrow(/KMS key only/);
    const noKv = { ...prodConfig(), KV_URL: undefined };
    const tokenKms = new FakeTokenKms(TOKEN_KEY);
    expect(() => composeApi(noKv, { tokenKms })).toThrow(/per-process KV store/);
  });

  it('builds the full dev/test graph with every fallback named', () => {
    const composed = composeApi(LOCAL);
    expect(composed.fallbacks).toEqual([
      'local-kms',
      'ephemeral-signing-key',
      'memory-kv',
      'fake-auth',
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
