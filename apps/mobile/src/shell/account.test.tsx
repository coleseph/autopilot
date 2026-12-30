import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { NAV_SECTIONS, mobileHref } from '@autopilot/app-client/nav';
import { QueryClient } from '../data/client';
import type { SessionView } from '../session/machine';
import { AccountMenu } from './account-menu';
import { HOME, ROUTE_TABLE, safeRoute } from './routes';
import { ScreenHeader } from './screen-header';
import { SessionBinding, type SessionPort } from './session-binding';

interface FakeSession extends SessionPort {
  emit(view: SessionView): void;
  readonly signOutCalls: () => number;
  finishSignOut(): void;
}

function fakeSession(initial: SessionView): FakeSession {
  let view = initial;
  let calls = 0;
  let finish: () => void = () => undefined;
  const listeners = new Set<(v: SessionView) => void>();
  return {
    view: () => view,
    subscribe: (l) => {
      listeners.add(l);
      return () => {
        listeners.delete(l);
      };
    },
    signOut: () => {
      calls += 1;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
    emit: (next) => {
      view = next;
      for (const l of listeners) l(next);
    },
    signOutCalls: () => calls,
    finishSignOut: () => {
      finish();
    },
  };
}

const signedIn = (userId: string | null): SessionView => ({ state: 'signed_in', userId });

describe('cache follows the session (T-912 section 5, point 4)', () => {
  it('clears when the user id changes or the session ends, and keeps data for the same user', async () => {
    const client = new QueryClient();
    const session = fakeSession(signedIn('u1'));
    await render(
      <SessionBinding session={session} client={client}>
        {null}
      </SessionBinding>,
    );
    client.set('k', 1);
    await act(() => {
      session.emit(signedIn('u1'));
    });
    expect(client.get('k')).toBeDefined();
    await act(() => {
      session.emit(signedIn(null));
    });
    expect(client.get('k')).toBeDefined();
    await act(() => {
      session.emit(signedIn('u2'));
    });
    expect(client.get('k')).toBeUndefined();
    client.set('k', 2);
    await act(() => {
      session.emit({ state: 'signed_out' });
    });
    expect(client.get('k')).toBeUndefined();
  });
});

describe('account menu (T-912 D3)', () => {
  it('opens a sheet, signs out once however often it is tapped, then clears the cache', async () => {
    const client = new QueryClient();
    const session = fakeSession(signedIn('u1'));
    client.set('k', 1);
    await render(
      <SessionBinding session={session} client={client}>
        <AccountMenu />
      </SessionBinding>,
    );
    await fireEvent.press(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    expect(session.signOutCalls()).toBe(1);
    await act(async () => {
      session.finishSignOut();
      await Promise.resolve();
    });
    expect(client.get('k')).toBeUndefined();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('shows the account entry in a header only when a session is mounted', async () => {
    const view = await render(<ScreenHeader title="Jobs" />);
    expect(screen.queryByRole('button', { name: 'Account menu' })).toBeNull();
    await view.rerender(
      <SessionBinding session={fakeSession(signedIn('u1'))} client={new QueryClient()}>
        <ScreenHeader title="Jobs" />
      </SessionBinding>,
    );
    expect(screen.getByRole('button', { name: 'Account menu' })).toBeTruthy();
  });
});

describe('the end of a session (T-912 section 5, point 4)', () => {
  it('sign out, then sign in as another user: the next person finds an empty cache', async () => {
    const client = new QueryClient();
    const session = fakeSession(signedIn('userA'));
    await render(
      <SessionBinding session={session} client={client}>
        <AccountMenu />
      </SessionBinding>,
    );
    client.set('jobs.feed:{}', { title: 'A only' });
    await fireEvent.press(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await act(async () => {
      session.finishSignOut();
      await Promise.resolve();
    });
    await act(() => {
      session.emit({ state: 'signed_out' });
    });
    await act(() => {
      session.emit(signedIn('userB'));
    });
    expect(client.get('jobs.feed:{}')).toBeUndefined();
    client.set('jobs.feed:{}', { title: 'B only' });
    await act(() => {
      session.emit(signedIn('userB'));
    });
    expect(client.get('jobs.feed:{}')).toBeDefined();
  });

  it('tells the step-up prompt to go away when the session ends, however it ends', async () => {
    const session = fakeSession(signedIn('u1'));
    const ended = jest.fn();
    await render(
      <SessionBinding session={session} client={new QueryClient()} onSessionEnd={ended}>
        <AccountMenu />
      </SessionBinding>,
    );
    expect(ended).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole('button', { name: 'Account menu' }));
    await fireEvent.press(screen.getByRole('button', { name: 'Sign out' }));
    await act(async () => {
      session.finishSignOut();
      await Promise.resolve();
    });
    expect(ended).toHaveBeenCalledTimes(1);
    await act(() => {
      session.emit({ state: 'signed_out' });
    });
    expect(ended).toHaveBeenCalledTimes(2);
  });
});

describe('route table (T-912 D12)', () => {
  it('T-912 AC 4: accepts every section route and sends anything else to Today', () => {
    for (const s of NAV_SECTIONS) expect(safeRoute(mobileHref(s.slug))).toBe(mobileHref(s.slug));
    expect(ROUTE_TABLE).toContain('/more');
    for (const bad of ['/nope', '/more/../secret', '//evil.example', 'https://evil.example', '']) {
      expect(safeRoute(bad)).toBe(HOME);
    }
    expect(HOME).toBe('/today');
  });

  it('T-919 AC 1: opens an application screen only with a well-formed id and a built screen', () => {
    const id = '50000000-0000-4000-8000-000000000001';
    expect(safeRoute(`/applications/${id}`)).toBe(`/applications/${id}`);
    expect(safeRoute(`/review/${id}`)).toBe(`/review/${id}`);
    // The copy sheet is built (T-920).
    expect(safeRoute(`/applications/${id}/copy`)).toBe(`/applications/${id}/copy`);
    for (const bad of [
      '/applications/not-an-id',
      `/applications/${id}/../secret`,
      `/review/${id}/extra`,
      `/applications/${id}/copy/${id}`, // the hidden-answer screen is only opened from the sheet
      `/applications/${id}/copy/extra`,
      `//applications/${id}`,
      `applications/${id}`,
    ]) {
      expect(safeRoute(bad)).toBe(HOME);
    }
  });
});
