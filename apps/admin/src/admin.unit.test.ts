import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadConfig, parseAaguids } from './config.js';
import { esc, html } from './html.js';
import { seal, sealKey, unseal } from './seal.js';
import { ABSOLUTE_MS, IDLE_MS, newSession, readSession, sealSession } from './session.js';
import { checkSsoIdentity, createWorkOsSso, type SsoIdentity } from './sso.js';
import {
  createWebAuthn,
  FIDO_MDS_SERVER,
  hasCertificateChain,
  initFidoMetadata,
  type StoredKey,
} from './webauthn.js';
import { attestationWithChain, selfAttestation } from './webauthn.fixture.js';

const secret = randomBytes(32).toString('base64');
const AAGUID = '11111111-2222-4333-8444-555555555555';

describe('sealed values', () => {
  it('round-trips, and a different purpose, key or tampering reads as nothing', () => {
    const key = sealKey(secret, 'session');
    const token = seal(key, { a: 1 });
    expect(unseal(key, token)).toEqual({ a: 1 });
    expect(unseal(sealKey(secret, 'state'), token)).toBeNull();
    expect(unseal(sealKey(randomBytes(32).toString('base64'), 'session'), token)).toBeNull();
    // Change the last characters for certain: a fixed 'AA' leaves the token as it was one run in
    // 4096, when it already ended in 'AA'.
    const swapped = token.endsWith('AA') ? 'BB' : 'AA';
    expect(unseal(key, token.slice(0, -2) + swapped)).toBeNull();
    expect(unseal(key, 'short')).toBeNull();
  });
});

describe('admin session', () => {
  const key = sealKey(secret, 'session');
  const who = { staffId: '3f0c2a64-6f5e-4f33-9d0e-0a6d1d1f3b11', authSubject: 'sub', epoch: 0 };
  it('expires after 30 idle minutes and 8 hours in total', () => {
    const s = newSession('full', who, 1_000_000);
    const token = sealSession(key, s);
    expect(readSession(key, token, 1_000_000 + 1000)).not.toBeNull();
    expect(readSession(key, token, 1_000_000 + IDLE_MS + 1)).toBeNull();
    const busy = sealSession(key, { ...s, lastSeen: 1_000_000 + ABSOLUTE_MS });
    expect(readSession(key, busy, 1_000_000 + ABSOLUTE_MS + 1)).toBeNull();
  });
  it('rejects garbage, oversize tokens and sessions from the future', () => {
    expect(readSession(key, undefined, 1)).toBeNull();
    expect(readSession(key, 'x'.repeat(5000), 1)).toBeNull();
    expect(
      readSession(key, sealSession(key, newSession('full', who, 9_999_999_999)), 1_000),
    ).toBeNull();
  });
});

describe('sso policy', () => {
  const policy = { staffOrganizationId: 'org_staff', emailDomain: 'corp.test' };
  const ok: SsoIdentity = {
    authSubject: 'u',
    email: 'a@corp.test',
    emailVerified: true,
    organizationId: 'org_staff',
    authMethod: 'SSO',
  };
  it('accepts only a verified company address from the staff organization through SSO', () => {
    expect(checkSsoIdentity(ok, policy)).toBeNull();
    expect(checkSsoIdentity({ ...ok, organizationId: 'org_users' }, policy)).toBe(
      'wrong_organization',
    );
    expect(checkSsoIdentity({ ...ok, organizationId: null }, policy)).toBe('wrong_organization');
    expect(checkSsoIdentity({ ...ok, authMethod: 'MagicAuth' }, policy)).toBe('not_sso');
    expect(checkSsoIdentity({ ...ok, emailVerified: false }, policy)).toBe('email_unverified');
    expect(checkSsoIdentity({ ...ok, email: 'a@evil.test' }, policy)).toBe('wrong_domain');
    expect(checkSsoIdentity({ ...ok, email: 'a@corp.test.evil.test' }, policy)).toBe(
      'wrong_domain',
    );
  });
  it('builds the WorkOS URL for the staff organization and exchanges a code over HTTP', async () => {
    let sent: Record<string, unknown> = {};
    const sso = createWorkOsSso({
      clientId: 'client_1',
      apiKey: 'sk_x',
      organizationId: 'org_staff',
      redirectUri: 'https://admin.corp.test/auth/callback',
      fetch: ((_u: URL, init: RequestInit) => {
        sent = JSON.parse(init.body as string) as Record<string, unknown>;
        return Promise.resolve(
          new Response(
            JSON.stringify({
              user: { id: 'user_1', email: 'a@corp.test', email_verified: true },
              organization_id: 'org_staff',
              authentication_method: 'SSO',
            }),
          ),
        );
      }) as unknown as typeof fetch,
    });
    const u = new URL(sso.authorizationUrl('st'));
    expect(u.origin).toBe('https://api.workos.com');
    expect(u.searchParams.get('organization_id')).toBe('org_staff');
    expect(u.searchParams.get('state')).toBe('st');
    expect(await sso.exchange('code')).toMatchObject({ authSubject: 'user_1', authMethod: 'SSO' });
    expect(sent).toMatchObject({ grant_type: 'authorization_code', code: 'code' });
  });
});

