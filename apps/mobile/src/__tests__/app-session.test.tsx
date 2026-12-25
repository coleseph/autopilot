/** The real session's wiring (T-910 part 3b) and the app lock at the root (T-911 R10). */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';
import { QueryClient, useData } from '../data';
import { useThisPhone } from '../settings/environment';
import { AppData } from '../shell/app-data';
import { appSource } from '../shell/app-source';
import { LOCKED_COPY } from '../shell/locked-screen';
import { makeAppSession } from '../security/native-session';
import { sessionSource } from '../shell/testing/app-source';
import type * as Ports from '../session/testing/ports';

type TestPorts = typeof Ports;

// jest has no Secure Enclave or StrongBox: the device key is the Web Crypto stand-in the session
// tests use, so only the wiring is under test here.
jest.mock('../security/device-key', () => {
  const { webCryptoDeviceKey } = jest.requireActual<TestPorts>('../session/testing/ports');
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

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);

/** What a call would get now from the root's transport, before anything is sent. */
function Preflight() {
  const { transport } = useData();
  return <Text>{`preflight ${transport.preflight() ?? 'ok'}`}</Text>;
}

function PairingId() {
  const phone = useThisPhone();
  return <Text>{phone.pairingId() === null ? 'no pairing' : 'paired'}</Text>;
}

describe('the real session (T-910 part 3b)', () => {
  it('builds a session over the native adapters when the build can sign in', async () => {
    const made = makeAppSession();
    // Every variant validates responses with the contracts' schemas (T-904 D2).
    expect((await made.session.transport.options()).validateResponses).toBe(true);
    expect(made.kind).toBe('session');
    expect(made.session.transport.kind).toBe('bearer');
    expect(made.lock?.isLocked()).toBe(false);
    const source = appSource({
      fakeTransport: () => null,
      ready: () => true,
      makeSession: () => made,
    });
    expect(source).toBe(made);
  });

  it('gives the settings screens this phone: its pairing once signed in', async () => {
    const rig = await sessionSource({ signIn: true });
    await render(
      <AppData source={rig.source} screen="/" openLink={jest.fn()} randomBytes={bytes}>
        <PairingId />
      </AppData>,
    );
    expect(screen.getByText('paired')).toBeTruthy();
    await screen.unmount();
  });

  it('T-911 R10: the app lock covers the app, refuses every call, and unlocks', async () => {
    const rig = await sessionSource({ signIn: true });
    const client = new QueryClient();
    await render(
      <AppData
        source={rig.source}
        screen="/"
        openLink={jest.fn()}
        client={client}
        randomBytes={bytes}
      >
        <Preflight />
      </AppData>,
    );
    expect(screen.getByText('preflight ok')).toBeTruthy();
    client.set('k', 1);
    await act(() => {
      rig.setLocked(true);
    });
    expect(screen.getByTestId('app-locked')).toBeTruthy();
    expect(screen.getByRole('header', { name: LOCKED_COPY.title })).toBeTruthy();
    // Nothing under the cover is reachable, by sight or by VoiceOver and TalkBack.
    expect(screen.queryByText('preflight signed_out')).toBeNull();
    expect(screen.getByText('preflight signed_out', { includeHiddenElements: true })).toBeTruthy();
    expect(client.get('k')).toBeUndefined();
    await fireEvent.press(screen.getByRole('button', { name: LOCKED_COPY.unlock }));
    await waitFor(() => {
      expect(screen.queryByTestId('app-locked')).toBeNull();
    });
    expect(screen.getByText('preflight ok')).toBeTruthy();
    await screen.unmount();
  });
});
