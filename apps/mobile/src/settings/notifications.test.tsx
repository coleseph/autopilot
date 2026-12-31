/* eslint-disable max-lines-per-function -- one describe per criterion, a case per behaviour */
/** T-935 part 3: Settings > Notifications on the phone (AC 3 and AC 4), over a fake API and port. */
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState } from 'react-native';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import { createPushFlow, type PushPort } from '../notifications/push-flow';
import type { OsPermission } from '../notifications/permission';
import { PushStatusContext, createPushStatus } from '../notifications/push-status';
import { show } from '../ui/test-support';
import { NotificationsScreen } from './notifications-screen';

const json = (body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );

/** The server's copy of the preferences, as the website reads and writes it too. */
function server() {
  const doc = {
    kinds: [
      { kind: 'needs_you', email: false, push: true, locked: false },
      { kind: 'interview', email: true, push: true, locked: false },
      { kind: 'digest', email: true, push: false, locked: false },
      { kind: 'new_sign_in', email: true, push: true, locked: true },
    ],
    digestHour: 8,
    quiet: { enabled: false, start: '22:00', end: '07:00' },
    timezone: 'UTC',
    timezoneSet: true,
  };
  const puts: unknown[] = [];
  const hold: { release: (() => void) | null; on: boolean } = { release: null, on: false };
  const fetchFake = ((input: string | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    if (path === '/v1/notifications/vapid-public-key') return json({ publicKey: null });
    if (path === '/v1/notifications/prefs' && init?.method === 'PUT') {
      const body = JSON.parse(init.body as string) as typeof doc;
      puts.push(body);
      for (const k of doc.kinds) {
        const next = body.kinds.find((b: { kind: string }) => b.kind === k.kind);
        if (next !== undefined && !k.locked) {
          k.email = (next as { email: boolean }).email;
          k.push = (next as { push: boolean }).push;
        }
      }
      doc.digestHour = body.digestHour;
      doc.quiet = body.quiet;
      doc.timezone = body.timezone;
      return json(doc);
    }
    if (path === '/v1/notifications/prefs' && hold.on) {
      hold.on = false;
      return new Promise<Response>((resolve) => {
        hold.release = () => {
          resolve(
            new Response(JSON.stringify(doc), {
              status: 200,
              headers: { 'content-type': 'application/json' },
            }),
          );
        };
      });
    }
    if (path === '/v1/notifications/prefs') return json(doc);
    return Promise.reject(new Error(`unexpected ${path}`));
  }) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchFake }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  return { doc, puts, hold, transport };
}

const wrap = (transport: Transport, status: ReturnType<typeof createPushStatus>) =>
  function Wrap({ children }: { children: ReactNode }) {
    return (
      <DataProvider client={new QueryClient()} transport={transport}>
        <PushStatusContext.Provider value={status}>{children}</PushStatusContext.Provider>
      </DataProvider>
    );
  };

/** The real push flow over a fake system, wired into the status the screen reads. */
function pushRig(initial: OsPermission, serverTakesToken = true) {
  const calls = { prompts: 0, settings: 0 };
  const sys = { os: initial };
  const port: PushPort = {
    permission: () => Promise.resolve(sys.os),
    request: () => {
      calls.prompts += 1;
      return Promise.resolve(sys.os);
    },
    deviceToken: () =>
      Promise.resolve({ provider: 'apns', token: 'a'.repeat(64) } as Awaited<
        ReturnType<PushPort['deviceToken']>
      >),
    onTokenChange: () => () => undefined,
    setChannels: () => Promise.resolve(),
    setBadge: () => Promise.resolve(),
    firstResponse: () => Promise.resolve(null),
    onResponse: () => () => undefined,
    openSettings: () => {
      calls.settings += 1;
      return Promise.resolve();
    },
  };
  const flow = createPushFlow({
    port,
    apnsEnv: 'sandbox',
    open: () => undefined,
    asked: { read: () => Promise.resolve('asked'), mark: () => Promise.resolve() },
    register: () => Promise.resolve(serverTakesToken),
    remove: () => Promise.resolve(true),
  });
  const status = createPushStatus();
  status.bind({
    refresh: async () => {
      status.setPlan(await flow.sync(false), flow.connected());
    },
    openSettings: () => flow.showSettings(),
  });
  return { calls, status, sys };
}

describe('T-935 AC 3: a refused permission shows how to turn it on and never asks again', () => {
  it('T-935 AC 3: says how to enable it, opens the phone settings, and shows no prompt', async () => {
    const api = server();
    const p = pushRig('denied');
    const Wrap = wrap(api.transport, p.status);
    await show(
      <Wrap>
        <NotificationsScreen />
      </Wrap>,
    );
    expect(await screen.findByText(/off for Autopilot on this phone/u)).toBeTruthy();
    expect(screen.getByText(/choose Autopilot, then Notifications/u)).toBeTruthy();
    expect(screen.queryByText(/Turn on notifications/u)).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: 'Open phone settings' }));
    expect(p.calls.settings).toBe(1);
    // Coming back to the app reads the permission again, and still never shows the prompt.
    const listeners: ((s: string) => void)[] = [];
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((
      _t: string,
      l: (s: string) => void,
    ) => {
      listeners.push(l);
      return { remove: () => undefined };
    }) as never);
    await screen.unmount();
    await show(
      <Wrap>
        <NotificationsScreen />
      </Wrap>,
    );
    for (const l of listeners) l('active');
    await waitFor(() => {
      expect(screen.getByText(/off for Autopilot on this phone/u)).toBeTruthy();
    });
    // The person allows it in the phone settings and comes back: the screen reads it again.
    p.sys.os = 'granted';
    for (const l of listeners) l('active');
    expect(await screen.findByText(/This phone gets a push/u)).toBeTruthy();
    expect(screen.queryByText(/off for Autopilot on this phone/u)).toBeNull();
    expect(p.calls.prompts).toBe(0);
  });

  it('T-935 AC 3: a phone that has not been asked yet says when it will ask, and a granted one says it is on', async () => {
    const api = server();
    const waiting = pushRig('undetermined');
    const W1 = wrap(api.transport, waiting.status);
    await show(
      <W1>
        <NotificationsScreen />
      </W1>,
    );
    expect(
      await screen.findByText(/asks the first time a notification would help you/u),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open phone settings' })).toBeNull();
    expect(waiting.calls.prompts).toBe(0);
    await screen.unmount();
    const on = pushRig('granted');
    const W2 = wrap(api.transport, on.status);
    await show(
      <W2>
        <NotificationsScreen />
      </W2>,
    );
    expect(await screen.findByText(/This phone gets a push/u)).toBeTruthy();
  });
});