describe('config', () => {
  it('parses the AAGUID list strictly and treats empty as nobody', () => {
    expect(parseAaguids(undefined)).toEqual([]);
    expect(parseAaguids(` ${AAGUID.toUpperCase()} , `)).toEqual([AAGUID]);
    expect(() => parseAaguids('not-a-uuid')).toThrow();
  });
  it('refuses a plain http admin origin in production', () => {
    const base = {
      ENV: 'prod',
      ADMIN_ORIGIN: 'http://admin.corp.test',
      STAFF_EMAIL_DOMAIN: 'corp.test',
      WORKOS_STAFF_ORG_ID: 'o',
      WORKOS_CLIENT_ID: 'c',
      WORKOS_API_KEY: 'k',
      SESSION_SECRET: randomBytes(32).toString('base64'),
      DATABASE_URL: 'postgres://x',
    };
    expect(() => loadConfig(base)).toThrow(/https/);
    expect(loadConfig({ ...base, ENV: 'dev' }).PORT).toBe(8081);
  });
});

describe('html', () => {
  it('escapes interpolated values and leaves nothing to inject', () => {
    expect(html`<p>${'<script>x</script>'}</p>`.value).toBe(
      '<p>&lt;script&gt;x&lt;/script&gt;</p>',
    );
    expect(esc(`"'&`)).toBe('&quot;&#39;&amp;');
    expect(html`${[html`<b>${'<'}</b>`, '<i>']}`.value).toBe('<b>&lt;</b>&lt;i&gt;');
  });
});

describe('webauthn policy', () => {
  const info = (over: Record<string, unknown> = {}) => ({
    verified: true,
    registrationInfo: {
      fmt: 'packed',
      attestationObject: attestationWithChain(),
      aaguid: AAGUID,
      userVerified: true,
      credential: {
        id: 'cred',
        publicKey: new Uint8Array([1, 2, 3]),
        counter: 0,
        transports: ['usb'],
      },
      ...over,
    },
  });
  const make = (reg: unknown, allowed: readonly string[] = [AAGUID]) =>
    createWebAuthn({
      rpId: 'admin.corp.test',
      rpName: 'x',
      origin: 'https://admin.corp.test',
      allowedAaguids: allowed,
      lib: { verifyRegistrationResponse: () => Promise.resolve(reg) } as never,
    });
  it('accepts a direct attestation from an allowlisted security key', async () => {
    const res = await make(info()).verifyRegistration({}, 'c');
    expect(res).toMatchObject({
      ok: true,
      key: { credentialId: 'cred', aaguid: AAGUID, publicKey: 'AQID' },
    });
  });
  it('refuses none attestation, missing user verification, other AAGUIDs and an empty allowlist', async () => {
    expect(await make(info({ fmt: 'none' })).verifyRegistration({}, 'c')).toEqual({
      ok: false,
      reason: 'no_attestation',
    });
    expect(await make(info({ userVerified: false })).verifyRegistration({}, 'c')).toEqual({
      ok: false,
      reason: 'no_user_verification',
    });
    expect(
      await make(info({ aaguid: '99999999-2222-4333-8444-555555555555' })).verifyRegistration(
        {},
        'c',
      ),
    ).toEqual({ ok: false, reason: 'aaguid_not_allowed' });
    expect(await make(info(), []).verifyRegistration({}, 'c')).toEqual({
      ok: false,
      reason: 'aaguid_not_allowed',
    });
    expect(await make({ verified: false }).verifyRegistration({}, 'c')).toEqual({
      ok: false,
      reason: 'not_verified',
    });
  });
  it('refuses self attestation and a missing or broken attestation object', async () => {
    for (const attestationObject of [selfAttestation(), undefined, new Uint8Array([0xff])]) {
      expect(await make(info({ attestationObject })).verifyRegistration({}, 'c')).toEqual({
        ok: false,
        reason: 'no_certificate_chain',
      });
    }
    expect(hasCertificateChain(attestationWithChain())).toBe(true);
  });
  it('puts the library metadata service in strict mode, and fails when it cannot load', async () => {
    const calls: unknown[] = [];
    await initFidoMetadata(undefined, {
      initialize: (o) => {
        calls.push(o);
        return Promise.resolve();
      },
    });
    expect(calls).toEqual([{ mdsServers: [FIDO_MDS_SERVER], verificationMode: 'strict' }]);
    await expect(
      initFidoMetadata(['https://mds.test/'], {
        initialize: () => Promise.reject(new Error('down')),
      }),
    ).rejects.toThrow('down');
    await expect(initFidoMetadata([], { initialize: () => Promise.resolve() })).rejects.toThrow();
  });
  it('treats a library error as a refusal and ignores a credential that is not registered', async () => {
    const throwing = createWebAuthn({
      rpId: 'a',
      rpName: 'x',
      origin: 'https://a',
      allowedAaguids: [],
      lib: {
        verifyRegistrationResponse: () => Promise.reject(new Error('bad')),
        verifyAuthenticationResponse: () => Promise.reject(new Error('bad')),
      } as never,
    });
    expect(await throwing.verifyRegistration({}, 'c')).toEqual({
      ok: false,
      reason: 'not_verified',
    });
    const keys: StoredKey[] = [
      { credentialId: 'k1', publicKey: 'AQID', aaguid: AAGUID, signCount: 1, transports: [] },
    ];
    expect(await throwing.verifyAuthentication({ id: 'other' }, 'c', keys)).toEqual({ ok: false });
    expect(await throwing.verifyAuthentication({ id: 'k1' }, 'c', keys)).toEqual({ ok: false });
  });
});
