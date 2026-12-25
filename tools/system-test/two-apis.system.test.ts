/**
 * T-810 journey 7: two API tasks behind one load balancer. Deployed environments run more than one
 * API task, and nothing pins a person to one of them, so every request may land on either. Each
 * step sends its requests to both tasks in turn and checks that they agree:
 *
 * 1. A pairing code made on one task is redeemed on the other (the code lives in the shared
 *    store), and the extension's token works on both.
 * 2. A refresh token rotated on one task and replayed on the other (past the network-drop grace)
 *    is reuse: it is refused, and the pairing goes in the shared deny set, so the newest access
 *    token stops on both tasks at once.
 * 3. Revoking the device on one task stops its token on the other at once. The deny set is in the
 *    shared store, so the other task's 30 s "still active" cache doesn't save it.
 * 4. The `auth` limit for one address (10 a minute) is one budget across both tasks, not 10 per
 *    task: alternating calls are refused once 10 have gone through in all.
 * 5. No process left loopback, and no S3 field reached a log.
 *
 * Web sessions are not crossed here. They are the sign-in provider's (WorkOS in deployed
 * environments), and the dev provider keeps its sessions in each process's memory, so a cookie
 * made on one task means nothing to the other. The extension's tokens need no provider.
 *
 * Both tasks get the same KV_URL (the system test's Valkey) and KV_KEY_SECRET, as infra gives
 * every API task the same cache endpoint and secret (#557), and the same token signing key
 * (AUTH_SIGNING_KEY_PEM, from the KMS signer in deployed environments).
 *
 * Proves: ADR-0027 (the limits, the deny set and step-up state are shared), T-709 AC 1 and 2,
 * T-408 device revocation across tasks. Mutation recorded in the PR: giving api2 its own Valkey
 * database fails steps 1, 3 and 4.
 */
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { REFRESH_GRACE_MS } from '../../packages/db/src/auth-repo.js';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bootSystem, haveDatabase, type System } from './harness.js';
import { API, type Api } from './session.js';
import { pkcePair, type ExtensionTokens } from './steps/extension.js';

const KV_URL = process.env['VALKEY_URL'];
const run = describe.runIf(haveDatabase() && KV_URL !== undefined);

const API2_PORT = 8081;
const API2 = `http://localhost:${String(API2_PORT)}`;
const EMAIL = 'robin@autopilot.test';
/** FakeProvider.validTotpCode, which the dev sign-in's factor accepts. */
const DEV_TOTP_CODE = '123456';
/** Any well-formed id: the token exchange checks the origin is configured, not a browser. */
const EXTENSION_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
/** RATE_LIMITS.auth: per person or address, per minute. */
const AUTH_LIMIT = 10;

