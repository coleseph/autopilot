import { createHash, randomBytes } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MobileFlowStore } from './mobile-connect.js';

const audits: Array<{ action: string; reason: string; userId: string }> = [];
vi.mock('@autopilot/observability', () => ({
  writeAudit: (_tx: unknown, e: { action: string; reason: string; userId: string }) => {
    audits.push({ action: e.action, reason: e.reason, userId: e.userId });
    return Promise.resolve();
  },
}));

const { createMobileConnect } = await import('./mobile-connect.js');

const b64 = (b: Buffer) => b.toString('base64url');
const challengeOf = (v: string) => b64(createHash('sha256').update(v).digest());
const USER = '0190f0f0-0000-7000-8000-000000000001';
const OTHER = '0190f0f0-0000-7000-8000-000000000002';

function memoryStore(): MobileFlowStore & { keys(): string[] } {
  const m = new Map<string, string>();
  return {
    keys: () => [...m.keys()],
    get: (k) => Promise.resolve(m.get(k) ?? null),
    set: (k, v) => Promise.resolve(void m.set(k, v)),
    setNx: (k, v) => {
      if (m.has(k)) return Promise.resolve(false);
      m.set(k, v);
      return Promise.resolve(true);
    },
    delete: (k) => Promise.resolve(void m.delete(k)),
    take: (k) => {
      const v = m.get(k) ?? null;
      m.delete(k);
      return Promise.resolve(v);
    },
  };
}

const view = (connected: boolean) => ({
  offered: true,
  connected,
  status: connected ? ('active' as const) : ('not_connected' as const),
  mode: null,
  connectedAt: null,
  lastSyncAt: null,
});

function setup() {
  const store = memoryStore();
  const finish = vi.fn<
    (userId: string, code: string, verifier: string) => Promise<ReturnType<typeof view>>
  >(() => Promise.resolve(view(true)));
  const status = vi.fn<(userId: string) => Promise<ReturnType<typeof view>>>(() =>
    Promise.resolve(view(false)),
  );
  const svc = createMobileConnect(
    {
      data: { withUserTx: (_u: string, fn: (tx: unknown) => unknown) => fn({}) } as never,
      oauth: {
        authorizationUrl: ({ state, codeChallenge }) =>
          `https://accounts.example/auth?state=${state}&c=${codeChallenge}`,
      },
      store,
      appOrigin: 'https://app.example.test',
    },
    finish,
    status,
  );
  return { store, finish, status, svc };
}

async function flow(s: ReturnType<typeof setup>, user = USER, pairing = 'p1') {
  const clientVerifier = b64(randomBytes(32));
  const { url } = await s.svc.startMobileConnect(user, pairing, challengeOf(clientVerifier));
  const ticket = new URL(url).searchParams.get('t') ?? '';
  const { googleUrl, flowCookie } = await s.svc.beginFlow(ticket);
  const state = new URL(googleUrl).searchParams.get('state') ?? '';
  return { clientVerifier, ticket, googleUrl, flowCookie, state, url };
}

beforeEach(() => {
  audits.length = 0;
});

