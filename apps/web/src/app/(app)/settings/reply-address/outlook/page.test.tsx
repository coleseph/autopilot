import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { res: {} as unknown };
vi.mock('../../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../../lib/job-mail-api.js', () => ({
  loadReplyAddress: () => Promise.resolve(loads.res),
}));
const { default: Page } = await import('./page.js');
const value = (over: Record<string, unknown> = {}) => ({
  ok: true,
  value: {
    available: true,
    choice: 'forwarding',
    applicationAddress: null,
    forwardingAddress: 'f-abc@in.mail.example',
    jobsAddress: 'jane+jobs@example.com',
    waitUntil: null,
    ...over,
  },
});

describe('Outlook.com set-up page (T-1017)', () => {
  beforeEach(() => {
    loads.res = value();
  });

  it('names both addresses, warns against forwarding all mail, and says work accounts often block it', async () => {
    const out = renderToStaticMarkup(await Page());
    expect(out).toContain('jane+jobs@example.com');
    expect(out).toContain('f-abc@in.mail.example');
    expect(out).toContain('Do not forward all your mail');
    expect(out).toContain('often block forwarding');
  });

  it('asks for the choice first when there is no forwarding address', async () => {
    loads.res = value({ forwardingAddress: null });
    expect(renderToStaticMarkup(await Page())).toContain('Choose');
  });
});
