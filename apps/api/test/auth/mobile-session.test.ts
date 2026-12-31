/**
 * T-910 part 2, test 4: the phone's real session core (apps/mobile/src/session) drives the
 * in-process API with the fake provider and a software P-256 device key. Only this file may import
 * apps/mobile; the boundary exemption in .dependency-cruiser.cjs names it alone.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MOBILE_REDIRECT_URI } from '../auth-helpers';
import { Jar, makeStack, person, request, signIn, type Person, type Stack } from './flow';
import { audits } from './mobile-flow';
import { createSession, type Session } from '../../../mobile/src/session/session';
import type { BrowserResult, SessionPorts } from '../../../mobile/src/session/ports';
import { refreshProof } from '../../../mobile/src/session/proof';
import { formDecode, formEncode } from '../../../mobile/src/session/encoding';
import {
  memoryFirstRun,
  memoryVault,
  webCrypto,
  webCryptoDeviceKey,
  type MemoryVault,
} from '../../../mobile/src/session/testing/ports';

const API = 'https://api.autopilot.test';
const WEB = new URL(MOBILE_REDIRECT_URI).origin;

type Mode = 'normal' | 'lose_next_refresh' | 'offline';

interface Phone {
  readonly session: Session;
  readonly ports: SessionPorts & { readonly vault: MemoryVault };
  readonly web: Jar;
  mode: Mode;
  /** The successors whose responses were lost, as an attacker who caught one would hold it. */
  readonly lost: { refreshToken: string }[];
  restart(): Session;
}

/** The phone's fetch, served by app.inject, with switches for lost responses and no network. */
function phoneFetch(stack: Stack, phone: () => Phone): typeof fetch {
  return async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(
      typeof input === 'string' ? input : input instanceof URL ? input : input.url,
    );
    const p = phone();
    if (p.mode === 'offline') throw new TypeError('Network request failed');
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const res = await stack.app.inject({
      method: (init?.method ?? 'GET') as 'GET',
      url: `${url.pathname}${url.search}`,
      headers,
      ...(typeof init?.body === 'string' ? { payload: init.body } : {}),
    });
    if (p.mode === 'lose_next_refresh' && url.pathname === '/v1/auth/mobile/refresh') {
      p.lost.push(res.json<{ refreshToken: string }>());
      p.mode = 'offline';
      throw new TypeError('Network request failed');
    }
    const out = new Headers();
    for (const [k, v] of Object.entries(res.headers)) if (typeof v === 'string') out.set(k, v);
    return new Response(res.statusCode === 204 ? null : res.body, {
      status: res.statusCode,
      headers: out,
    });
  };
}

/** Plays /m/pair: a fresh web sign-in approves the request and the page returns the code. */
async function pairPage(stack: Stack, web: Jar, who: Person, url: string): Promise<BrowserResult> {
  await signIn(stack, web, who, 'passkey');
  const got = formDecode(url.slice(url.indexOf('#') + 1), [
    'redirect_uri',
    'code_challenge',
    'state',
    'device_label',
  ]);
  const res = await request(stack, web, 'POST', '/v1/auth/mobile/pair/start', {
    body: {
      codeChallenge: got?.get('code_challenge') ?? '',
      redirectUri: got?.get('redirect_uri') ?? '',
      deviceLabel: got?.get('device_label') ?? '',
    },
  });
  expect(res.statusCode).toBe(200);
  const { code } = res.json<{ code: string }>();
  return {
    type: 'success',
    url: `${MOBILE_REDIRECT_URI}#${formEncode({ code, state: got?.get('state') ?? '' })}`,
  };
}