async function post(origin: string, path: string, body: unknown): Promise<Response> {
  return fetch(`${origin}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function meWithToken(origin: string, accessToken: string): Promise<number> {
  const res = await fetch(`${origin}/v1/auth/me`, {
    headers: { authorization: `Bearer ${accessToken}` },
  });
  return res.status;
}

run('journey 7: two API tasks share pairings, devices and limits (T-810)', () => {
  let sys: System | undefined;
  let web: Api;
  let tokens: ExtensionTokens;

  beforeAll(async () => {
    const pem = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({
      type: 'pkcs8',
      format: 'pem',
    });
    const shared = {
      KV_URL: KV_URL ?? '',
      KV_KEY_SECRET: randomBytes(32).toString('base64'),
      AUTH_SIGNING_KEY_PEM: pem,
      EXTENSION_ORIGIN,
    };
    sys = await bootSystem({ secondApiPort: API2_PORT, extraEnv: { api: shared } });
    web = (await sys.signInAs(EMAIL)).api;
  }, 240_000);

  afterEach((ctx) => {
    if (ctx.task.result?.state === 'fail') sys?.dump();
  });

  afterAll(async () => {
    await sys?.finish();
  }, 60_000);

  it('1. a pairing code made on one task is redeemed on the other', async () => {
    const { challengeId } = await web.auth.step_up_challenge({});
    await web.auth.step_up_verify({ body: { challengeId, code: DEV_TOTP_CODE } });
    const { verifier, challenge } = pkcePair();
    const { code } = await web.auth.extension_pair({
      body: { codeChallenge: challenge, deviceLabel: 'Two-task browser' },
    });
    const res = await post(API2, '/v1/auth/extension/token', {
      code,
      codeVerifier: verifier,
      installationId: randomUUID(),
    });
    expect(res.status, 'the code made on task one is redeemed on task two').toBe(200);
    tokens = (await res.json()) as ExtensionTokens;
    expect(await meWithToken(API, tokens.accessToken)).toBe(200);
    expect(await meWithToken(API2, tokens.accessToken)).toBe(200);
  });

  it('2. a refresh token reused on the other task ends the device on both', async () => {
    const res = await post(API, '/v1/auth/extension/refresh', {
      refreshToken: tokens.refreshToken,
    });
    expect(res.status).toBe(200);
    const next = (await res.json()) as ExtensionTokens;
    expect(await meWithToken(API2, next.accessToken)).toBe(200);
    // A rotated token may come back once within the network-drop grace; past it, it is reuse.
    await sleep(REFRESH_GRACE_MS + 1_000);
    const replay = await post(API2, '/v1/auth/extension/refresh', {
      refreshToken: tokens.refreshToken,
    });
    expect(replay.status, 'the spent refresh token, replayed on task two').toBe(401);
    // Reuse puts the pairing in the shared deny set: the new token stops on task one too.
    expect(await meWithToken(API, next.accessToken), 'task one, at once').toBe(401);
    expect(await meWithToken(API2, next.accessToken)).toBe(401);
  }, 30_000);

  it('3. revoking the device on one task stops its token on the other at once', async () => {
    // A fresh pairing: step 2 ended the first one.
    const { challengeId } = await web.auth.step_up_challenge({});
    await web.auth.step_up_verify({ body: { challengeId, code: DEV_TOTP_CODE } });
    const { verifier, challenge } = pkcePair();
    const { code } = await web.auth.extension_pair({
      body: { codeChallenge: challenge, deviceLabel: 'Revoked browser' },
    });
    const res = await post(API, '/v1/auth/extension/token', {
      code,
      codeVerifier: verifier,
      installationId: randomUUID(),
    });
    expect(res.status).toBe(200);
    const fresh = (await res.json()) as ExtensionTokens;
    // Both tasks now hold the pairing in their 30 s "still active" cache.
    expect(await meWithToken(API, fresh.accessToken)).toBe(200);
    expect(await meWithToken(API2, fresh.accessToken)).toBe(200);
    const { items } = await web.auth.devices_list({});
    const device = items.find((d) => d.deviceLabel === 'Revoked browser');
    expect(device, 'the device is listed').toBeDefined();
    await web.auth.devices_revoke({ params: { pairingId: device?.pairingId ?? '' } });
    expect(await meWithToken(API, fresh.accessToken), 'task one, which revoked it').toBe(401);
    expect(await meWithToken(API2, fresh.accessToken), 'task two, at once').toBe(401);
  });

  it('4. one address has one auth budget across both tasks', async () => {
    // Bad codes, alternating tasks. Each is refused as a bad code until the address's budget is
    // spent (some went on the steps above), then every call on either task is limited.
    const seen: { task: string; status: number }[] = [];
    for (let i = 0; i < 2 * AUTH_LIMIT + 2; i += 1) {
      const task = i % 2 === 0 ? API : API2;
      const res = await post(task, '/v1/auth/extension/token', {
        code: randomBytes(24).toString('base64url'),
        codeVerifier: randomBytes(32).toString('base64url'),
      });
      seen.push({ task, status: res.status });
    }
    const allowed = seen.filter((s) => s.status !== 429);
    const first = seen.findIndex((s) => s.status === 429);
    expect(
      allowed.length,
      `at most ${String(AUTH_LIMIT)} in all, not per task`,
    ).toBeLessThanOrEqual(AUTH_LIMIT);
    expect(first, 'the limit was reached').toBeGreaterThanOrEqual(0);
    expect(
      seen.slice(first).map((s) => s.status),
      'once limited, limited on both tasks',
    ).toEqual(Array<number>(seen.length - first).fill(429));
    expect(new Set(seen.slice(first).map((s) => s.task)).size).toBe(2);
  });

  it('5. no process left loopback and no S3 field reached a log (T-810 AC 1, 3)', async () => {
    if (sys === undefined) throw new Error('setup did not run');
    const { egress, s3 } = await sys.finish();
    expect(egress.missing, 'every process printed the egress guard exit line').toEqual([]);
    expect(egress.refused, 'no connection off loopback').toEqual({});
    expect(s3, 'no S3 field or value in any log').toEqual([]);
  }, 60_000);
});
