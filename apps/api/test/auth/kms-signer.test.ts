/** T-890: device tokens signed by an asymmetric KMS key, its published keys, rotation and failure. */
import { createHash, createPublicKey, randomBytes } from 'node:crypto';
import { AppError } from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { signJwt, verifyJwt } from '../../src/auth/jwt';
import {
  connectKmsSigner as connect,
  deferredKmsSigner,
  derToRaw,
  keyThumbprint,
  TokenKeyError,
  TokenSigningError,
  type KmsSignerOptions,
} from '../../src/auth/kms-signer';
import { derSignature, FakeTokenKms } from '../fake-token-kms';
import { errorCode, Jar, makeStack, person, request, signInWithStepUp } from './flow';

const onFailure = () => undefined;
const connectKmsSigner = (o: Omit<KmsSignerOptions, 'onFailure'> & Partial<KmsSignerOptions>) =>
  connect({ onFailure, ...o });
const NOW = 1_800_000_000;
const TTL = 900;
const OPTS = { audience: 'aud', issuer: 'iss', nowSeconds: NOW };
const claims = { aud: 'aud', iss: 'iss', sub: 'u1', iat: NOW, exp: NOW + TTL };

describe('the KMS token signer', () => {
  it('signs a token that verifies against the published keys, by key id (T-890 AC 2)', async () => {
    const { signer, keys } = await connectKmsSigner({
      client: new FakeTokenKms('k1'),
      keyId: 'k1',
    });
    // Many signatures, so short and high-bit integers in the DER form are met too.
    for (let i = 0; i < 200; i++) {
      const token = await signJwt(signer, { ...claims, jti: String(i) });
      expect(verifyJwt(token, keys, OPTS)).toMatchObject({ jti: String(i) });
    }
    expect([...keys.publicKeys.keys()]).toEqual([signer.kid]);
    const other = await connectKmsSigner({ client: new FakeTokenKms('k1'), keyId: 'k1' });
    expect(verifyJwt(await signJwt(other.signer, claims), keys, OPTS)).toBeNull();
  });

  it('takes the key id from the key itself (RFC 7638)', () => {
    // The key of RFC 7515 appendix A.3; the expected value is computed from RFC 7638's definition.
    const jwk = {
      kty: 'EC',
      crv: 'P-256',
      x: 'f83OJ3D2xF1Bg8vub9tLe1gHMzV76e8Tus9uPHvRVEU',
      y: 'x_FEzRu9m36HLN_tue659LNpXW6pCyStikYjKIWI5a0',
    };
    const canonical = `{"crv":"P-256","kty":"EC","x":"${jwk.x}","y":"${jwk.y}"}`;
    expect(keyThumbprint(createPublicKey({ key: jwk, format: 'jwk' }))).toBe(
      createHash('sha256').update(canonical).digest('base64url'),
    );
  });

  it('accepts a token signed before a rotation until it expires, through every step (T-890 AC 2)', async () => {
    const client = new FakeTokenKms('old', 'new');
    const step = (keyId: string, publishedKeyIds: string[]) =>
      connectKmsSigner({ client, keyId, publishedKeyIds });
    const before = await step('old', []);
    const published = await step('old', ['new']);
    const switched = await step('new', ['old']);
    const after = await step('new', []);
    const oldToken = await signJwt(before.signer, claims);
    const newToken = await signJwt(switched.signer, claims);
    expect(switched.signer.kid).not.toBe(before.signer.kid);

    // Tasks of two neighbouring steps run side by side during a deploy: each takes the other's.
    expect(verifyJwt(await signJwt(published.signer, claims), before.keys, OPTS)).not.toBeNull();
    expect(verifyJwt(newToken, published.keys, OPTS)).not.toBeNull();
    expect(verifyJwt(oldToken, switched.keys, OPTS)).not.toBeNull();
    expect(verifyJwt(newToken, after.keys, OPTS)).not.toBeNull();
    // It still ends when it expires, and dropping the key ends it at once.
    const late = { ...OPTS, nowSeconds: NOW + TTL + 60 };
    expect(verifyJwt(oldToken, switched.keys, late)).toBeNull();
    expect(verifyJwt(oldToken, after.keys, OPTS)).toBeNull();
  });

  it('refuses with a typed error when KMS fails, and never tries another key (T-890 AC 4)', async () => {
    const client = new FakeTokenKms('k1', 'k2');
    const failed = vi.fn();
    const { signer } = await connectKmsSigner({
      client,
      keyId: 'k1',
      publishedKeyIds: ['k2'],
      onFailure: failed,
    });
    client.signError = Object.assign(new Error('arn:aws:kms:secret-detail'), {
      name: 'KMSInternalException',
    });
    const err = await signJwt(signer, claims).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TokenSigningError);
    expect(err).toBeInstanceOf(AppError);
    expect(err).toMatchObject({ code: 'unavailable' });
    expect((err as Error).message).not.toContain('arn');
    expect(failed.mock.calls).toEqual([['KMSInternalException']]);
    expect(new Set(client.signedWith)).toEqual(new Set(['k1']));
  });

  it('refuses a signature of another key, such as after an alias was moved (T-890 AC 4)', async () => {
    const client = new FakeTokenKms('k1');
    const { signer } = await connectKmsSigner({ client, keyId: 'k1' });
    client.setKey('k1');
    await expect(signJwt(signer, claims)).rejects.toBeInstanceOf(TokenSigningError);
  });

  it('fails the boot when it may not sign, or a key is missing or of another kind', async () => {
    const noSign = new FakeTokenKms('k1');
    noSign.signError = new Error('AccessDeniedException');
    await expect(connectKmsSigner({ client: noSign, keyId: 'k1' })).rejects.toThrow();
    const client = new FakeTokenKms('k1');
    await expect(connectKmsSigner({ client, keyId: 'gone' })).rejects.toThrow();
    await expect(
      connectKmsSigner({ client, keyId: 'k1', publishedKeyIds: ['gone'] }),
    ).rejects.toThrow();
    client.keySpec = 'ECC_NIST_P384';
    await expect(connectKmsSigner({ client, keyId: 'k1' })).rejects.toBeInstanceOf(TokenKeyError);
  });

  it('signs and accepts nothing until KMS has answered', async () => {
    const wired = deferredKmsSigner({ client: new FakeTokenKms('k1'), keyId: 'k1', onFailure });
    await expect(signJwt(wired.signer, claims)).rejects.toBeInstanceOf(TokenSigningError);
    expect(wired.keys.publicKeys.size).toBe(0);
    await wired.ready;
    const token = await signJwt(wired.signer, claims);
    expect(verifyJwt(token, wired.keys, OPTS)).not.toBeNull();
  });
});