async function phoneOn(stack: Stack, who = person()): Promise<Phone> {
  const web = new Jar();
  let self: Phone | null = null;
  const ports = {
    vault: memoryVault(),
    deviceKey: webCryptoDeviceKey(),
    browser: { openAuthSession: (url: string) => pairPage(stack, web, who, url) },
    crypto: webCrypto,
    firstRun: memoryFirstRun(false),
    clock: {
      now: () => stack.auth.now(),
      sleep: (ms: number) => {
        stack.auth.advance(ms);
        return Promise.resolve();
      },
      timeout: (ms: number, fire: () => void) => {
        const handle = setTimeout(fire, ms);
        return () => {
          clearTimeout(handle);
        };
      },
    },
    fetch: phoneFetch(stack, () => self as Phone),
  };
  const config = { apiOrigin: API, webOrigin: WEB, deviceLabel: 'Test phone' };
  const phone: Phone = {
    session: createSession(ports, config),
    ports,
    web,
    mode: 'normal',
    lost: [],
    restart: () => createSession(ports, config),
  };
  self = phone;
  await phone.session.start();
  await phone.session.signIn();
  return phone;
}

const meVia = async (session: Session) => {
  const opts = await session.transport.options();
  const res = await opts.fetch?.(`${API}/v1/auth/me`, { method: 'GET', headers: {} });
  return res?.status;
};

const pairingOf = (p: Phone) => p.ports.vault.peek()?.pairingId ?? '';

