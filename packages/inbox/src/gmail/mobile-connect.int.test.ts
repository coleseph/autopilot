/**
 * T-926 on Postgres with an in-memory Google and KV: the phone's Gmail connect is finished only by
 * the phone that started it, through the browser it opened (AC 1), and declining stores nothing (AC 2).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { CredentialCipher, LocalKms } from '@autopilot/crypto';
import { type DataAccess } from '@autopilot/db';
import {
  createTestDatabase,
  DATABASE_URL,
  loginDataAccess,
  type TestDatabase,
} from '@autopilot/db/testing';
import { originIt } from '@autopilot/observability/testing';
import { afterAll, beforeAll, describe, expect, it as vitestIt } from 'vitest';
import { createGmailConnectService } from './connect.js';
import { type MobileFlowStore } from './mobile-connect.js';
import { FakeGoogle } from './__tests__/fake-google.js';
import { PUSH, pushSigner } from './__tests__/push-token.js';

const it = originIt(vitestIt);
const b64 = (b: Buffer) => b.toString('base64url');
const challengeOf = (v: string) => b64(createHash('sha256').update(v).digest());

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

describe.skipIf(DATABASE_URL === undefined)('phone Gmail connect (T-926)', () => {
  let tdb: TestDatabase;
  let data: DataAccess;
  const [alice, bob] = [randomUUID(), randomUUID()] as const;
  const google = new FakeGoogle();
  const kms = new LocalKms();
  const cipher = new CredentialCipher(kms, kms.createKey());
  const signer = pushSigner();
  const store = memoryStore();
  let svc: ReturnType<typeof make>;
  const make = () =>
    createGmailConnectService({
      data,
      oauth: google.oauth(),
      gmail: google.gmail(),
      sealer: cipher,
      states: { put: (k, v, ttl) => store.set(k, v, ttl), take: (k) => store.take(k) },
      push: PUSH,
      jwks: signer.jwks,
      mobile: { store, appOrigin: 'https://app.example.test' },
    });

  beforeAll(async () => {
    tdb = await createTestDatabase();
    data = await loginDataAccess(tdb, 'worker', { max: 4 });
    for (const [i, id] of [alice, bob].entries())
      await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
        id,
        `w_${String(i)}`,
        `${String(i)}@x.test`,
      ]);
    svc = make();
  });
  afterAll(async () => {
    await data.close();
    await tdb.drop();
  });

  /** Steps 1 and 2: the app starts, the web server trades the ticket. */
  async function startFlow(userId: string, pairingId: string) {
    const clientVerifier = b64(randomBytes(32));
    const { url } = await svc.startMobileConnect(userId, pairingId, challengeOf(clientVerifier));
    expect(url.startsWith('https://app.example.test/m/gmail-start?t=')).toBe(true);
    const ticket = new URL(url).searchParams.get('t') ?? '';
    const { googleUrl, flowCookie } = await svc.beginFlow(ticket);
    const state = new URL(googleUrl).searchParams.get('state') ?? '';
    return { clientVerifier, ticket, googleUrl, flowCookie, state };
  }

  const rows = async (userId: string) =>
    (await tdb.pool.query('SELECT 1 FROM gmail_connections WHERE user_id = $1', [userId])).rowCount;
  const mismatches = async (userId: string) =>
    (
      await tdb.pool.query<{ reason: string }>(
        "SELECT reason FROM audit_events WHERE user_id = $1 AND action = 'inbox.gmail_connect_mismatch'",
        [userId],
      )
    ).rows.map((r) => r.reason);
  const exchanges = () => google.calls.filter((c) => c === 'exchange').length;

  it('T-926 flow: the right phone, browser and verifier connect, and the code never reaches the app', async () => {
    const before = exchanges();
    const f = await startFlow(alice, 'pair-a');
    expect(f.state.startsWith('m.')).toBe(true);
    const code = google.issueCode('alice@gmail.test');
    const { returnNonce } = await svc.stashCallback({
      state: f.state,
      code,
      flowCookie: f.flowCookie,
    });
    const res = await svc.completeMobileConnect(alice, 'pair-a', {
      state: f.state,
      clientVerifier: f.clientVerifier,
      returnNonce,
    });
    expect(res.connected).toBe(true);
    expect(res.declined).toBe(false);
    expect(exchanges()).toBe(before + 1);
    expect(await rows(alice)).toBe(1);
    expect(JSON.stringify(res)).not.toContain(code);
  });

  it('T-926 AC 1: another pairing, another user or a wrong verifier is refused with nothing exchanged', async () => {
    const stashed = async (owner: string, pairing: string) => {
      const f = await startFlow(owner, pairing);
      const { returnNonce } = await svc.stashCallback({
        state: f.state,
        code: google.issueCode(`${randomUUID()}@gmail.test`),
        flowCookie: f.flowCookie,
      });
      return { ...f, returnNonce };
    };
    const scenarios: Array<{
      reason: string;
      owner: string;
      who: string;
      pairing: string;
      verifier?: string;
      nonce?: string;
      /** A stranger who learned the state cannot burn the owner's flow. */
      burns: boolean;
    }> = [
      { reason: 'mismatch_pairing', owner: bob, who: bob, pairing: 'pair-other', burns: true },
      { reason: 'mismatch_user', owner: bob, who: alice, pairing: 'pair-b', burns: false },
      {
        reason: 'mismatch_verifier',
        owner: bob,
        who: bob,
        pairing: 'pair-b',
        verifier: b64(randomBytes(32)),
        burns: true,
      },
      {
        reason: 'mismatch_return',
        owner: bob,
        who: bob,
        pairing: 'pair-b',
        nonce: b64(randomBytes(32)),
        burns: true,
      },
    ];
    for (const sc of scenarios) {
      const f = await stashed(sc.owner, 'pair-b');
      const ex = exchanges();
      await expect(
        svc.completeMobileConnect(sc.who, sc.pairing, {
          state: f.state,
          clientVerifier: sc.verifier ?? f.clientVerifier,
          returnNonce: sc.nonce ?? f.returnNonce,
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });
      expect(exchanges(), sc.reason).toBe(ex);
      expect(await mismatches(sc.owner), sc.reason).toContain(sc.reason);
      expect(await rows(bob), sc.reason).toBe(0);
      if (sc.burns) {
        // The state was taken with its stashed code: the right phone cannot retry the same flow.
        await expect(
          svc.completeMobileConnect(bob, 'pair-b', {
            state: f.state,
            clientVerifier: f.clientVerifier,
            returnNonce: f.returnNonce,
          }),
        ).rejects.toMatchObject({ code: 'forbidden' });
      } else {
        expect(
          store.keys().some((k) => k.includes(f.state)),
          sc.reason,
        ).toBe(true);
        await svc.cancelMobileConnect(bob, 'pair-b', f.state);
      }
      expect(exchanges(), sc.reason).toBe(ex);
    }
  });

  it('T-926 AC 1: the connection CSRF is refused: a victim browser with no or another flow cookie stores nothing', async () => {
    const f = await startFlow(bob, 'pair-b');
    const victimCode = google.issueCode('victim@gmail.test');
    // The attacker sends the Google link to the victim: the victim's browser has no flow cookie.
    await expect(
      svc.stashCallback({ state: f.state, code: victimCode, flowCookie: b64(randomBytes(32)) }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(await mismatches(bob)).toContain('mismatch_flow_cookie');
    expect(store.keys().some((k) => k.startsWith('gmail-oauth-stash:'))).toBe(false);
    // Another flow's cookie is no better.
    const other = await startFlow(bob, 'pair-b');
    await expect(
      svc.stashCallback({ state: f.state, code: victimCode, flowCookie: other.flowCookie }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    // A ticket works once: the victim cannot replay the start link.
    await expect(svc.beginFlow(f.ticket)).rejects.toMatchObject({ code: 'forbidden' });
    // The real browser still finishes, and the victim's code was never exchanged.
    const ex = exchanges();
    const { returnNonce } = await svc.stashCallback({
      state: f.state,
      code: google.issueCode('bobreal@gmail.test'),
      flowCookie: f.flowCookie,
    });
    await svc.completeMobileConnect(bob, 'pair-b', {
      state: f.state,
      clientVerifier: f.clientVerifier,
      returnNonce,
    });
    expect(exchanges()).toBe(ex + 1);
    expect(await rows(bob)).toBe(1);
  });

  it('T-926 AC 1: a link the attacker started but never opened, consented by a victim browser, cannot be finished by the attacker phone', async () => {
    const mallory = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      mallory,
      'w_m',
      'm@x.test',
    ]);
    // Mallory starts on her own phone but never opens the link; she sends it to the victim.
    const verifier = b64(randomBytes(32));
    const { url } = await svc.startMobileConnect(mallory, 'pair-m', challengeOf(verifier));
    const ticket = new URL(url).searchParams.get('t') ?? '';
    // The victim's browser spends the ticket (gets the flow cookie) and consents at Google.
    const { googleUrl, flowCookie } = await svc.beginFlow(ticket);
    const state = new URL(googleUrl).searchParams.get('state') ?? '';
    const { returnNonce } = await svc.stashCallback({
      state,
      code: google.issueCode('victim2@gmail.test'),
      flowCookie,
    });
    // The nonce only goes into the victim's own app link. Mallory has her pairing and verifier, not it.
    const ex = exchanges();
    for (const guess of [b64(randomBytes(32)), 'A'.repeat(43)]) {
      await expect(
        svc.completeMobileConnect(mallory, 'pair-m', {
          state,
          clientVerifier: verifier,
          returnNonce: guess,
        }),
      ).rejects.toMatchObject({ code: 'forbidden' });
    }
    expect(returnNonce).toHaveLength(43);
    expect(exchanges()).toBe(ex);
    expect(await rows(mallory)).toBe(0);
    expect(await mismatches(mallory)).toContain('mismatch_return');
  });

  it('T-926 AC 1: a web state at the phone routes and a phone state at the web completion are refused', async () => {
    const { url } = await svc.startConnect(alice);
    const webState = new URL(url).searchParams.get('state') ?? '';
    await expect(
      svc.stashCallback({ state: webState, code: 'c', flowCookie: b64(randomBytes(32)) }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const carol = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      carol,
      'w_c',
      'c@x.test',
    ]);
    const f = await startFlow(carol, 'pair-c');
    const ex = exchanges();
    await expect(
      svc.completeConnect(carol, { code: google.issueCode('c@gmail.test'), state: f.state }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    expect(exchanges()).toBe(ex);
  });

  it('T-926 AC 2: declining returns cleanly with no exchange, no row and nothing left behind', async () => {
    const dana = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      dana,
      'w_d',
      'd@x.test',
    ]);
    const f = await startFlow(dana, 'pair-d');
    const ex = exchanges();
    const { returnNonce } = await svc.stashCallback({
      state: f.state,
      declined: true,
      flowCookie: f.flowCookie,
    });
    const res = await svc.completeMobileConnect(dana, 'pair-d', {
      state: f.state,
      clientVerifier: f.clientVerifier,
      returnNonce,
    });
    expect(res.declined).toBe(true);
    expect(res.connected).toBe(false);
    expect(exchanges()).toBe(ex);
    expect(await rows(dana)).toBe(0);
    expect(store.keys().filter((k) => k.includes(f.state))).toEqual([]);
    // A second callback for the same state has nothing to land on.
    await expect(
      svc.stashCallback({ state: f.state, declined: true, flowCookie: f.flowCookie }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });

  it('T-926 AC 2: cancel deletes the state, an expired or missing state is refused, and a second callback loses', async () => {
    const eve = randomUUID();
    await tdb.pool.query('INSERT INTO users (id, workos_user_id, email) VALUES ($1, $2, $3)', [
      eve,
      'w_e',
      'e@x.test',
    ]);
    const f = await startFlow(eve, 'pair-e');
    await svc.cancelMobileConnect(eve, 'pair-other', f.state);
    expect(store.keys().some((k) => k.includes(f.state))).toBe(true);
    await svc.cancelMobileConnect(eve, 'pair-e', f.state);
    expect(store.keys().filter((k) => k.includes(f.state))).toEqual([]);
    await expect(
      svc.completeMobileConnect(eve, 'pair-e', {
        state: f.state,
        clientVerifier: f.clientVerifier,
        returnNonce: 'A'.repeat(43),
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
    const g = await startFlow(eve, 'pair-e');
    await svc.stashCallback({
      state: g.state,
      code: google.issueCode('first@gmail.test'),
      flowCookie: g.flowCookie,
    });
    await expect(
      svc.stashCallback({
        state: g.state,
        code: google.issueCode('second@gmail.test'),
        flowCookie: g.flowCookie,
      }),
    ).rejects.toMatchObject({ code: 'forbidden' });
  });
});
