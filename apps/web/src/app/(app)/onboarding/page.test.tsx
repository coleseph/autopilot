/** The onboarding page: the sending step offers two equal choices, and announces the last action's result. */
import { renderToReadableStream } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const data = {
  onboarding: { ok: true, value: {} } as unknown,
  sending: { ok: true, value: {} } as unknown,
  profiles: { ok: true, value: [] } as unknown,
};
const step = (id: string, status: string) => ({ id, label: id, skippable: false, status });
vi.mock('../../../lib/server-api.js', () => ({
  serverDeps: () => Promise.resolve({ cookieHeader: '' }),
}));
vi.mock('../../../lib/onboarding-api.js', () => ({
  loadOnboarding: () => Promise.resolve(data.onboarding),
}));
vi.mock('../../../lib/send-approval-api.js', () => ({
  loadSendApproval: () => Promise.resolve(data.sending),
}));
vi.mock('../../../lib/profiles-api.js', () => ({
  loadProfiles: () => Promise.resolve(data.profiles),
}));
vi.mock('../../../lib/ai-consent-api.js', () => ({
  loadAiConsent: () => Promise.resolve({ ok: false, reason: 'unavailable' }),
}));
vi.mock('../../../components/send-approval-panel.js', () => ({
  SendApprovalPanel: ({ back }: { back: string }) => <div data-panel={back} />,
}));
vi.mock('../settings/sending/actions.js', () => ({ reviewFirstAction: () => undefined }));
vi.mock('./actions.js', () => ({ recordStepAction: () => undefined }));

const { default: OnboardingPage } = await import('./page.js');
/** The sending step is an async server component, so render as a stream and wait for all of it. */
const html = async (q: Record<string, string> = {}): Promise<string> => {
  const stream = await renderToReadableStream(
    await OnboardingPage({ searchParams: Promise.resolve(q) }),
  );
  await stream.allReady;
  return new Response(stream).text();
};

const onSendingStep = () => {
  data.onboarding = {
    ok: true,
    value: {
      steps: [step('autonomy', 'done'), step('send_approval', 'current')],
      currentStep: 'send_approval',
      complete: false,
    },
  };
  data.sending = { ok: true, value: {} };
  data.profiles = { ok: true, value: [] };
};

describe('Onboarding sending step (T-955 D14)', () => {
  it('offers the panel and "Show me each one first" together', async () => {
    onSendingStep();
    const page = await html();
    expect(page).toContain('data-panel="/onboarding"');
    expect(page).toContain('Show me each one first');
  });

  it('hides "Show me each one first" while the step-up for a grant is in progress', async () => {
    onSendingStep();
    expect(await html({ stepup: 'grant' })).not.toContain('Show me each one first');
  });

  it('says why the step cannot load, from whichever call failed', async () => {
    onSendingStep();
    data.sending = { ok: false, reason: 'signed_out' };
    expect(await html()).toContain('You have been signed out.');
    onSendingStep();
    data.profiles = { ok: false, reason: 'invalid' };
    expect(await html()).toContain('That did not look right.');
  });

  it('announces the last action, and ignores an unknown code', async () => {
    onSendingStep();
    expect(await html({ sending: 'review_first', error: 'invalid' })).toContain(
      'You will see each application before it goes.',
    );
    expect(await html({ error: 'invalid' })).toContain('That did not look right.');
    expect(await html({ sending: 'x', error: 'toString' })).not.toContain('role="alert"');
  });
});
