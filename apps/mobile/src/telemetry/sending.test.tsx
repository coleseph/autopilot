/** T-936 sending: when health events go out, and the two sources wired in with it. */
import { act, render, screen } from '@testing-library/react-native';
import { Text } from 'react-native';
import { run, type Transport } from '@autopilot/app-client';
import { authMe, callRoute } from '@autopilot/contracts';
import { AppData } from '../shell/app-data';
import { sessionSource } from '../shell/testing/app-source';
import { installRejectionTracker, type RejectionTrackerHost } from './crash';
import { startSending } from './sender';
import { FLUSH_EVERY_MS } from './telemetry';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);
const TRANSPORT = {} as Transport;

/** A timer and a background signal the test fires by hand. */
function triggers() {
  const timers: (() => void)[] = [];
  const background: (() => void)[] = [];
  return {
    every: (_ms: number, fn: () => void) => {
      timers.push(fn);
      return () => {
        timers.splice(timers.indexOf(fn), 1);
      };
    },
    onBackground: (fn: () => void) => {
      background.push(fn);
      return () => {
        background.splice(background.indexOf(fn), 1);
      };
    },
    tick: () => {
      for (const t of [...timers]) t();
    },
    toBackground: () => {
      for (const b of [...background]) b();
    },
    live: () => timers.length + background.length,
  };
}

describe('startSending (T-936 D6)', () => {
  it('T-936 AC 3: flushes at start, on every tick and on background, one flush at a time', async () => {
    const t = triggers();
    let release: () => void = () => undefined;
    const flush = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const stop = startSending({ ...t, flush, transport: TRANSPORT, canSend: () => true });
    expect(flush).toHaveBeenCalledTimes(1);
    t.tick();
    expect(flush).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    t.tick();
    expect(flush).toHaveBeenCalledTimes(2);
    await act(async () => {
      release();
      await Promise.resolve();
    });
    t.toBackground();
    expect(flush).toHaveBeenCalledTimes(3);
    stop();
    expect(t.live()).toBe(0);
  });

  it('asks the gate before every flush, and a failed flush stops nothing', async () => {
    const t = triggers();
    let open = false;
    const flush = jest.fn(() => Promise.reject(new Error('down')));
    startSending({ ...t, flush, transport: TRANSPORT, canSend: () => open });
    t.tick();
    expect(flush).not.toHaveBeenCalled();
    open = true;
    t.tick();
    await act(async () => {
      await Promise.resolve();
    });
    t.tick();
    expect(flush).toHaveBeenCalledTimes(2);
  });

  it('sends every 60 seconds', () => {
    expect(FLUSH_EVERY_MS).toBe(60_000);
  });
});

describe('failed calls (T-936 D9)', () => {
  it('T-936 AC 3: the session tells telemetry about a failed call, with its trace id', async () => {
    const onCallFailed = jest.fn();
    const rig = await sessionSource({ signIn: true, onCallFailed, failWith: 503 });
    await run(rig.source.session.transport, (opts) => callRoute(authMe, {}, opts));
    const [failure] = onCallFailed.mock.calls[0] as [
      { route: string; status: number; traceId: string },
    ];
    expect(failure.route).toBe('auth.me');
    expect(failure.status).toBe(503);
    expect(failure.traceId).toMatch(/^[0-9a-f]{32}$/u);
  });
});

describe('unhandled rejections (T-936 D3)', () => {
  it('records class and positions only, never the message', () => {
    let onUnhandled: ((id: number, error: unknown) => void) | undefined;
    const host: RejectionTrackerHost = {
      enablePromiseRejectionTracker: (o) => {
        onUnhandled = o.onUnhandled;
      },
    };
    const drafts: unknown[] = [];
    expect(
      installRejectionTracker({
        host,
        screen: () => 'index',
        uptimeMs: () => 42,
        onRejection: (d) => drafts.push(d),
      }),
    ).toBe(true);
    const err = new TypeError('secret@example.com');
    err.stack = 'TypeError: secret@example.com\n    at f (index.android.bundle:12:34)';
    onUnhandled?.(1, err);
    expect(drafts).toEqual([
      {
        name: 'app.crash',
        kind: 'unhandled_rejection',
        errorClass: 'TypeError',
        screen: 'index',
        uptimeMs: 42,
        frames: [{ b: 0, l: 12, c: 34 }],
        restarted: false,
      },
    ]);
    expect(JSON.stringify(drafts)).not.toContain('secret');
  });

  it('does nothing on a runtime without the tracker', () => {
    expect(
      installRejectionTracker({
        host: undefined,
        screen: () => 'index',
        uptimeMs: () => 0,
        onRejection: jest.fn(),
      }),
    ).toBe(false);
  });
});

describe('sending at the root (T-936, T-912 part 4)', () => {
  it('T-936 AC 3: sends only while signed in and unlocked, and stops on lock and sign-out', async () => {
    const rig = await sessionSource({ signIn: true });
    const t = triggers();
    const flush = jest.fn(() => Promise.resolve());
    await render(
      <AppData
        source={rig.source}
        screen="/"
        openLink={jest.fn()}
        randomBytes={bytes}
        telemetry={{ flush, every: t.every, onBackground: t.onBackground }}
      >
        <Text>app</Text>
      </AppData>,
    );
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush).toHaveBeenCalledWith(rig.source.session.transport);
    await act(() => {
      rig.setLocked(true);
    });
    expect(t.live()).toBe(0);
    t.tick();
    t.toBackground();
    expect(flush).toHaveBeenCalledTimes(1);
    await act(() => {
      rig.setLocked(false);
    });
    expect(flush).toHaveBeenCalledTimes(2);
    await act(async () => {
      await rig.source.session.signOut();
    });
    expect(t.live()).toBe(0);
    expect(flush).toHaveBeenCalledTimes(2);
    expect(screen.getByText('app')).toBeTruthy();
    await screen.unmount();
  });

  it('never starts for a signed-out session', async () => {
    const rig = await sessionSource({ signIn: false });
    const t = triggers();
    const flush = jest.fn(() => Promise.resolve());
    await render(
      <AppData
        source={rig.source}
        screen="/"
        openLink={jest.fn()}
        randomBytes={bytes}
        telemetry={{ flush, every: t.every, onBackground: t.onBackground }}
      >
        <Text>app</Text>
      </AppData>,
    );
    expect(flush).not.toHaveBeenCalled();
    expect(t.live()).toBe(0);
    await screen.unmount();
  });
});
