/**
 * T-901 part 3: phones in the device list, their revoke, and the new-device notice
 * (docs/design/T-901.md sections 2.2, T5 and 8.2).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { MOBILE_STEP_UP_HEADER, type DeviceSummary } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import { errorCode, Jar, makeStack, person, request, signInWithStepUp, type Stack } from './flow';
import {
  audits,
  me,
  newDevice,
  pairPhone,
  refreshWith,
  stepUpPhone,
  type Tokens,
} from './mobile-flow';

const b64u = (b: Buffer) => b.toString('base64url');

/** Pairs a browser extension for the same web session, and returns its pairing id. */
async function pairExtension(stack: Stack, web: Jar): Promise<string> {
  const verifier = b64u(randomBytes(32));
  const res = await request(stack, web, 'POST', '/v1/auth/extension/pair', {
    body: {
      codeChallenge: b64u(createHash('sha256').update(verifier).digest()),
      deviceLabel: 'Laptop',
    },
  });
  expect(res.statusCode).toBe(200);
  const ex = await request(stack, new Jar(), 'POST', '/v1/auth/extension/token', {
    body: { code: res.json<{ code: string }>().code, codeVerifier: verifier },
  });
  expect(ex.statusCode).toBe(200);
  const devices = await list(stack, web);
  return devices.find((d) => d.kind === 'extension')?.pairingId ?? '';
}

const list = async (stack: Stack, web: Jar) => {
  const res = await request(stack, web, 'GET', '/v1/auth/devices');
  expect(res.statusCode).toBe(200);
  return res.json<{ items: DeviceSummary[] }>().items;
};

const pidOf = (tokens: Tokens) =>
  (
    JSON.parse(
      Buffer.from(tokens.accessToken.split('.')[1] ?? '', 'base64url').toString('utf8'),
    ) as { pid: string }
  ).pid;

const revokeAs = (stack: Stack, tokens: Tokens, pairingId: string, grant?: string) =>
  request(stack, new Jar(), 'DELETE', `/v1/auth/devices/${pairingId}`, {
    bearer: tokens.accessToken,
    ...(grant === undefined ? {} : { headers: { [MOBILE_STEP_UP_HEADER]: grant } }),
  });

describe('T-901 phones in the device list', () => {
  it('lists a phone as kind phone beside the extension', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    await signInWithStepUp(stack, web, who);
    const ext = await pairExtension(stack, web);
    const items = await list(stack, web);
    expect(items.map((d) => [d.pairingId, d.kind]).sort()).toEqual(
      [
        [pidOf(tokens), 'phone'],
        [ext, 'extension'],
      ].sort(),
    );
  });

  it('T-931 AC 2: the list says which platform a phone runs, and keeps saying it after a refresh', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens, web, device } = await pairPhone(stack, who, undefined, 'android');
    await signInWithStepUp(stack, web, who);
    const ext = await pairExtension(stack, web);
    const platforms = () =>
      list(stack, web).then((items) => new Map(items.map((d) => [d.pairingId, d.platform])));
    expect(await platforms()).toEqual(
      new Map([
        [pidOf(tokens), 'android'],
        [ext, null],
      ]),
    );
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(200);
    expect((await platforms()).get(pidOf(tokens))).toBe('android');
  });

  it('T-931 AC 2: a phone paired by an older build, or with an unknown platform, is refused or null', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    await signInWithStepUp(stack, web, who);
    expect((await list(stack, web))[0]).toMatchObject({ pairingId: pidOf(tokens), platform: null });
    const bad = await request(stack, new Jar(), 'POST', '/v1/auth/mobile/token', {
      body: {
        code: 'x'.repeat(20),
        codeVerifier: 'v'.repeat(43),
        installationId: randomUUID(),
        devicePublicJwk: newDevice().jwk,
        platform: 'windows',
      },
    });
    expect(bad.statusCode).toBe(400);
  });

  it('a web revoke of a phone is denied and audited as a phone, and the token stops at once', async () => {
    const stack = await makeStack();
    const { tokens, web } = await pairPhone(stack);
    const res = await request(stack, web, 'DELETE', `/v1/auth/devices/${pidOf(tokens)}`);
    expect(res.statusCode).toBe(200);
    expect(audits(stack, 'auth.mobile.revoked')).toEqual([
      expect.objectContaining({ subjectId: pidOf(tokens), outcome: 'ok' }),
    ]);
    expect(audits(stack, 'auth.extension.revoked')).toEqual([]);
    stack.auth.advance(1_000);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
    // Past the 30 s active cache the store answers, and it says revoked.
    stack.auth.advance(30_000);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
    expect(await list(stack, web)).toEqual([]);
  });
});

describe('T-901 a phone revoking devices (section 8 point 2)', () => {
  it('a phone may revoke itself without step-up', async () => {
    const stack = await makeStack();
    const { tokens } = await pairPhone(stack);
    const res = await revokeAs(stack, tokens, pidOf(tokens));
    expect(res.statusCode).toBe(200);
    expect(audits(stack, 'auth.mobile.revoked')).toHaveLength(1);
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(401);
  });

  it('revoking another device needs a step-up grant, and is then audited as that device', async () => {
    const stack = await makeStack();
    const who = person();
    const { tokens, web } = await pairPhone(stack, who);
    await signInWithStepUp(stack, web, who);
    const ext = await pairExtension(stack, web);
    const denied = await revokeAs(stack, tokens, ext);
    expect(denied.statusCode).toBe(403);
    expect(errorCode(denied)).toBe('step_up_required');
    expect((await list(stack, web)).map((d) => d.pairingId)).toContain(ext);
    const grant = await stepUpPhone(stack, who, tokens, web);
    expect((await revokeAs(stack, tokens, ext, grant)).statusCode).toBe(200);
    expect(audits(stack, 'auth.extension.revoked')).toEqual([
      expect.objectContaining({ subjectId: ext }),
    ]);
    // The phone itself is untouched.
    expect((await me(stack, tokens.accessToken)).statusCode).toBe(200);
  });

  it("a phone cannot revoke another user's device, even with a grant", async () => {
    const stack = await makeStack();
    const mine = await pairPhone(stack, person(1));
    const theirs = await pairPhone(stack, person(2));
    const grant = await stepUpPhone(stack, person(1), mine.tokens, mine.web);
    const res = await revokeAs(stack, mine.tokens, pidOf(theirs.tokens), grant);
    expect(res.statusCode).toBe(404);
    expect((await me(stack, theirs.tokens.accessToken)).statusCode).toBe(200);
  });
});

describe('T-901 the new-device notice on pairing (section 2.2)', () => {
  it('every phone pairing queues one notice; an extension pairing queues none', async () => {
    const stack = await makeStack();
    const who = person();
    const first = await pairPhone(stack, who);
    await pairPhone(stack, who);
    await signInWithStepUp(stack, first.web, who);
    await pairExtension(stack, first.web);
    const { userId } = (await me(stack, first.tokens.accessToken)).json<{ userId: string }>();
    expect(stack.auth.pairings.outbox).toEqual([
      { topic: 'notify.new_phone', payload: { userId, pairedAtMs: expect.any(Number) as number } },
      { topic: 'notify.new_phone', payload: { userId, pairedAtMs: expect.any(Number) as number } },
    ]);
  });
});
