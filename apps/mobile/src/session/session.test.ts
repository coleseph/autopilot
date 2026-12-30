/** T-910 part 2, tests 1 and 5: sign-in, cold start, reinstall, sign-out and crash points. */
import { codeFromReturn, createSession } from './session';
import { CONFIG, rig, signedIn } from './testing/setup';
import { USER_ID } from './testing/fake-api';

const RETURN = `${CONFIG.webOrigin}/m/callback`;

describe('T-910 sign-in through the system browser', () => {
  it('opens /m/pair with everything in the fragment, trades the code, and stores only the refresh token', async () => {
    const { api, ports, session } = await signedIn();
    expect(session.view()).toEqual({ state: 'signed_in', userId: USER_ID });
    const [opened] = ports.browser.opened;
    expect(opened?.returnUrl).toBe(RETURN);
    expect(opened?.url.startsWith(`${CONFIG.webOrigin}/m/pair#`)).toBe(true);
    const fragment = new URLSearchParams(opened?.url.split('#')[1]);
    expect([...fragment.keys()].sort()).toEqual([
      'code_challenge',
      'device_label',
      'redirect_uri',
      'state',
    ]);
    expect(fragment.get('state')).toHaveLength(43);
    const token = api.sent.find((s) => s.url.endsWith('/v1/auth/mobile/token'));
    const body = JSON.parse(token?.body ?? '{}') as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual([
      'code',
      'codeVerifier',
      'devicePublicJwk',
      'installationId',
    ]);
    expect(body.codeVerifier).toHaveLength(43);
    expect(body.installationId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(ports.vault.peek()?.refreshToken).toBe(api.issued.refresh[0]);
    expect(ports.deviceKey.publicJwk()).not.toBeNull();
  });

  it('sends the platform with the pairing exchange when the config names one, and only then', async () => {
    const withPlatform = rig({ config: { ...CONFIG, platform: 'ios' } });
    await withPlatform.session.start();
    await withPlatform.session.signIn();
    const sent = (r: typeof withPlatform) =>
      JSON.parse(
        r.api.sent.find((s) => s.url.endsWith('/v1/auth/mobile/token'))?.body ?? '{}',
      ) as Record<string, unknown>;
    expect(sent(withPlatform).platform).toBe('ios');
    const without = await signedIn();
    expect('platform' in sent(without)).toBe(false);
  });

  it('a pending Google link gives link_pending, and recheck moves on once it is done', async () => {
    const r = rig();
    r.api.linkPending(true);
    await r.session.start();
    await r.session.signIn();
    expect(r.session.view()).toEqual({ state: 'link_pending' });
    r.api.linkPending(false);
    await r.session.recheck();
    expect(r.session.view()).toEqual({ state: 'signed_in', userId: USER_ID });
  });

  it.each(['cancel', 'decline', 'wrong_state'] as const)(
    'a %s return goes back to signed out with no token call and no key left',
    async (answer) => {
      const r = rig();
      await r.session.start();
      r.api.pageAnswer(answer);
      await r.session.signIn();
      expect(r.session.view()).toEqual({ state: 'signed_out' });
      expect(r.api.sent).toHaveLength(0);
      expect(r.ports.deviceKey.publicJwk()).toBeNull();
      expect(r.ports.vault.peek()).toBeNull();
    },
  );

  it('accepts a return only on the exact link with our state', () => {
    const state = 's'.repeat(43);
    expect(codeFromReturn(`${RETURN}#code=abc&state=${state}`, RETURN, state)).toBe('abc');
    for (const bad of [
      `${RETURN}/x#code=abc&state=${state}`,
      `https://evil.test/m/callback#code=abc&state=${state}`,
      `${RETURN}?code=abc&state=${state}`,
      `${RETURN}#code=abc&state=${state}&state=${state}`,
      `${RETURN}#code=abc&state=${'t'.repeat(43)}`,
      `${RETURN}#error=access_denied&state=${state}`,
      `${RETURN}#state=${state}`,
    ])
      expect(codeFromReturn(bad, RETURN, state)).toBeNull();
  });

  it('a failed exchange (a crash before the vault write) leaves no key and no token', async () => {
    const r = rig();
    await r.session.start();
    r.ports.vault.failNextWrite();
    await r.session.signIn();
    expect(r.session.view()).toEqual({ state: 'signed_out' });
    expect(r.ports.vault.peek()).toBeNull();
    expect(r.ports.deviceKey.publicJwk()).toBeNull();
  });

  it('signing out while the browser is open stores nothing from that sign-in', async () => {
    const r = rig();
    await r.session.start();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const page = r.ports.browser.openAuthSession.bind(r.ports.browser);
    r.ports.browser.openAuthSession = async (url, ret) => {
      const out = await page(url, ret);
      await gate;
      return out;
    };
    const signing = r.session.signIn();
    await r.session.signOut();
    release();
    await signing;
    expect(r.session.view()).toEqual({ state: 'signed_out', notice: 'signed_out' });
    expect(r.ports.vault.peek()).toBeNull();
    expect(r.api.sent.some((s) => s.url.endsWith('/token'))).toBe(false);
  });
});

describe('T-910 cold start', () => {
  it('no token: signed out with no network call', async () => {
    const r = rig();
    await r.session.start();
    expect(r.session.view()).toEqual({ state: 'signed_out' });
    expect(r.api.sent).toHaveLength(0);
  });

  it('a held token refreshes, then asks auth.me', async () => {
    const r = await signedIn();
    const restarted = createSession(r.ports, CONFIG);
    expect(restarted.view()).toEqual({ state: 'starting' });
    await restarted.start();
    expect(restarted.view()).toEqual({ state: 'signed_in', userId: USER_ID });
    expect(r.api.refreshCount()).toBe(1);
    expect(r.ports.vault.peek()?.refreshToken).toBe(r.api.issued.refresh[1]);
    expect(r.ports.vault.peek()?.rotationStartedAt).toBeUndefined();
  });

  it('a refused token wipes and says the phone was disconnected', async () => {
    const r = await signedIn();
    r.api.revoke();
    const restarted = createSession(r.ports, CONFIG);
    await restarted.start();
    expect(restarted.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
    expect(r.ports.vault.peek()).toBeNull();
    expect(r.ports.deviceKey.publicJwk()).toBeNull();
    expect(r.ports.wipes()).toBe(1);
  });

  it('a 401 from auth.me straight after a good refresh is a sign-out', async () => {
    const r = await signedIn();
    r.api.answerCalls(401);
    const restarted = createSession(r.ports, CONFIG);
    await restarted.start();
    expect(restarted.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
  });

  it('a 403 pending_deletion from auth.me keeps the session', async () => {
    const r = await signedIn();
    r.api.answerCalls(403);
    const restarted = createSession(r.ports, CONFIG);
    await restarted.start();
    expect(restarted.view()).toEqual({ state: 'signed_in', userId: null });
    expect(r.ports.vault.peek()).not.toBeNull();
  });

  it('offline at start keeps the session; recheck fills in the user later (T-910 AC 6)', async () => {
    const r = await signedIn();
    r.api.refreshes('down', 'down', 'down');
    const restarted = createSession(r.ports, CONFIG);
    await restarted.start();
    expect(restarted.view()).toEqual({ state: 'signed_in', userId: null });
    expect(r.ports.vault.peek()?.refreshToken).toBe(r.api.issued.refresh[0]);
    r.ports.clock.advance(2000);
    await restarted.recheck();
    expect(restarted.view()).toEqual({ state: 'signed_in', userId: USER_ID });
  });

  it('a crash between the response and the vault write keeps the old token and its marker', async () => {
    const r = await signedIn();
    const old = r.ports.vault.peek()?.refreshToken;
    // The marker write succeeds; the write of the new token is the crash.
    const write = r.ports.vault.write.bind(r.ports.vault);
    let writes = 0;
    r.ports.vault.write = (state) => {
      writes += 1;
      return writes === 2 ? Promise.reject(new Error('crash')) : write(state);
    };
    const crashed = createSession(r.ports, CONFIG);
    await crashed.start().catch(() => undefined);
    expect(r.ports.vault.peek()?.refreshToken).toBe(old);
    expect(r.ports.vault.peek()?.rotationStartedAt).toBeDefined();
    // Reopened inside the grace: the same token is sent again and gets a working successor.
    r.ports.vault.write = write;
    const reopened = createSession(r.ports, CONFIG);
    await reopened.start();
    expect(reopened.view()).toEqual({ state: 'signed_in', userId: USER_ID });
    expect(r.ports.vault.peek()?.rotationStartedAt).toBeUndefined();
  });
});

describe('T-910 test 5: reinstall', () => {
  it('a token in the vault with no first-run marker is wiped without a network call (T-910 AC 5)', async () => {
    const held = { refreshToken: `ap_mrt_${'a'.repeat(43)}`, pairingId: 'p', installationId: 'i' };
    const r = rig({ vault: held, firstRunMarked: false });
    await r.session.start();
    expect(r.session.view()).toEqual({ state: 'signed_out', notice: 'reinstalled' });
    expect(r.api.sent).toHaveLength(0);
    expect(r.ports.vault.peek()).toBeNull();
    expect(r.ports.firstRun.marked()).toBe(true);
  });

  it('a first run with an empty vault just writes the marker', async () => {
    const r = rig({ firstRunMarked: false });
    await r.session.start();
    expect(r.session.view()).toEqual({ state: 'signed_out' });
    expect(r.ports.firstRun.marked()).toBe(true);
  });
});

describe('T-910 sign-out', () => {
  it('revokes this pairing with the access token, then wipes everything', async () => {
    const r = await signedIn();
    const pid = r.ports.vault.peek()?.pairingId;
    await r.session.signOut();
    const revoke = r.api.sent.find((s) => s.method === 'DELETE');
    expect(revoke?.url).toBe(`${CONFIG.apiOrigin}/v1/auth/devices/${pid}`);
    expect(revoke?.headers.authorization).toBe(`Bearer ${r.api.issued.access[0]}`);
    expect(r.session.view()).toEqual({ state: 'signed_out', notice: 'signed_out' });
    expect(r.ports.vault.peek()).toBeNull();
    expect(r.ports.deviceKey.publicJwk()).toBeNull();
    expect(r.ports.wipes()).toBe(1);
  });

  it('offline: still wipes', async () => {
    const r = await signedIn();
    r.api.answerCalls(503);
    await r.session.signOut();
    expect(r.session.view()).toEqual({ state: 'signed_out', notice: 'signed_out' });
    expect(r.ports.vault.peek()).toBeNull();
  });
});
