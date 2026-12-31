/**
 * T-803 (audit 2 F-28): a deletion request revokes every other session and every extension token,
 * through the real composition root over real Postgres. The privacy service took `revokeSessions`
 * as an optional hook the root never supplied, so a person asking for deletion on a stolen or shared
 * session left that session live for the whole grace period.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { composeApi, type ComposedApi } from './compose';
import { loadBootConfig } from './config';
import { FakeProvider } from './auth/fake-provider';
import { completePairing, refresh, startPairing, verifyAccessToken } from './auth/extension-tokens';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const k = (name: string) => `${name}-`.padEnd(40, 'k');
const IDP = 'user_t803';

describe.skipIf(DATABASE_URL === undefined)('deletion revokes access (T-803)', () => {
  let tdb: TestDatabase;
  let composed: ComposedApi;
  let provider: FakeProvider;
  let userId = '';
  const q = (text: string, params: unknown[] = []) => tdb.pool.query(text, params);

  const signIn = async (n: number) => {
    provider.script(`code-${String(n)}`, {
      user: { id: IDP, email: 't803@example.test', emailVerified: true },
      authMethod: 'other',
    });
    return provider.authenticateWithCode(`code-${String(n)}`, {
      ip: '203.0.113.9',
      userAgent: 'ua',
    });
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    composed = composeApi(
      loadBootConfig({
        ENV: 'test',
        DATABASE_URL: new URL(`/${tdb.name}`, DATABASE_URL).href,
        API_ORIGIN: 'http://localhost:8080',
        AUTH_PROVIDER: 'fake',
        PUBLIC_SIGNUP: 'true',
        AUTH_GRANT_KEY: k('grant'),
        AUTH_CSRF_KEY: k('csrf'),
        AUTH_CONTEXT_KEY: k('context'),
        AUTH_REFRESH_PEPPER: k('pepper'),
        AUTH_COUNTER_KEY: k('counter'),
        LOG_LEVEL: 'error',
      }),
    );
    if (!(composed.deps.auth.provider instanceof FakeProvider)) throw new Error('fake provider');
    provider = composed.deps.auth.provider;
    provider.registerUser({ id: IDP, email: 't803@example.test', emailVerified: true });
    userId = await composed.deps.auth.identities.createUser({
      providerUserId: IDP,
      email: 't803@example.test',
    });
  }, 60_000);
  afterAll(async () => {
    await composed.close();
    await tdb.drop();
  });

  it('revokes the other sessions and the extension tokens, and keeps the requesting session', async () => {
    const a = await signIn(1);
    const b = await signIn(2);
    const c = await signIn(3);
    const s = composed.deps.auth;
    const verifier = randomBytes(32).toString('base64url');
    const { code } = await startPairing(s, {
      userId,
      codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
      deviceLabel: 'Laptop',
    });
    const pair = await completePairing(s, code, verifier, 'trace-t803');
    // Warm the pairing cache: the token is live right now.
    expect(await verifyAccessToken(s, pair.accessToken)).not.toBeNull();

    await composed.deps.privacy.requestDeletion(userId, { sessionId: a.session.sid });

    // The requesting session still loads (it needs the status and cancel screens)...
    expect(await provider.loadSession(a.sealedSession)).not.toBeNull();
    // ...and every other session is refused on its next request.
    expect(await provider.loadSession(b.sealedSession)).toBeNull();
    expect(await provider.loadSession(c.sealedSession)).toBeNull();
    // The extension token stops at once, even with a warm cache, and its refresh token is dead.
    expect(await verifyAccessToken(s, pair.accessToken)).toBeNull();
    await expect(refresh(s, pair.refreshToken, 'trace-t803')).rejects.toThrow();
    // Each revoked session is audited, by session id only.
    const audited = await q(
      "SELECT target_id FROM audit_events WHERE user_id = $1 AND action = 'auth.session.revoke'",
      [userId],
    );
    expect(audited.rows.map((r: { target_id: string }) => r.target_id).sort()).toEqual(
      [b.session.sid, c.session.sid].sort(),
    );
  });

  it('T-906: a request from a paired phone keeps that pairing and revokes every other device', async () => {
    const s = composed.deps.auth;
    const idp = 'user_t906';
    provider.registerUser({ id: idp, email: 't906@example.test', emailVerified: true });
    const user = await s.identities.createUser({ providerUserId: idp, email: 't906@example.test' });
    const pairDevice = async (label: string) => {
      const verifier = randomBytes(32).toString('base64url');
      const { code } = await startPairing(s, {
        userId: user,
        codeChallenge: createHash('sha256').update(verifier).digest('base64url'),
        deviceLabel: label,
      });
      return completePairing(s, code, verifier, 'trace-t906');
    };
    const phone = await pairDevice('Phone');
    const other = await pairDevice('Laptop');
    const phonePid = (await verifyAccessToken(s, phone.accessToken))?.pid ?? '';
    expect(phonePid).not.toBe('');
    expect(await verifyAccessToken(s, other.accessToken)).not.toBeNull();

    await composed.deps.privacy.requestDeletion(user, { pairingId: phonePid });

    // The asking device still works: it needs the status and cancel screens.
    expect(await verifyAccessToken(s, phone.accessToken)).not.toBeNull();
    expect(
      (
        await q('SELECT 1 FROM extension_pairings WHERE pairing_id = $1 AND revoked_at IS NULL', [
          phonePid,
        ])
      ).rows.length,
    ).toBeGreaterThan(0);
    // Every other device stops at once.
    expect(await verifyAccessToken(s, other.accessToken)).toBeNull();
    await expect(refresh(s, other.refreshToken, 'trace-t906')).rejects.toThrow();
  });

  it('a repeated request revokes sessions signed in since, and is otherwise a no-op', async () => {
    const keep = (await provider.listSessions(IDP))[0];
    const late = await signIn(4);
    await composed.deps.privacy.requestDeletion(userId, { sessionId: keep?.sid ?? null });
    expect(await provider.loadSession(late.sealedSession)).toBeNull();
    expect(
      (await q('SELECT 1 FROM deletion_requests WHERE user_id = $1', [userId])).rows,
    ).toHaveLength(1);
  });
});
