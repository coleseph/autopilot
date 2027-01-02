/* eslint-disable max-lines-per-function -- one describe per screen, a case per acceptance criterion */
/** T-931: the phone's Security and Support access screens, over the shared client and a fake API. */
import { act, fireEvent, screen, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { Alert } from 'react-native';
import { createFakeApi } from '@autopilot/app-client/testing';
import { DURATION_OPTIONS, SCOPE_OPTIONS } from '@autopilot/app-client/support';
import { createGrantStore, type Outcome, type Transport } from '@autopilot/app-client';
import { SUPPORT_SCOPES, SupportDuration } from '@autopilot/contracts';
import { DataProvider, QueryClient, UNKNOWN_OUTCOME } from '../data';
import type { StepUp, StepUpAction } from '../session/step-up/controller';
import { StepUpContext } from '../session/step-up/prompt';
import { show } from '../ui/test-support';
import { hubPages } from './hub-screen';
import { ThisPhoneProvider, type ThisPhone } from './environment';
import { SecurityScreen } from './security-screen';
import { SupportScreen } from './support-screen';

const PHONE_ID = '018f0000-0000-7000-8000-0000000000a1';
const OTHER_ID = '018f0000-0000-7000-8000-0000000000b2';

const jsonOk = (items: unknown[]) =>
  Promise.resolve(
    new Response(JSON.stringify({ items }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }),
  );

function listOverride(
  over: { devices?: unknown[]; sessions?: unknown[] },
  input: string | URL,
  init?: RequestInit,
): Promise<Response> | null {
  if (init?.method === 'DELETE' || init?.method === 'POST') return null;
  const url = String(input);
  if (over.devices !== undefined && url.endsWith('/v1/auth/devices')) return jsonOk(over.devices);
  if (over.sessions !== undefined && url.endsWith('/v1/auth/sessions'))
    return jsonOk(over.sessions);
  return null;
}

const grantStore = createGrantStore<string>();

function rig(
  over: { devices?: unknown[]; sessions?: unknown[]; down?: boolean; silent?: boolean } = {},
) {
  const api = createFakeApi();
  const fake = api.fetch;
  const fetchWith = ((input: string | URL, init?: RequestInit) =>
    over.silent === true && init?.method === 'POST'
      ? Promise.reject(new TypeError('network down'))
      : over.down === true
        ? Promise.resolve(
            new Response(
              JSON.stringify({
                error: { code: 'internal', message: 'x', traceId: '0'.repeat(32) },
              }),
              { status: 503, headers: { 'content-type': 'application/json' } },
            ),
          )
        : (listOverride(over, input, init) ?? fake(input, init))) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchWith }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const labels: string[] = [];
  const stepUp: StepUp = {
    view: () => ({ status: 'idle' }),
    subscribe: () => () => {},
    enrollUrl: () => 'https://app.test/settings/security',
    perform: <T,>(action: StepUpAction<T>): Promise<Outcome<T>> => {
      labels.push(action.label);
      // A resumed action runs again with the grant the step-up gave (T-913); a first run carries none.
      return over.silent === true ? action.run(grantStore.issue('g')) : action.run();
    },
    confirm: () => Promise.resolve(),
    dismiss: () => {},
    screenChanged: () => {},
  };
  let lockOn = false;
  const phone: ThisPhone & { signedOut: number } = {
    signedOut: 0,
    pairingId: () => PHONE_ID,
    signOut() {
      this.signedOut += 1;
      return Promise.resolve();
    },
    appLock: {
      enabled: () => Promise.resolve(lockOn),
      set: (on) => {
        lockOn = on;
        return Promise.resolve();
      },
    },
  };
  const wrap = (children: ReactNode) => (
    <DataProvider client={new QueryClient()} transport={transport}>
      <StepUpContext.Provider value={stepUp}>
        <ThisPhoneProvider phone={phone}>{children}</ThisPhoneProvider>
      </StepUpContext.Provider>
    </DataProvider>
  );
  return { api, labels, phone, wrap, lock: () => lockOn };
}

const SESSION = {
  id: 's1',
  current: false,
  createdAt: '2026-12-19T00:00:00.000Z',
  lastActiveAt: '2026-12-19T01:00:00.000Z',
  authMethod: 'passkey',
  device: 'Chrome on macOS',
  ipPrefix: '203.0.113.0/24',
};

const device = (id: string, over: object = {}) => ({
  pairingId: id,
  kind: 'phone',
  platform: 'ios',
  deviceLabel: 'Cole phone',
  pairedAt: '2026-12-19T00:00:00.000Z',
  lastRefreshAt: '2026-12-19T01:00:00.000Z',
  ...over,
});