describe('phone Gmail connect service', () => {
  it('T-926 AC 1: only the starting phone and browser finish, and the code goes to finish once', async () => {
    const s = setup();
    const f = await flow(s);
    expect(f.url.startsWith('https://app.example.test/m/gmail-start?t=')).toBe(true);
    expect(f.state).toMatch(/^m\.[A-Za-z0-9_-]{32}$/);
    const { returnNonce } = await s.svc.stashCallback({
      state: f.state,
      code: 'the-code',
      flowCookie: f.flowCookie,
    });
    const res = await s.svc.completeMobileConnect(USER, 'p1', {
      state: f.state,
      clientVerifier: f.clientVerifier,
      returnNonce,
    });
    expect(res).toMatchObject({ connected: true, declined: false });
    expect(s.finish).toHaveBeenCalledTimes(1);
    expect(s.finish.mock.calls[0]?.[1]).toBe('the-code');
    expect(JSON.stringify(res)).not.toContain('the-code');
    expect(audits.map((a) => a.action)).toEqual(['inbox.gmail_connect_started']);
  });

  it('T-926 AC 1: another user, pairing or verifier is refused, audited by reason, and nothing is exchanged', async () => {
    for (const [who, pairing, verifier, nonce, reason] of [
      [OTHER, 'p1', undefined, undefined, 'mismatch_user'],
      [USER, 'p2', undefined, undefined, 'mismatch_pairing'],
      [USER, 'p1', b64(randomBytes(32)), undefined, 'mismatch_verifier'],
      [USER, 'p1', undefined, b64(randomBytes(32)), 'mismatch_return'],
    ] as const) {
      const s = setup();
      const f = await flow(s);
      const { returnNonce } = await s.svc.stashCallback({
        state: f.state,
        code: 'c',
        flowCookie: f.flowCookie,
      });
      await expect(
        s.svc.completeMobileConnect(who, pairing, {
          state: f.state,
          clientVerifier: verifier ?? f.clientVerifier,
          returnNonce: nonce ?? returnNonce,
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(s.finish).not.toHaveBeenCalled();
      expect(audits.at(-1)).toMatchObject({ action: 'inbox.gmail_connect_mismatch', reason });
      // A stranger who learned the state cannot burn the owner's flow; any other refusal drops it.
      const left = s.store.keys().filter((k) => k.includes(f.state));
      if (reason === 'mismatch_user') expect(left).toHaveLength(2);
      else expect(left).toEqual([]);
    }
  });

  it('T-926 AC 1: the stash needs the flow cookie of the browser that took the ticket', async () => {
    const s = setup();
    const f = await flow(s);
    await expect(
      s.svc.stashCallback({ state: f.state, code: 'c', flowCookie: b64(randomBytes(32)) }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(audits.at(-1)?.reason).toBe('mismatch_flow_cookie');
    expect(s.store.keys().some((k) => k.startsWith('gmail-oauth-stash:'))).toBe(false);
    await expect(s.svc.beginFlow(f.ticket)).rejects.toMatchObject({ code: 'forbidden' });
    // Unknown state, and a state whose flow never began, are refused too.
    await expect(
      s.svc.stashCallback({ state: `m.${'Z'.repeat(32)}`, code: 'c', flowCookie: f.flowCookie }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const { url } = await s.svc.startMobileConnect(USER, 'p1', challengeOf('x'));
    expect(new URL(url).searchParams.get('t')).not.toBeNull();
  });

  it('T-926 AC 2: declining returns declined with no exchange; a second callback loses; cancel clears', async () => {
    const s = setup();
    const f = await flow(s);
    const { returnNonce } = await s.svc.stashCallback({
      state: f.state,
      declined: true,
      flowCookie: f.flowCookie,
    });
    await expect(
      s.svc.stashCallback({ state: f.state, declined: true, flowCookie: f.flowCookie }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const res = await s.svc.completeMobileConnect(USER, 'p1', {
      state: f.state,
      clientVerifier: f.clientVerifier,
      returnNonce,
    });
    expect(res).toMatchObject({ connected: false, declined: true });
    expect(s.finish).not.toHaveBeenCalled();
    expect(audits.at(-1)).toMatchObject({ action: 'inbox.gmail_connect_declined' });
    expect(s.store.keys().filter((k) => k.includes(f.state))).toEqual([]);

    const g = await flow(s);
    await s.svc.cancelMobileConnect(USER, 'other-pairing', g.state);
    expect(s.store.keys().some((k) => k.includes(g.state))).toBe(true);
    await s.svc.cancelMobileConnect(USER, 'p1', g.state);
    expect(s.store.keys().filter((k) => k.includes(g.state))).toEqual([]);
    await expect(
      s.svc.completeMobileConnect(USER, 'p1', {
        state: g.state,
        clientVerifier: g.clientVerifier,
        returnNonce: 'A'.repeat(43),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('refuses a stash that is neither a code nor a decline, and a finish with nothing stashed', async () => {
    const s = setup();
    const f = await flow(s);
    await expect(
      s.svc.stashCallback({ state: f.state, code: 'c', declined: true, flowCookie: f.flowCookie }),
    ).rejects.toMatchObject({ code: 'invalid_request' });
    await expect(
      s.svc.completeMobileConnect(USER, 'p1', {
        state: f.state,
        clientVerifier: f.clientVerifier,
        returnNonce: 'A'.repeat(43),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(s.finish).not.toHaveBeenCalled();
  });
});