describe('derToRaw', () => {
  it('pads short integers and drops the sign byte', () => {
    const high = 1n << 255n;
    expect(derToRaw(derSignature(1n, high)).toString('hex')).toBe(
      `${'0'.repeat(63)}1${'8'.padEnd(64, '0')}`,
    );
  });

  it.each([
    ['empty', ''],
    ['no sequence', '3106020101020101'],
    ['a wrong length', '3007020101020101'],
    ['a trailing byte', '300702010102010100'],
    ['a missing second integer', '3003020101'],
    ['an empty integer', '30050200020101'],
    ['an integer past the end', '3006020101022001'],
    ['a 33-byte integer above the field', `3026022101${'00'.repeat(32)}020101`],
  ])('refuses %s', (_name, hex) => {
    expect(() => derToRaw(Buffer.from(hex, 'hex'))).toThrow('malformed ECDSA signature');
  });
});

describe('sign-in while KMS is failing (T-890 AC 4)', () => {
  const verifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(verifier).digest('base64url');

  async function stackOnKms() {
    const client = new FakeTokenKms('k1');
    const made = await connectKmsSigner({ client, keyId: 'k1' });
    const stack = await makeStack({}, { signer: made.signer, verifierKeys: made.keys });
    const web = new Jar();
    await signInWithStepUp(stack, web, person());
    const installationId = '0190a000-0000-7000-8000-000000000001';
    const exchange = async () => {
      const res = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
        body: { codeChallenge, deviceLabel: 'Laptop' },
      });
      const { code } = res.json<{ code: string }>();
      return request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
        body: { code, codeVerifier: verifier, installationId },
      });
    };
    const refresh = (refreshToken: string) =>
      request(stack, new Jar(), 'POST', '/v1/auth/extension/refresh', { body: { refreshToken } });
    return { client, stack, exchange, refresh };
  }

  it('a refused pairing answers 503, leaves no pairing and keeps the old one', async () => {
    const { client, stack, exchange } = await stackOnKms();
    expect((await exchange()).statusCode).toBe(200);
    client.signError = new Error('KMSInternalException');
    const refused = await exchange();
    expect(refused.statusCode).toBe(503);
    expect(errorCode(refused)).toBe('unavailable');
    expect(stack.auth.pairings.rows).toHaveLength(1);
    expect(stack.auth.pairings.rows[0]?.revokedAt).toBeUndefined();
  });

  it('a refused refresh changes nothing, so the same token works later and is no reuse', async () => {
    const { client, stack, exchange, refresh } = await stackOnKms();
    const { refreshToken } = (await exchange()).json<{ refreshToken: string }>();
    client.signError = new Error('KMSInternalException');
    expect((await refresh(refreshToken)).statusCode).toBe(503);
    client.signError = undefined;
    // Past the ten-second grace: a rotation written before the failure would now look like theft.
    stack.auth.advance(60_000);
    const again = await refresh(refreshToken);
    expect(again.statusCode).toBe(200);
    const { accessToken } = again.json<{ accessToken: string }>();
    const me = await request(stack, new Jar(), 'GET', '/.well-known/jwks.json');
    const { keys } = me.json<{ keys: { kid: string }[] }>();
    const head = JSON.parse(
      Buffer.from(accessToken.split('.')[0] ?? '', 'base64url').toString(),
    ) as { kid: string };
    expect(keys.map((k) => k.kid)).toEqual([head.kid]);
  });
});

describe('GET /.well-known/jwks.json (T-890 AC 2)', () => {
  it('publishes exactly the accepted keys, public halves only, and a token verifies with them', async () => {
    const client = new FakeTokenKms('k1', 'k2');
    const made = await connectKmsSigner({ client, keyId: 'k1', publishedKeyIds: ['k2'] });
    const stack = await makeStack({}, { signer: made.signer, verifierKeys: made.keys });
    const res = await request(stack, new Jar(), 'GET', '/.well-known/jwks.json');
    expect(res.statusCode).toBe(200);
    const { keys } = res.json<{
      keys: { kty: string; crv: string; x: string; y: string; kid: string }[];
    }>();
    expect(keys).toHaveLength(2);
    for (const k of keys)
      expect(Object.keys(k).sort()).toEqual(['alg', 'crv', 'kid', 'kty', 'use', 'x', 'y']);
    const publicKeys = new Map(
      keys.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })] as const),
    );
    expect(verifyJwt(await signJwt(made.signer, claims), { publicKeys }, OPTS)).not.toBeNull();
  });
});
