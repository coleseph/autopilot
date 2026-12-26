import type { NativePushRegisterInput } from '@autopilot/contracts';
import { apnsEnvFor } from './apns-env';
import type { AskState, OsPermission } from './permission';
import { createPushFlow, type DeviceToken, type PushPort } from './push-flow';

const APNS = 'ab'.repeat(32);
const FCM = 'A1_-:'.repeat(30);

interface Rig {
  readonly opened: string[];
  readonly sent: NativePushRegisterInput[];
  readonly removed: number[];
  readonly badges: number[];
  readonly prompts: number[];
  readonly flow: ReturnType<typeof createPushFlow>;
  readonly tap: (data: unknown) => void;
  readonly rotate: (t: DeviceToken) => void;
  readonly asked: () => AskState;
  readonly setOs: (os: OsPermission) => void;
}

function rig(
  o: {
    os?: OsPermission;
    afterPrompt?: OsPermission;
    token?: DeviceToken | null;
    first?: unknown;
    accept?: boolean;
    asked?: AskState;
  } = {},
): Rig {
  let os = o.os ?? 'undetermined';
  let asked: AskState = o.asked ?? 'never_asked';
  let onTap: ((d: unknown) => void) | undefined;
  let onToken: ((t: DeviceToken) => void) | undefined;
  const r = {
    opened: [] as string[],
    sent: [] as NativePushRegisterInput[],
    removed: [] as number[],
    badges: [] as number[],
    prompts: [] as number[],
  };
  const port: PushPort = {
    permission: () => Promise.resolve(os),
    request: () => {
      r.prompts.push(1);
      os = o.afterPrompt ?? 'granted';
      return Promise.resolve(os);
    },
    deviceToken: () =>
      Promise.resolve(o.token === undefined ? { provider: 'apns', token: APNS } : o.token),
    onTokenChange: (l) => {
      onToken = l;
      return () => {
        onToken = undefined;
      };
    },
    setChannels: () => Promise.resolve(),
    setBadge: (n) => {
      r.badges.push(n);
      return Promise.resolve();
    },
    firstResponse: () => Promise.resolve(o.first ?? null),
    onResponse: (l) => {
      onTap = l;
      return () => {
        onTap = undefined;
      };
    },
    openSettings: () => Promise.resolve(),
  };
  const flow = createPushFlow({
    port,
    apnsEnv: 'sandbox',
    open: (route) => r.opened.push(route),
    asked: {
      read: () => Promise.resolve(asked),
      mark: () => {
        asked = 'asked';
        return Promise.resolve();
      },
    },
    register: (body) => {
      r.sent.push(body);
      return Promise.resolve(o.accept ?? true);
    },
    remove: () => {
      r.removed.push(1);
      return Promise.resolve(true);
    },
  });
  return {
    ...r,
    flow,
    tap: (d) => onTap?.(d),
    rotate: (t) => onToken?.(t),
    asked: () => asked,
    setOs: (next) => {
      os = next;
    },
  };
}

