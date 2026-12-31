import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import Index from '../app/index';
import { noticeText } from '../session/notice-copy';
import * as ready from '../session/ready';
import { AppData } from '../shell/app-data';
import { sessionSource } from '../shell/testing/app-source';

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i + 1);

describe('sign-in gate (T-910 section 10)', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('is ready now that the native vault and device key are wired (T-910 part 3b)', () => {
    expect(ready.NATIVE_ADAPTERS_PENDING).toEqual([]);
    expect(ready.isSessionReady()).toBe(true);
  });

  it('shows no sign-in button while a native adapter is pending, or with no session', async () => {
    await render(<Index />);
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    await screen.unmount();
    jest.spyOn(ready, 'isSessionReady').mockReturnValue(false);
    const rig = await sessionSource({ signIn: false });
    await render(
      <AppData source={rig.source} screen="/" openLink={jest.fn()} randomBytes={bytes}>
        <Index />
      </AppData>,
    );
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
    await screen.unmount();
  });

  it('shows the sign-in button to a signed-out session, and it signs in', async () => {
    const rig = await sessionSource({ signIn: false });
    await render(
      <AppData source={rig.source} screen="/" openLink={jest.fn()} randomBytes={bytes}>
        <Index />
      </AppData>,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => {
      expect(rig.source.session.view().state).toBe('signed_in');
    });
    await screen.unmount();
  });

  it('T-910 AC 3: a disconnected phone returns to sign-in and says why in plain words', async () => {
    const rig = await sessionSource({ signIn: true });
    rig.api.revoke();
    rig.api.expireAccess();
    await rig.source.session.recheck();
    expect(rig.source.session.view()).toEqual({ state: 'signed_out', notice: 'revoked' });
    await render(
      <AppData source={rig.source} screen="/" openLink={jest.fn()} randomBytes={bytes}>
        <Index />
      </AppData>,
    );
    const notice = await screen.findByTestId('signed-out-notice');
    expect(notice.props.children).toBe(noticeText('revoked'));
    expect(noticeText('revoked')).toMatch(/disconnected from your account/u);
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
    await screen.unmount();
  });
});
