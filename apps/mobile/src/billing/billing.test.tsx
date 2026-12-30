/* eslint-disable max-lines-per-function -- one describe, a case per acceptance criterion */
/** T-933: Settings > Billing on the phone, over the shared client and a fake API. */
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import { createFakeApi } from '@autopilot/app-client/testing';
import type { Outcome, Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import type { StepUp, StepUpAction } from '../session/step-up/controller';
import { StepUpContext } from '../session/step-up/prompt';
import { show } from '../ui/test-support';
import { BillingScreen } from './billing-screen';
import { StoreLinksContext, type StoreLinks } from './store-links';
import type { Storefront } from '@autopilot/app-client/billing';

const PAY_URL = 'https://checkout.stripe.com/c/pay/cs_test_1';
const PORTAL_URL = 'https://billing.stripe.com/p/session/x';

const json = (body: unknown, status = 200) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );

interface Opts {
  plan?: 'free' | 'pro';
  links?: { ios: boolean; android: boolean };
  storefront?: Storefront | (() => Storefront);
  platform?: 'ios' | 'android';
  token?: string | null;
  checkoutUrl?: string;
  launch?: 'opened' | 'canceled' | 'failed';
}

function rig(o: Opts = {}) {
  const api = createFakeApi();
  const state = {
    plan: o.plan ?? 'free',
    links: o.links ?? { ios: true, android: true },
    posts: [] as { url: string; body: unknown }[],
    gets: 0,
  };
  const view = () => ({
    plan: state.plan,
    catalogVersion: 1,
    entitlements: { dailyCap: 5, weeklyCap: 20, voiceMinutesMonth: 10, agentDraftsWeek: 5 },
    subscription:
      state.plan === 'pro'
        ? { status: 'active', periodEnd: '2027-01-19T00:00:00.000Z', cancelAtPeriodEnd: false }
        : null,
    purchaseLinks: state.links,
  });
  const fetchWith = ((input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      state.posts.push({
        url,
        body: typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      return json({ url: url.includes('/portal') ? PORTAL_URL : (o.checkoutUrl ?? PAY_URL) });
    }
    if (url.endsWith('/v1/billing')) {
      state.gets += 1;
      return json(view());
    }
    return api.fetch(input, init);
  }) as typeof fetch;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: () => Promise.resolve({ baseUrl: 'https://api.test', fetch: fetchWith }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const opened: string[] = [];
  const labels: string[] = [];
  const links: StoreLinks = {
    platform: o.platform ?? 'ios',
    storefront: () =>
      Promise.resolve(typeof o.storefront === 'function' ? o.storefront() : (o.storefront ?? 'US')),
    androidLinkToken: () => Promise.resolve(o.token === undefined ? 'tok_1' : o.token),
    open: (url) => {
      opened.push(url);
      return Promise.resolve(o.launch ?? 'opened');
    },
  };
  const stepUp: StepUp = {
    view: () => ({ status: 'idle' }),
    subscribe: () => () => {},
    enrollUrl: () => 'https://app.test/settings/security',
    perform: <T,>(action: StepUpAction<T>): Promise<Outcome<T>> => {
      labels.push(action.label);
      return action.run();
    },
    confirm: () => Promise.resolve(),
    dismiss: () => {},
    screenChanged: () => {},
  };
  const ui: ReactNode = (
    <DataProvider client={new QueryClient()} transport={transport}>
      <StepUpContext.Provider value={stepUp}>
        <StoreLinksContext.Provider value={links}>
          <BillingScreen />
        </StoreLinksContext.Provider>
      </StepUpContext.Provider>
    </DataProvider>
  );
  return { state, ui, opened, labels };
}

let listeners: ((s: AppStateStatus) => void)[] = [];
beforeEach(() => {
  listeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, fn) => {
    listeners.push(fn);
    return { remove: () => (listeners = listeners.filter((l) => l !== fn)) };
  });
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});
const foreground = () =>
  act(() => {
    listeners.forEach((l) => {
      l('active');
    });
  });