describe('T-931 Security', () => {
  it('T-931 AC 2: the device list names the phone, its platform and its last use', async () => {
    const r = rig({
      devices: [
        device(PHONE_ID),
        device(OTHER_ID, { deviceLabel: 'Pixel', platform: 'android' }),
        device('018f0000-0000-7000-8000-0000000000c3', {
          kind: 'extension',
          platform: null,
          deviceLabel: 'Laptop',
        }),
      ],
    });
    await show(r.wrap(<SecurityScreen />));
    expect(await screen.findByText('This phone')).toBeTruthy();
    expect(screen.getByText(/Android phone · Paired/u)).toBeTruthy();
    expect(screen.getByText(/Browser extension · Paired/u)).toBeTruthy();
    expect(screen.getAllByText(/last used/u).length).toBeGreaterThanOrEqual(3);
  });

  it('T-931 AC 1: signing out this phone from the list signs it out here at once', async () => {
    const r = rig({ devices: [device(PHONE_ID)] });
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.style === 'destructive')?.onPress?.();
    });
    await show(r.wrap(<SecurityScreen />));
    await userEvent.press(await screen.findByText('Sign out this phone'));
    await waitFor(() => {
      expect(r.phone.signedOut).toBe(1);
    });
    // The session revokes the pairing itself (T-910); the screen sends no device call of its own.
    expect(r.api.seen.some((s) => s.startsWith('DELETE'))).toBe(false);
  });

  it('T-931 AC 1: cancelling the confirmation leaves this phone signed in', async () => {
    const r = rig({ devices: [device(PHONE_ID)] });
    jest.spyOn(Alert, 'alert').mockImplementation((_t, _m, buttons) => {
      buttons?.find((b) => b.style === 'cancel')?.onPress?.();
    });
    await show(r.wrap(<SecurityScreen />));
    await userEvent.press(await screen.findByText('Sign out this phone'));
    await act(async () => {
      await Promise.resolve();
    });
    expect(r.phone.signedOut).toBe(0);
  });

  it('the app lock switch is off by default and saves the choice on this phone', async () => {
    const r = rig({ devices: [device(PHONE_ID)] });
    await show(r.wrap(<SecurityScreen />));
    const toggle = await screen.findByRole('switch', { name: 'App lock' });
    expect(toggle.props.accessibilityState).toMatchObject({ checked: false });
    await fireEvent(toggle, 'valueChange', true);
    await waitFor(() => {
      expect(r.lock()).toBe(true);
    });
  });

  it('removing a different device and signing out other web sessions both go through step-up', async () => {
    const r = rig({
      devices: [device(PHONE_ID), device(OTHER_ID, { deviceLabel: 'Pixel' })],
      sessions: [
        { ...SESSION, id: 's1', current: true },
        { ...SESSION, id: 's2' },
      ],
    });
    await show(r.wrap(<SecurityScreen />));
    await userEvent.press(await screen.findByText('Remove this device'));
    await waitFor(() => {
      expect(r.api.seen).toContain(`DELETE /v1/auth/devices/${OTHER_ID}`);
    });
    await userEvent.press(await screen.findByText('Sign out all other web sessions'));
    await waitFor(() => {
      expect(r.api.seen).toContain('POST /v1/auth/sessions/revoke-others');
    });
    expect(r.labels).toEqual(['Remove a paired device', 'Sign out all your other web sessions']);
  });

  it('a failed load says so in plain words and offers a retry', async () => {
    const r = rig({ down: true });
    await show(r.wrap(<SecurityScreen />));
    expect(await screen.findByText('Could not load your security settings')).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
  });
});

describe('T-931 Support access', () => {
  it('T-931 AC 3: the scopes and durations offered are the shared contract, nothing more', async () => {
    const r = rig();
    await show(r.wrap(<SupportScreen />));
    for (const o of SCOPE_OPTIONS) expect(await screen.findByLabelText(o.label)).toBeTruthy();
    expect(SCOPE_OPTIONS.map((o) => o.value)).toEqual([...SUPPORT_SCOPES]);
    expect(DURATION_OPTIONS.map((o) => o.value)).toEqual(SupportDuration.options);
    for (const o of DURATION_OPTIONS) expect(screen.getByText(o.label)).toBeTruthy();
  });

  it('allowing support access sends the picked scopes and duration through step-up', async () => {
    const r = rig();
    await show(r.wrap(<SupportScreen />));
    await userEvent.press(await screen.findByLabelText(SCOPE_OPTIONS[0]?.label ?? ''));
    await userEvent.press(screen.getByText('24 hours'));
    await userEvent.press(screen.getByRole('button', { name: 'Allow support access' }));
    await waitFor(() => {
      expect(r.api.seen).toContain('POST /v1/support/grants');
    });
    expect(JSON.parse(r.api.bodies.at(-1) ?? '{}')).toEqual({
      scopes: [SCOPE_OPTIONS[0]?.value],
      duration: '24h',
    });
    expect(r.labels).toEqual(['Allow support access']);
  });
  it('T-931 AC 3: a resumed allow with no response says the change may have gone through', async () => {
    const r = rig({ silent: true });
    await show(r.wrap(<SupportScreen />));
    await userEvent.press(await screen.findByLabelText(SCOPE_OPTIONS[0]?.label ?? ''));
    await userEvent.press(screen.getByRole('button', { name: 'Allow support access' }));
    expect(await screen.findByText(UNKNOWN_OUTCOME)).toBeTruthy();
  });
});

describe('T-931 Settings hub', () => {
  it('lists only the settings pages this app has, from the same list web uses', () => {
    expect(hubPages().map((p) => p.href)).toEqual([
      '/settings/security',
      '/settings/notifications',
      '/settings/billing',
      '/settings/privacy',
      '/settings/sending',
      '/settings/employer',
      '/settings/visibility',
      '/settings/data',
      '/settings/support',
    ]);
  });
});
