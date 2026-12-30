import { act, renderHook } from '@testing-library/react-native';
/** T-914: the production session is wired to send the build's version and to show the update page. */
import type { SessionConfig, SessionPorts } from '../session/ports';
import type * as Ports from '../session/testing/ports';
import type * as Session from '../session/session';
import { createSession } from '../session/session';
import { makeAppSession } from './native-session';
import { resetUpdateRequiredForTests, useUpdateRequired } from '../data/update-required';

let mockVersion: unknown = '2.3.4';
jest.mock('expo-constants', () => ({
  __esModule: true,
  default: {
    get expoConfig() {
      return { version: mockVersion };
    },
  },
}));
jest.mock('../security/device-key', () => {
  const { webCryptoDeviceKey } = jest.requireActual<typeof Ports>('../session/testing/ports');
  return {
    ...jest.requireActual<object>('../security/device-key'),
    createDeviceKey: webCryptoDeviceKey,
  };
});
jest.mock('../config/runtime', () => ({
  runtimeConfig: () => ({
    variant: 'dev',
    apiOrigin: 'https://api.example.test',
    webOrigin: 'https://app.example.test',
  }),
}));
jest.mock('../session/session', () => {
  const actual = jest.requireActual<typeof Session>('../session/session');
  return { ...actual, createSession: jest.fn(actual.createSession) };
});

const lastCall = (): { ports: SessionPorts; config: SessionConfig } => {
  const calls = (createSession as jest.Mock).mock.calls as [SessionPorts, SessionConfig][];
  const call = calls[calls.length - 1];
  if (call === undefined) throw new Error('createSession was not called');
  return { ports: call[0], config: call[1] };
};

afterEach(() => {
  resetUpdateRequiredForTests();
  mockVersion = '2.3.4';
});

describe('makeAppSession wiring (T-914)', () => {
  it('T-914: passes the build version and platform to the session', () => {
    makeAppSession();
    const { config } = lastCall();
    expect(config.appVersion).toBe('2.3.4');
    expect(config.platform).toBeDefined();
  });

  it('T-914: a build with no usable version sends none, never a made-up one', () => {
    for (const bad of [undefined, '', 'next', '1.2.3-beta']) {
      mockVersion = bad;
      makeAppSession();
      expect(lastCall().config).not.toHaveProperty('appVersion');
    }
  });

  it('T-914: a 426 on pairing or refresh reaches the update page', async () => {
    makeAppSession();
    const { ports } = lastCall();
    expect(ports.onUpdateRequired).toBeDefined();
    const hook = await renderHook(() => useUpdateRequired());
    expect(hook.result.current).toBe(false);
    await act(() => {
      ports.onUpdateRequired?.();
      return Promise.resolve();
    });
    expect(hook.result.current).toBe(true);
  });
});