describe('the push flow (T-935 part 2)', () => {
  it('T-935 AC 1: a tap opens the right screen from killed, background and foreground', async () => {
    // Killed: the tap that started the app is read once at start.
    const killed = rig({ first: { kind: 'interview', nid: 'n1' } });
    await killed.flow.attach();
    expect(killed.opened).toEqual(['/interviews']);
    // Background and foreground: the listener, with the same handler.
    const live = rig();
    await live.flow.attach();
    expect(live.opened).toEqual([]);
    live.tap({ kind: 'needs_you', nid: 'n2' });
    live.tap({ kind: 'status_change', nid: 'n3' });
    expect(live.opened).toEqual(['/today', '/applications']);
    // A payload from nowhere, or a kind the phone does not know, opens Today.
    live.tap({ kind: 'drop_table' });
    live.tap(undefined);
    expect(live.opened.slice(2)).toEqual(['/today', '/today']);
  });

  it('T-935 part 2: nothing is asked or registered at launch; a granted permission registers once', async () => {
    const fresh = rig();
    expect((await fresh.flow.sync(false)).action).toBe('none');
    expect(fresh.prompts).toEqual([]);
    expect(fresh.sent).toEqual([]);
    const granted = rig({ os: 'granted' });
    expect((await granted.flow.sync(false)).action).toBe('register');
    await granted.flow.sync(false);
    expect(granted.sent).toEqual([{ provider: 'apns', token: APNS, apnsEnv: 'sandbox' }]);
  });

  it('T-935 part 2: the system prompt is shown once, only after our own sheet says yes', async () => {
    const r = rig();
    expect((await r.flow.sync(true)).action).toBe('explain_then_ask');
    expect(r.prompts).toEqual([]);
    expect(await r.flow.ask()).toBe('granted');
    expect(r.prompts).toHaveLength(1);
    expect(r.asked()).toBe('asked');
    expect(r.sent).toHaveLength(1);
  });

  it('T-935 part 2: a refusal is final: no token, no second ask', async () => {
    const r = rig({ afterPrompt: 'denied' });
    await r.flow.sync(true);
    expect(await r.flow.ask()).toBe('denied');
    expect(r.sent).toEqual([]);
    const next = rig({ os: 'denied', asked: 'asked' });
    expect((await next.flow.sync(true)).action).toBe('show_how_to_enable');
    expect(next.prompts).toEqual([]);
  });

  it('T-935 part 2: a rotated token is sent again; a rejected one is tried again next time', async () => {
    const r = rig({ os: 'granted' });
    await r.flow.sync(false);
    await r.flow.attach();
    r.rotate({ provider: 'fcm', token: FCM });
    await Promise.resolve();
    await Promise.resolve();
    expect(r.sent.map((b) => b.provider)).toEqual(['apns', 'fcm']);
    const refused = rig({ os: 'granted', accept: false });
    await refused.flow.sync(false);
    await refused.flow.sync(false);
    expect(refused.sent).toHaveLength(2);
  });

  it('T-935 part 2: a token that does not fit the contract is never sent', async () => {
    const r = rig({ os: 'granted', token: { provider: 'apns', token: 'not hex' } });
    await r.flow.sync(false);
    expect(r.sent).toEqual([]);
  });

  it('T-935 part 2: sign-out removes the token and clears the badge; the badge only moves when granted', async () => {
    const r = rig({ os: 'granted' });
    await r.flow.sync(false);
    await r.flow.badge(3);
    await r.flow.signOut();
    expect(r.removed).toEqual([1]);
    expect(r.badges).toEqual([3, 0]);
    const off = rig();
    await off.flow.sync(false);
    await off.flow.badge(5);
    await off.flow.signOut();
    expect(off.badges).toEqual([]);
  });

  it('T-935 part 2: sign-out still removes a token registered earlier after notifications were turned off', async () => {
    const r = rig({ os: 'granted' });
    await r.flow.sync(false);
    expect(r.sent).toHaveLength(1);
    r.setOs('denied');
    await r.flow.sync(false);
    await r.flow.signOut();
    expect(r.removed).toEqual([1]);
    // And before any sync has run at all.
    const fresh = rig();
    await fresh.flow.signOut();
    expect(fresh.removed).toEqual([1]);
  });
});

describe('the APNs environment (T-935 part 2)', () => {
  it('T-935 part 2: only a prod build sends production; an unreadable config sends sandbox', () => {
    expect(apnsEnvFor(() => ({ variant: 'prod' }))).toBe('production');
    for (const variant of ['dev', 'staging', 'e2e']) {
      expect(apnsEnvFor(() => ({ variant }))).toBe('sandbox');
    }
    expect(
      apnsEnvFor(() => {
        throw new Error('no config');
      }),
    ).toBe('sandbox');
  });
});
