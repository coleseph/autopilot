import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import type { ReactNode } from 'react';
import type { Call, Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient, useQuery, useWrite, keyOf } from '../data';
import { formatAge } from './age';
import { OldDataBanner, WriteNote } from './notes';
import { StateView, stateKindFor, type StateKind } from './state-view';
import { MinVersionProvider, isUpdateNeeded, useUpdateNeeded } from './update-gate';

const TRACE = 'abcdef0123456789abcdef0123456789';

describe('StateView (T-912 D10)', () => {
  const kinds: readonly StateKind[] = [
    'loading',
    'empty',
    'error',
    'offline',
    'rate_limited',
    'update_needed',
  ];

  it('renders each of the six states', async () => {
    for (const kind of kinds) {
      const view = await render(<StateView kind={kind} title="Nothing here" description="Soon" />);
      expect(view.toJSON()).not.toBeNull();
      await view.unmount();
    }
  });

  it('error shows only the first 8 characters of the trace id, never the full id', async () => {
    await render(<StateView kind="error" traceId={TRACE} />);
    expect(screen.getByText('Reference: abcdef01')).toBeTruthy();
    expect(screen.queryByText(new RegExp(TRACE, 'u'))).toBeNull();
  });

  it('Try again calls the handler once per tap, and update_needed has none', async () => {
    const onRetry = jest.fn();
    const view = await render(<StateView kind="rate_limited" onRetry={onRetry} />);
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    await view.unmount();
    await render(<StateView kind="update_needed" onRetry={onRetry} />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('maps a failure to one state: 503 is an error, no response is offline', () => {
    expect(stateKindFor('unavailable', false)).toBe('error');
    expect(stateKindFor('unavailable', true)).toBe('offline');
    expect(stateKindFor('limit_reached', false)).toBe('rate_limited');
    expect(stateKindFor('signed_out', true)).toBeNull();
    expect(stateKindFor('not_found', false)).toBe('error');
  });
});

describe('update gate (T-912 D11)', () => {
  it('needs an update only below the minimum, and never on a minimum it cannot read', () => {
    expect(isUpdateNeeded('1.4.2', '1.5.0')).toBe(true);
    expect(isUpdateNeeded('1.5.0', '1.5.0')).toBe(false);
    expect(isUpdateNeeded('2.0.0', '1.9.9')).toBe(false);
    expect(isUpdateNeeded('1.4.2', null)).toBe(false);
    expect(isUpdateNeeded('1.4.2', 'soon')).toBe(false);
  });

  it('reads the minimum from the port, and defaults to none', async () => {
    const wrapper = ({ children }: { children: ReactNode }) => (
      <MinVersionProvider port={{ minVersion: () => '9.0.0' }}>{children}</MinVersionProvider>
    );
    const gated = await renderHook(() => useUpdateNeeded('1.0.0'), { wrapper });
    expect(gated.result.current).toBe(true);
    const open = await renderHook(() => useUpdateNeeded('1.0.0'));
    expect(open.result.current).toBe(false);
  });
});

describe('notes (T-912 AC 2)', () => {
  it('says how old the data is', async () => {
    expect(formatAge(0)).toBe('just now');
    expect(formatAge(5 * 60_000)).toBe('5 min ago');
    expect(formatAge(3 * 3_600_000)).toBe('3 h ago');
    expect(formatAge(2 * 86_400_000)).toBe('2 d ago');
    await render(<OldDataBanner fetchedAt={0} now={5 * 60_000} />);
    expect(screen.getByText('Old data, updated 5 min ago')).toBeTruthy();
  });

  it('explains a blocked write and an unknown outcome, and says nothing otherwise', async () => {
    const view = await render(<WriteNote state={{ status: 'blocked' }} />);
    expect(screen.getByText('You are offline. Reconnect to save changes.')).toBeTruthy();
    await view.rerender(
      <WriteNote
        state={{ status: 'failed', reason: 'unavailable', traceId: TRACE, unknownOutcome: true }}
      />,
    );
    expect(screen.getByText(/may have gone through/u)).toBeTruthy();
    await view.rerender(<WriteNote state={{ status: 'done' }} />);
    expect(view.toJSON()).toBeNull();
  });
});

const feedKey = keyOf('jobs.feed');

function offlineTransport(calls: string[]): Transport {
  return {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string) => {
          calls.push(url);
          return Promise.reject(new TypeError('Network request failed'));
        }) as unknown as typeof fetch,
      }),
  };
}

const callApi =
  <T,>(path: string, value: T) =>
  (call: Call) =>
    call(async (opts) => {
      await (opts.fetch ?? fetch)(`http://api.test${path}`, {});
      return value;
    });

const loadFeed = callApi('/v1/a', { title: 'Fresh jobs' });
const saveFeed = callApi('/v1/b', true);

function FeedScreen({ now }: { readonly now: number }) {
  const q = useQuery<{ title: string }>(feedKey, loadFeed);
  const w = useWrite(saveFeed);
  if (q.state.status !== 'ready') return <Text>{q.state.status}</Text>;
  return (
    <>
      {q.state.old ? <OldDataBanner fetchedAt={q.state.fetchedAt} now={now} /> : null}
      <Text>{q.state.data.title}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Save"
        accessibilityState={{ disabled: q.state.old }}
        onPress={() => {
          void w.run(undefined);
        }}
      >
        <Text>Save</Text>
      </Pressable>
      <WriteNote state={w.state} />
    </>
  );
}

describe('a screen that goes offline (T-912 AC 2)', () => {
  it('T-912 AC 2: shows the old data with its banner, and a save that is blocked with the reason', async () => {
    let t = 0;
    const client = new QueryClient({ now: () => t });
    const calls: string[] = [];
    client.set(feedKey, { title: 'Cached jobs' });
    t = 5 * 60_000;
    await render(
      <DataProvider client={client} transport={offlineTransport(calls)}>
        <FeedScreen now={t} />
      </DataProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(client.isOffline()).toBe(true);
    expect(screen.getByText('Cached jobs')).toBeTruthy();
    expect(screen.getByText('Old data, updated 5 min ago')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    await fireEvent.press(screen.getByRole('button', { name: 'Save' }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText('You are offline. Reconnect to save changes.')).toBeTruthy();
    expect(calls).toEqual(['http://api.test/v1/a']);
  });
});