describe('T-933 Billing on the phone', () => {
  it.each(['other', 'unknown'] as const)(
    'shows plan and limits, and no link or buying hint, on a %s storefront',
    async (storefront) => {
      const r = rig({ storefront });
      await show(r.ui);
      expect(await screen.findByText('Free')).toBeTruthy();
      await act(async () => {});
      expect(screen.getByText(/Applications a day: 5/u)).toBeTruthy();
      expect(screen.queryByText('Upgrade to Pro')).toBeNull();
      expect(screen.queryByText('Manage payment and plan')).toBeNull();
      expect(screen.queryByText(/website|Stripe|pay/iu)).toBeNull();
    },
  );

  it('hides Upgrade while the platform switch is on, even on a US storefront', async () => {
    const r = rig({ links: { ios: false, android: true } });
    await show(r.ui);
    await screen.findByText('Free');
    await act(async () => {});
    expect(screen.queryByText('Upgrade to Pro')).toBeNull();
  });

  it('hides Manage payment while the platform switch is on, even on a US storefront', async () => {
    const r = rig({ plan: 'pro', links: { ios: false, android: true } });
    await show(r.ui);
    await screen.findByText('Pro');
    await act(async () => {});
    expect(screen.queryByText('Manage payment and plan')).toBeNull();
  });

  it("the other platform's switch does not hide this one's links", async () => {
    const r = rig({ platform: 'android', links: { ios: false, android: true } });
    await show(r.ui);
    expect(await screen.findByText('Upgrade to Pro')).toBeTruthy();
  });

  it('Upgrade says where it goes first, then opens the Stripe page in the browser (iOS)', async () => {
    const r = rig();
    await show(r.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    expect(screen.getByText(/pay on Autopilot's website through Stripe/u)).toBeTruthy();
    expect(r.state.posts).toEqual([]);
    await userEvent.press(screen.getByText('Continue'));
    await waitFor(() => {
      expect(r.opened).toEqual([PAY_URL]);
    });
    expect(r.state.posts.map((p) => p.body)).toEqual([
      { product: 'pro_monthly', client: 'ios', storefront: 'USA' },
    ]);
  });

  it('cancelling the sheet sends nothing', async () => {
    const r = rig();
    await show(r.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    await userEvent.press(screen.getByText('Cancel'));
    await act(async () => {});
    expect(r.state.posts).toEqual([]);
    expect(r.opened).toEqual([]);
  });

  it('Android sends a fresh one-use token, and no link-out without one', async () => {
    const r = rig({ platform: 'android' });
    await show(r.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    await userEvent.press(screen.getByText('Continue'));
    await waitFor(() => {
      expect(r.opened).toEqual([PAY_URL]);
    });
    expect(r.state.posts.map((p) => p.body)).toEqual([
      { product: 'pro_monthly', client: 'android', playToken: 'tok_1' },
    ]);
  });

  it('Android with no token sends no checkout and opens nothing', async () => {
    const none = rig({ platform: 'android', token: null });
    await show(none.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    await userEvent.press(screen.getByText('Continue'));
    await act(async () => {});
    expect(none.state.posts).toEqual([]);
    expect(none.opened).toEqual([]);
  });

  it('never opens a URL that is not a Stripe page', async () => {
    const r = rig({ checkoutUrl: 'https://evil.example.test/pay' });
    await show(r.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    await userEvent.press(screen.getByText('Continue'));
    await act(async () => {});
    expect(r.opened).toEqual([]);
  });

  it('asks the store again before the link-out: a changed storefront sends nothing', async () => {
    let now: Storefront = 'US';
    const r = rig({ storefront: () => now });
    await show(r.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    now = 'other';
    await userEvent.press(screen.getByText('Continue'));
    await act(async () => {});
    expect(r.state.posts).toEqual([]);
    expect(r.opened).toEqual([]);
    // The links just go away: no failure text, and nothing about where to buy.
    expect(screen.queryByText('Upgrade to Pro')).toBeNull();
    expect(screen.queryByText(/no subscription|not found/iu)).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Manage payment goes through the step-up and sends its platform', async () => {
    const r = rig({ plan: 'pro' });
    await show(r.ui);
    await userEvent.press(await screen.findByText('Manage payment and plan'));
    await waitFor(() => {
      expect(r.opened).toEqual([PORTAL_URL]);
    });
    expect(r.labels).toEqual(['Manage payment and plan']);
    expect(r.state.posts.map((p) => p.url)).toEqual([expect.stringContaining('client=ios')]);
  });

  it('says so when the page could not be opened', async () => {
    const failed = rig({ launch: 'failed' });
    await show(failed.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    await userEvent.press(screen.getByText('Continue'));
    expect(await screen.findByText("Couldn't open the payment page.")).toBeTruthy();
  });

  it('polls the plan after a return and stops once it changes', async () => {
    const r = rig();
    await show(r.ui);
    await userEvent.press(await screen.findByText('Upgrade to Pro'));
    await userEvent.press(screen.getByText('Continue'));
    await waitFor(() => {
      expect(r.opened).toHaveLength(1);
    });
    jest.useFakeTimers();
    const before = r.state.gets;
    await foreground();
    // The payment lands between polls: the screen shows Pro with no restart, and polling stops.
    r.state.plan = 'pro';
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2000);
    });
    expect(await screen.findByText('Pro')).toBeTruthy();
    const after = r.state.gets;
    expect(after).toBeGreaterThan(before);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(130_000);
    });
    expect(r.state.gets).toBe(after);
  });
});
