import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { address: {} as unknown, setup: {} as unknown };
vi.mock('../../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../../lib/job-mail-api.js', () => ({
  loadReplyAddress: () => Promise.resolve(loads.address),
  loadMailSetup: () => Promise.resolve(loads.setup),
}));
vi.mock('./actions.js', () => ({
  startAction: () => undefined,
  showCodeAction: () => undefined,
  testAction: () => undefined,
}));
vi.mock('../../../../../components/show-code-form.js', () => ({
  ShowCodeForm: () => 'SHOW-CODE-BUTTON',
}));
const { default: Page } = await import('./page.js');
const address = (over: Record<string, unknown> = {}) => ({
  ok: true,
  value: {
    available: true,
    choice: 'forwarding',
    forwardingAddress: 'f-abc@in.mail.example',
    jobsAddress: 'jane+jobs@example.com',
    ...over,
  },
});
const setup = (over: Record<string, unknown> = {}) => ({
  ok: true,
  value: {
    open: true,
    expiresAt: '2027-01-01T12:30:00.000Z',
    codeReady: false,
    shown: false,
    ...over,
  },
});

describe('Gmail set-up page (T-1017)', () => {
  beforeEach(() => {
    loads.address = address();
    loads.setup = setup();
  });

  it('asks for the choice first when there is no forwarding address', async () => {
    loads.address = address({ forwardingAddress: null });
    expect(renderToStaticMarkup(await Page())).toContain('Choose');
  });

  it('offers to start, and shows no code button, when no set-up is open', async () => {
    loads.setup = setup({ open: false });
    const out = renderToStaticMarkup(await Page());
    expect(out).toContain('Start set-up');
    expect(out).not.toContain('SHOW-CODE-BUTTON');
  });

  it('names the address, waits for the code, and shows the button only when it has come', async () => {
    let out = renderToStaticMarkup(await Page());
    expect(out).toContain('f-abc@in.mail.example');
    expect(out).toContain('Wait for the code');
    expect(out).not.toContain('SHOW-CODE-BUTTON');
    loads.setup = setup({ codeReady: true });
    out = renderToStaticMarkup(await Page());
    expect(out).toContain('SHOW-CODE-BUTTON');
    expect(out).toContain('type it into Gmail yourself');
  });

  it('says a shown code cannot be shown again', async () => {
    loads.setup = setup({ shown: true });
    const out = renderToStaticMarkup(await Page());
    expect(out).toContain('was shown');
    expect(out).not.toContain('SHOW-CODE-BUTTON');
  });

  it.each([
    ['sent', 'on its way'],
    ['works', 'Works'],
    ['missing', 'did not come back in 10 minutes'],
  ])('tells the state of the test: %s', async (test, words) => {
    loads.setup = setup({ test });
    const out = renderToStaticMarkup(await Page());
    expect(out).toContain(words);
    expect(out).toContain('Send a test');
  });
});
