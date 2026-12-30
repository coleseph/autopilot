import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { fieldItem, makeApi, page, renderWithData } from '../today/rig';
import { PUSH_COPY } from './copy';
import { PushRoot, type PushStore } from './PushRoot';
import type { DeviceToken, PushPort } from './push-flow';

const mockPush = jest.fn();
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: mockPush }),
}));

const TOKEN: DeviceToken = { provider: 'apns', token: 'ab'.repeat(32) };

function fakePort(os: 'undetermined' | 'granted') {
  const calls = { prompts: 0, badges: [] as number[] };
  let current = os;
  let tap: ((d: unknown) => void) | undefined;
  const port: PushPort = {
    permission: () => Promise.resolve(current),
    request: () => {
      calls.prompts += 1;
      current = 'granted';
      return Promise.resolve(current);
    },
    deviceToken: () => Promise.resolve(TOKEN),
    onTokenChange: () => () => undefined,
    setChannels: () => Promise.resolve(),
    setBadge: (n) => {
      calls.badges.push(n);
      return Promise.resolve();
    },
    firstResponse: () => Promise.resolve(null),
    onResponse: (l) => {
      tap = l;
      return () => undefined;
    },
    openSettings: () => Promise.resolve(),
  };
  return { port, calls, tap: (d: unknown) => tap?.(d) };
}

function memoryStore(): PushStore & { asked: () => boolean } {
  let asked = false;
  return {
    pushAsked: () => Promise.resolve(asked),
    markPushAsked: () => {
      asked = true;
      return Promise.resolve();
    },
    asked: () => asked,
  };
}

async function mount(os: 'undetermined' | 'granted', items: unknown[]) {
  const { api, transport } = makeApi();
  api.answer('GET /v1/needs-you', page(items));
  api.answer('PUT /v1/notifications/push/native', { ok: true });
  const fake = fakePort(os);
  const store = memoryStore();
  await renderWithData(
    <PushRoot port={fake.port} apnsEnv="sandbox" store={store} />,
    api,
    transport,
  );
  return { api, fake, store };
}

describe('PushRoot (T-935 part 2)', () => {
  beforeEach(() => {
    mockPush.mockClear();
  });

  it('T-935 part 2: nothing is offered while nothing needs the person', async () => {
    const { fake, store } = await mount('undetermined', []);
    await waitFor(() => {
      expect(fake.calls.badges).toEqual([]);
    });
    expect(screen.queryByText(PUSH_COPY.title)).toBeNull();
    expect(fake.calls.prompts).toBe(0);
    expect(store.asked()).toBe(false);
  });

  it('T-935 part 2: the first needs-you item offers our sheet; yes shows the system prompt once and registers', async () => {
    const { api, fake, store } = await mount('undetermined', [fieldItem(1)]);
    expect(await screen.findByText(PUSH_COPY.title)).toBeTruthy();
    expect(fake.calls.prompts).toBe(0);
    await fireEvent.press(screen.getByText(PUSH_COPY.allow));
    await waitFor(() => {
      expect(fake.calls.prompts).toBe(1);
    });
    expect(store.asked()).toBe(true);
    await waitFor(() => {
      expect(api.seen.map((s) => s.key)).toContain('PUT /v1/notifications/push/native');
    });
    expect(api.seen.find((s) => s.key.startsWith('PUT'))?.body).toEqual({
      provider: 'apns',
      token: TOKEN.token,
      apnsEnv: 'sandbox',
    });
  });

  it('T-935 part 2: "Not now" keeps the one system prompt for later', async () => {
    const { fake, store } = await mount('undetermined', [fieldItem(1)]);
    await fireEvent.press(await screen.findByText(PUSH_COPY.later, { exact: true }));
    expect(fake.calls.prompts).toBe(0);
    expect(store.asked()).toBe(false);
  });

  it('T-935 AC 1: a tap while the app runs opens the screen its kind names; the badge follows the open count', async () => {
    const { fake } = await mount('granted', [fieldItem(1), fieldItem(2)]);
    await waitFor(() => {
      expect(fake.calls.badges).toEqual([2]);
    });
    await act(async () => {
      fake.tap({ kind: 'interview', nid: 'n' });
      await Promise.resolve();
    });
    expect(mockPush).toHaveBeenCalledWith('/interviews');
  });
});
