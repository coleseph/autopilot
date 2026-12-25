/** The root's one data layer (T-912 part 4): sign-in gate, cache emptied on the way out, real data. */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Pressable, Text } from 'react-native';
import { renderRouter, screen as routed } from 'expo-router/testing-library';
import { MOBILE_SCREENS, type InsightsResponse } from '@autopilot/contracts';
import { QueryClient } from '../data';
import { AppData, type AppSource } from '../shell/app-data';
import { appSource } from '../shell/app-source';
import { useSession } from '../shell/session-binding';
import { sessionSource } from '../shell/testing/app-source';

let mockSource: AppSource = { kind: 'none' };
jest.mock('../shell/app-source', () => ({
  ...jest.requireActual<object>('../shell/app-source'),
  appSource: () => mockSource,
}));

const ID = '018f0000-0000-7000-8000-0000000000c3';
const INSIGHTS: InsightsResponse = {
  minSample: 5,
  totals: { submitted: 31, resolved: 26, positive: 7, pending: 5 },
  items: [],
};

/** Every route but the gate, as a URL: groups and `/index` dropped, a `[param]` filled with an id. */
const guardedUrls = MOBILE_SCREENS.filter((s) => s !== 'none' && s !== 'index').map(
  (s) =>
    `/${s
      .replace(/\([^)]+\)\//gu, '')
      .replace(/(^|\/)index$/u, '')
      .replace(/\[[^\]]+\]/gu, ID)}`,
);

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);

function SignOut() {
  const { signOut } = useSession();
  return (
    <Pressable accessibilityRole="button" onPress={() => void signOut()}>
      <Text>Sign out</Text>
    </Pressable>
  );
}

afterEach(() => {
  mockSource = { kind: 'none' };
  jest.useRealTimers();
});

describe('root data layer (T-912 part 4)', () => {
  it('T-912 AC 4: a signed-out start shows sign-in, not data, on every route', async () => {
    const rig = await sessionSource({ signIn: false, answers: { 'GET /v1/insights': INSIGHTS } });
    mockSource = rig.source;
    for (const url of guardedUrls) {
      await renderRouter('./src/app', { initialUrl: url });
      expect(routed).toHavePathname('/');
      expect(routed.getByTestId('home-title')).toBeTruthy();
      await routed.unmount();
    }
    expect(rig.seen).toEqual([]);
  });

  it('a build that cannot sign in yet shows only the gate, and its transport sends nothing', async () => {
    await renderRouter('./src/app', { initialUrl: '/more/insights' });
    expect(routed).toHavePathname('/');
    await routed.unmount();
    const source = appSource({ fakeTransport: () => null, ready: () => true, makeSession: null });
    expect(source.kind).toBe('none');
  });

  it('T-912 AC 4: a real-build route renders data through the root provider, with the bearer', async () => {
    const rig = await sessionSource({ signIn: true, answers: { 'GET /v1/insights': INSIGHTS } });
    mockSource = rig.source;
    await renderRouter('./src/app', { initialUrl: '/more/insights' });
    expect(routed).toHavePathname('/more/insights');
    expect(await routed.findByTestId('insights-empty')).toHaveTextContent(
      /26 of your 31 submitted applications have an outcome/,
    );
    expect(rig.seen).toEqual(['GET /v1/insights bearer']);
    await routed.unmount();
  });

  it('sends a signed-in person from the gate on to Today', async () => {
    mockSource = (await sessionSource({ signIn: true })).source;
    await renderRouter('./src/app', { initialUrl: '/' });
    expect(routed).toHavePathname('/today');
    await routed.unmount();
  });
});

describe('root data layer, the way out (T-912 part 4)', () => {
  it('T-912 AC 4: sign-out empties the cache and closes an open step-up prompt', async () => {
    const rig = await sessionSource({ signIn: true });
    const client = new QueryClient();
    const dismiss = jest.spyOn(rig.source.stepUp, 'dismiss');
    await render(
      <AppData
        source={rig.source}
        screen="/"
        openLink={jest.fn()}
        client={client}
        randomBytes={bytes}
      >
        <SignOut />
      </AppData>,
    );
    client.set('k', 1);
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() => {
      expect(rig.source.session.view().state).toBe('signed_out');
    });
    expect(client.get('k')).toBeUndefined();
    expect(dismiss).toHaveBeenCalled();
    await screen.unmount();
  });

  it('the app lock empties the cache and closes the prompt too', async () => {
    const rig = await sessionSource({ signIn: true });
    const client = new QueryClient();
    const dismiss = jest.spyOn(rig.source.stepUp, 'dismiss');
    await render(
      <AppData
        source={rig.source}
        screen="/"
        openLink={jest.fn()}
        client={client}
        randomBytes={bytes}
      >
        <Text>in</Text>
      </AppData>,
    );
    client.set('k', 1);
    await act(() => {
      rig.setLocked(true);
    });
    expect(client.get('k')).toBeUndefined();
    expect(dismiss).toHaveBeenCalledTimes(1);
    await screen.unmount();
  });
});

describe('root data layer, fake-API builds (T-912 part 4)', () => {
  it('the fake-API builds swap their transport in at the root', async () => {
    const fetch = jest.fn(() =>
      Promise.resolve(
        new Response(JSON.stringify(INSIGHTS), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    const options = () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch,
      });
    mockSource = {
      kind: 'fake',
      transport: { kind: 'bearer', preflight: () => null, options, randomBytes: bytes },
    };
    await renderRouter('./src/app', { initialUrl: '/more/insights' });
    expect(routed).toHavePathname('/more/insights');
    expect(await routed.findByTestId('insights-empty')).toBeTruthy();
    expect(fetch).toHaveBeenCalledTimes(1);
    await routed.unmount();
  });
});