describe('T-910 test 4: the phone session against the real API', () => {
  it('pairs through the browser and the exchange, and holds only the refresh token', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const view = p.session.view();
    expect(view.state === 'signed_in' && typeof view.userId === 'string').toBe(true);
    expect(p.ports.vault.peek()?.refreshToken).toMatch(/^ap_mrt_/u);
    expect(audits(stack, 'auth.mobile.paired')).toHaveLength(1);
  });

  it('T-910 AC 4: signing in on the phone creates the account for a new person', async () => {
    const stack = await makeStack();
    const who = person(41);
    expect(stack.auth.identities.byProvider.has(who.idp)).toBe(false);
    const p = await phoneOn(stack, who);
    const id = stack.auth.identities.byProvider.get(who.idp);
    expect(stack.auth.identities.byProvider.size).toBe(1);
    expect(p.session.view()).toEqual({ state: 'signed_in', userId: id });
    expect(await meVia(p.session)).toBe(200);
  });

  it('T-910 AC 4: signing in on the phone reaches the existing account, and makes no second one', async () => {
    const stack = await makeStack();
    const who = person(42);
    const web = new Jar();
    await signIn(stack, web, who, 'passkey');
    const id = stack.auth.identities.byProvider.get(who.idp);
    expect(typeof id).toBe('string');
    const p = await phoneOn(stack, who);
    expect(stack.auth.identities.byProvider.size).toBe(1);
    expect(p.session.view()).toEqual({ state: 'signed_in', userId: id });
    expect(await meVia(p.session)).toBe(200);
  });

  it('refreshes with a device proof, rotates, and a replayed old token revokes the family', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const first = p.ports.vault.peek()?.refreshToken ?? '';
    stack.auth.advance(15 * 60_000);
    expect(await meVia(p.session)).toBe(200);
    const second = p.ports.vault.peek()?.refreshToken ?? '';
    expect(second).not.toBe(first);
    // The phone uses the second token too, so the family has moved on past the first.
    stack.auth.advance(15 * 60_000);
    expect(await meVia(p.session)).toBe(200);
    expect(p.ports.vault.peek()?.refreshToken).not.toBe(second);
    // Someone holding the first token and able to sign with the key replays it: a reuse.
    stack.auth.advance(16 * 60_000);
    const dpop = await refreshProof(p.ports, API, first);
    const replay = await stack.app.inject({
      method: 'POST',
      url: '/v1/auth/mobile/refresh',
      headers: { dpop },
      payload: { refreshToken: first },
    });
    expect(replay.statusCode).toBe(401);
    // The family is gone, so the phone's own next refresh is refused and it signs out.
    await meVia(p.session);
    expect(p.session.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
    expect(p.ports.vault.peek()).toBeNull();
  });

  it('a lost response retried at once inside the grace keeps the session', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    stack.auth.advance(15 * 60_000);
    p.mode = 'lose_next_refresh';
    // Back online before the 1 s retry.
    Object.assign(p.ports.clock, {
      sleep: (ms: number) => {
        p.mode = 'normal';
        stack.auth.advance(ms);
        return Promise.resolve();
      },
    });
    expect(await meVia(p.session)).toBe(200);
    expect(p.session.view().state).toBe('signed_in');
    expect(audits(stack, 'auth.mobile.reuse_detected')).toEqual([]);
  });

  it('a response lost for hours is a late retry with a fresh proof, audited without tokens', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const held = p.ports.vault.peek()?.refreshToken ?? '';
    stack.auth.advance(15 * 60_000);
    p.mode = 'lose_next_refresh';
    await expect(meVia(p.session)).rejects.toThrow();
    expect(p.ports.vault.peek()?.refreshToken).toBe(held);
    expect(p.ports.vault.peek()?.rotationStartedAt).toBeDefined();
    // The app is killed offline and reopened two hours later, back online.
    stack.auth.advance(2 * 3_600_000);
    p.mode = 'normal';
    const reopened = p.restart();
    await reopened.start();
    expect(reopened.view().state).toBe('signed_in');
    const retries = audits(stack, 'auth.mobile.refresh_retry');
    expect(retries).toHaveLength(1);
    expect(JSON.stringify(retries)).not.toContain(held);
    expect(p.ports.vault.peek()?.rotationStartedAt).toBeUndefined();
  });

  it('counter-test: once the lost successor has been used, the late retry is a reuse', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    stack.auth.advance(15 * 60_000);
    p.mode = 'lose_next_refresh';
    await expect(meVia(p.session)).rejects.toThrow();
    const caught = p.lost[0]?.refreshToken ?? '';
    stack.auth.advance(60_000);
    const used = await stack.app.inject({
      method: 'POST',
      url: '/v1/auth/mobile/refresh',
      headers: { dpop: await refreshProof(p.ports, API, caught) },
      payload: { refreshToken: caught },
    });
    expect(used.statusCode).toBe(200);
    stack.auth.advance(2 * 3_600_000);
    p.mode = 'normal';
    const reopened = p.restart();
    await reopened.start();
    expect(reopened.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
    expect(audits(stack, 'auth.mobile.refresh_retry')).toEqual([]);
  });

  it('a revoke from the web device list signs the phone out with the revoked notice (T-910 AC 3)', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const res = await request(stack, p.web, 'DELETE', `/v1/auth/devices/${pairingOf(p)}`);
    expect(res.statusCode).toBe(200);
    stack.auth.advance(31_000);
    expect(await meVia(p.session).catch(() => 0)).toBe(401);
    expect(p.session.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
  });

  it('sign-out revokes this pairing on the server, then a restart is signed out', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const pid = pairingOf(p);
    await p.session.signOut();
    expect(audits(stack, 'auth.mobile.revoked')).toEqual([
      expect.objectContaining({ subjectId: pid, outcome: 'ok' }),
    ]);
    expect(p.session.view()).toEqual({ state: 'signed_out', notice: 'signed_out' });
    const restarted = p.restart();
    await restarted.start();
    expect(restarted.view()).toEqual({ state: 'signed_out' });
  });

  it('after the account is deleted, the next refresh signs the phone out', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const view = p.session.view();
    const userId = view.state === 'signed_in' ? (view.userId ?? '') : '';
    stack.auth.identities.deleted.add(userId);
    stack.auth.advance(15 * 60_000);
    const reopened = p.restart();
    await reopened.start();
    expect(reopened.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
  });

  it('a 429 from the refresh rate limit is transient: the session and its token stay (T-910 AC 6)', async () => {
    const stack = await makeStack();
    const p = await phoneOn(stack);
    const held = p.ports.vault.peek()?.refreshToken;
    stack.auth.advance(15 * 60_000);
    for (let i = 0; i < 12; i += 1)
      await stack.app.inject({
        method: 'POST',
        url: '/v1/auth/mobile/refresh',
        payload: { refreshToken: `ap_mrt_${randomUUID()}${randomUUID()}` },
      });
    const reopened = p.restart();
    await reopened.start();
    expect(reopened.view()).toEqual({ state: 'signed_in', userId: null });
    expect(p.ports.vault.peek()?.refreshToken).toBe(held);
  });
});