describe('T-935 AC 4: preferences changed on the web show here, and the other way round', () => {
  it('T-935 AC 4: a change made on the website shows when the screen is opened again', async () => {
    const api = server();
    const p = pushRig('granted');
    const W = wrap(api.transport, p.status);
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    const interviewPush = await screen.findByRole('switch', { name: 'Interviews: push' });
    expect(interviewPush.props.value).toBe(true);
    await screen.unmount();
    // On the website: interview push off, quiet hours on.
    const interview = api.doc.kinds.find((k) => k.kind === 'interview');
    if (interview === undefined) throw new Error('fixture');
    interview.push = false;
    api.doc.quiet = { enabled: true, start: '21:00', end: '06:30' };
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    expect((await screen.findByRole('switch', { name: 'Interviews: push' })).props.value).toBe(
      false,
    );
    expect(screen.getByRole('switch', { name: 'Quiet hours' }).props.value).toBe(true);
    expect(screen.getByDisplayValue('21:00')).toBeTruthy();
  });

  it('T-935 AC 4: a change made here is saved as the same document the website reads', async () => {
    const api = server();
    const p = pushRig('granted');
    const W = wrap(api.transport, p.status);
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    await fireEvent(
      await screen.findByRole('switch', { name: 'Needs you: email' }),
      'valueChange',
      true,
    );
    await fireEvent(screen.getByRole('switch', { name: 'Interviews: push' }), 'valueChange', false);
    await fireEvent.changeText(screen.getByDisplayValue('22:00'), '23:15');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(api.puts).toHaveLength(1);
    });
    const needs = api.doc.kinds.find((k) => k.kind === 'needs_you');
    const interview = api.doc.kinds.find((k) => k.kind === 'interview');
    expect(needs?.email).toBe(true);
    expect(interview?.push).toBe(false);
    expect(api.doc.quiet.start).toBe('23:15');
    // The locked account kind is never sent.
    expect(JSON.stringify(api.puts[0])).not.toContain('new_sign_in');
    expect(await screen.findByText(/Saved/u)).toBeTruthy();
  });

  it('shows the field message and sends nothing when a value is not a time', async () => {
    const api = server();
    const p = pushRig('granted');
    const W = wrap(api.transport, p.status);
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    await fireEvent.changeText(await screen.findByDisplayValue('22:00'), 'late');
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(
        screen.getByText('Pick a start time, like 22:00.', { includeHiddenElements: true }),
      ).toBeTruthy();
    });
    expect(api.puts).toHaveLength(0);
  });
});

describe('T-935 AC 3: push is only called on when the server took the token', () => {
  it('T-935 AC 3: an allowed phone the server did not register says it is not connected yet', async () => {
    const api = server();
    const p = pushRig('granted', false);
    const W = wrap(api.transport, p.status);
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    expect(await screen.findByText(/not connected yet/u)).toBeTruthy();
    expect(screen.queryByText(/This phone gets a push/u)).toBeNull();
  });
});

describe('T-935 AC 4: a late read never undoes an edit', () => {
  it('T-935 AC 4: an edit made while the newer copy loads stays, and is what gets saved', async () => {
    const api = server();
    const p = pushRig('granted');
    let nowMs = Date.now();
    const client = new QueryClient({ now: () => nowMs });
    const W = ({ children }: { children: ReactNode }) => (
      <DataProvider client={client} transport={api.transport}>
        <PushStatusContext.Provider value={p.status}>{children}</PushStatusContext.Provider>
      </DataProvider>
    );
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    await screen.findByRole('switch', { name: 'Interviews: push' });
    await screen.unmount();
    // Older than the cache window: the cached copy shows at once and a read starts behind it.
    nowMs += 10 * 60_000;
    api.hold.on = true;
    await show(
      <W>
        <NotificationsScreen />
      </W>,
    );
    const sw = await screen.findByRole('switch', { name: 'Interviews: push' });
    expect(sw.props.value).toBe(true);
    await fireEvent(sw, 'valueChange', false);
    await waitFor(() => {
      expect(api.hold.release).not.toBeNull();
    });
    api.hold.release?.();
    await act(async () => {
      await new Promise((r) => setImmediate(r));
    });
    expect(screen.getByRole('switch', { name: 'Interviews: push' }).props.value).toBe(false);
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(api.puts).toHaveLength(1);
    });
    const kinds = (api.puts[0] as { kinds: { kind: string; push: boolean }[] }).kinds;
    expect(kinds.find((k) => k.kind === 'interview')?.push).toBe(false);
  });
});
