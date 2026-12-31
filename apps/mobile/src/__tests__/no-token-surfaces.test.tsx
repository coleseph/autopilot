/**
 * T-910 AC 2, the surfaces that need the app: after a sign-in, a refresh, a failure and a
 * sign-out, the access token and the refresh token appear in no rendered screen or link target
 * (the navigation state is the links and redirects the screens render), and in no crash report
 * even when the error that crashed the app carries them in its message and stack. The logs,
 * console, views, errors, persisted vault fields and request URLs are scanned by
 * session/no-token.test.ts.
 */
import { callRoute, filesGet } from '@autopilot/contracts';
import { FILE_ID } from '@autopilot/app-client/testing';
import { render, screen } from '@testing-library/react-native';
import Index from '../app/index';
import { AppData } from '../shell/app-data';
import { sessionSource } from '../shell/testing/app-source';
import { crashDraft } from '../telemetry/crash';

jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  const React = jest.requireActual<typeof import('react')>('react');
  const label = (props: { href: string; testID?: string; children?: React.ReactNode }) =>
    React.createElement(Text, { testID: props.testID ?? 'redirect' }, props.href);
  return { Redirect: label, Link: label };
});

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);

describe('T-910 AC 2: no token on a screen, in a link or in a crash report', () => {
  it('scans every rendered state and the crash path for the issued tokens', async () => {
    const rig = await sessionSource({ signIn: true });
    const opts = await rig.source.session.transport.options();
    rig.api.expireAccess();
    await callRoute(filesGet, { params: { id: FILE_ID } }, opts);
    const access = rig.api.issued.access;
    const refresh = rig.api.issued.refresh;
    expect(access.length).toBeGreaterThanOrEqual(2);
    expect(refresh.length).toBeGreaterThanOrEqual(2);

    const rendered: string[] = [];
    const mount = async (shows: string) => {
      await render(
        <AppData source={rig.source} screen="/" openLink={jest.fn()} randomBytes={bytes}>
          <Index />
        </AppData>,
      );
      // Say which state each mount is in, so the scan cannot pass on an empty screen.
      await screen.findByTestId(shows);
      rendered.push(JSON.stringify(screen.toJSON()));
      await screen.unmount();
    };
    // Signed in, holding a live access token after the refresh: the gate sends the person on.
    expect(rig.source.session.view().state).toBe('signed_in');
    await mount('redirect');
    // A refusal that wipes the session, while signed in: the notice shows, with no token.
    rig.api.revoke();
    rig.api.expireAccess();
    await rig.source.session.recheck();
    expect(rig.source.session.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
    await mount('signed-out-notice');
    // Signed out on purpose.
    await rig.source.session.signOut();
    await mount('home-title');

    const tokens = [...access, ...refresh];
    const leaky = new Error(`refresh failed for ${tokens.join(' ')}`);
    leaky.stack = tokens.map((t) => `at ${t} (index.android.bundle:12:34)`).join('\n');
    const places = {
      screens: rendered.join('\n'),
      crash: JSON.stringify(crashDraft(leaky, 'js_fatal', '(tabs)/today/index', 1500)),
    };
    for (const [where, text] of Object.entries(places)) {
      expect(text.length).toBeGreaterThan(2);
      for (const t of tokens)
        expect({ where, leaked: text.includes(t) }).toEqual({ where, leaked: false });
      expect({ where, mrt: text.includes('ap_mrt_') }).toEqual({ where, mrt: false });
      expect({ where, jwt: /eyJ[\w-]+\.[\w-]+/u.test(text) }).toEqual({ where, jwt: false });
    }
  });
});
