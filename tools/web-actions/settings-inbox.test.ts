import {
  billingCheckout,
  billingPortal,
  gmailConnectStart,
  gmailDisconnect,
  gmailModePut,
  gmailUndo,
  insightsAccept,
  insightsDismiss,
} from '@autopilot/contracts';
import { describe, expect, it, vi } from 'vitest';
import { API_FAILURES, form, R1, redirectOf, useWebHarness } from './harness.js';

// The Next modules resolve from apps/web, so the mocks name them by that path.
const next = await vi.hoisted(async () => {
  const { createRequire } = await import('node:module');
  const req = createRequire(new URL('../../apps/web/package.json', import.meta.url));
  return {
    headers: req.resolve('next/headers'),
    navigation: req.resolve('next/navigation'),
    cache: req.resolve('next/cache'),
  };
});
vi.mock(next.headers, async () => (await import('./next-mocks.js')).headersModule);
vi.mock(next.navigation, async () => (await import('./next-mocks.js')).navigationModule);
vi.mock(next.cache, async () => (await import('./next-mocks.js')).cacheModule);

const insights = await import('../../apps/web/src/app/(app)/insights/actions.js');
const billing = await import('../../apps/web/src/app/(app)/settings/billing/actions.js');
const inbox = await import('../../apps/web/src/app/(app)/inbox/actions.js');
const api = useWebHarness();

describe('insights actions (T-811)', () => {
  it('accepts and dismisses an insight', async () => {
    expect(await redirectOf(() => insights.acceptAction(form({ insightId: R1 })))).toBe(
      '/insights?notice=accepted',
    );
    expect(await redirectOf(() => insights.dismissAction(form({ insightId: R1 })))).toBe(
      '/insights?notice=dismissed',
    );
    expect(api.current().called(insightsAccept)).toBe(true);
    expect(api.current().called(insightsDismiss)).toBe(true);
  });

  it('refuses a malformed id without calling the API', async () => {
    expect(await redirectOf(() => insights.acceptAction(form({ insightId: 'x' })))).toBe(
      '/insights?error=invalid',
    );
    expect(api.current().calls).toEqual(['GET /v1/auth/me']);
  });

  it.each(API_FAILURES)('shows an API %s as %s, never its text', async (code, reason) => {
    api.current().failNext({ route: insightsAccept, code });
    expect(await redirectOf(() => insights.acceptAction(form({ insightId: R1 })))).toBe(
      `/insights?error=${reason}`,
    );
  });
});

describe('billing actions (T-811)', () => {
  it('sends the visitor to Stripe checkout, and only to a Stripe address', async () => {
    expect(await redirectOf(() => billing.checkoutAction())).toBe(
      'https://checkout.stripe.com/c/pay/cs_test_fixture',
    );
  });

  it.each(API_FAILURES)('checkout: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: billingCheckout, code });
    expect(await redirectOf(() => billing.checkoutAction())).toBe(
      `/settings/billing?error=${reason}`,
    );
  });

  it('asks for a step-up before the portal when no code came with the form', async () => {
    api.current().failNext({ route: billingPortal, code: 'step_up_required' });
    expect(await redirectOf(() => billing.portalAction(form({})))).toBe(
      '/settings/billing?stepup=portal',
    );
  });

  it.each(API_FAILURES)('portal: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: billingPortal, code });
    expect(await redirectOf(() => billing.portalAction(form({})))).toBe(
      `/settings/billing?error=${reason}`,
    );
  });

  it('opens the portal when the API allows it', async () => {
    expect(await redirectOf(() => billing.portalAction(form({})))).toBe(
      'https://billing.stripe.com/p/session/test_fixture',
    );
  });
});

describe('inbox actions (T-811)', () => {
  it('Gmail is not configured in the test API, so connect shows the closed reason', async () => {
    expect(await redirectOf(() => inbox.connectAction())).toBe('/inbox?error=not_found');
    expect(api.current().called(gmailConnectStart)).toBe(true);
  });

  it('refuses a mode it does not know and a malformed undo id before the API', async () => {
    expect(await redirectOf(() => inbox.modeAction(form({ mode: 'everything' })))).toBe(
      '/inbox?error=invalid',
    );
    expect(await redirectOf(() => inbox.undoAction(form({ eventId: 'nope' })))).toBe(
      '/inbox?error=invalid',
    );
    expect(api.current().called(gmailModePut)).toBe(false);
    expect(api.current().called(gmailUndo)).toBe(false);
  });

  it('disconnects', async () => {
    expect(await redirectOf(() => inbox.disconnectAction())).toBe('/inbox?notice=disconnecting');
    expect(api.current().called(gmailDisconnect)).toBe(true);
  });

  it.each(API_FAILURES)('disconnect: an API %s shows %s', async (code, reason) => {
    api.current().failNext({ route: gmailDisconnect, code });
    expect(await redirectOf(() => inbox.disconnectAction())).toBe(`/inbox?error=${reason}`);
  });
});
