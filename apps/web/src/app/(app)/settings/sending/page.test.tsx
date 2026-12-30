/** The Sending page shows the person's choice, a notice or error from the last action, or why it could not load. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = {
  view: { ok: true, value: { marker: 'view' } } as unknown,
  profiles: { ok: true, value: [] } as unknown,
};
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/send-approval-api.js', () => ({
  loadSendApproval: () => Promise.resolve(loads.view),
}));
vi.mock('../../../../lib/profiles-api.js', () => ({
  loadProfiles: () => Promise.resolve(loads.profiles),
}));
vi.mock('../../../../components/send-approval-panel.js', () => ({
  SendApprovalPanel: ({ back }: { back: string }) => <div data-panel={back} />,
}));

const { default: SendingPage } = await import('./page.js');
const html = async (q: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await SendingPage({ searchParams: Promise.resolve(q) }));

describe('Sending page (T-955)', () => {
  // A test that makes a load fail must not leave it failing for the next one, in any order.
  beforeEach(() => {
    loads.view = { ok: true, value: {} };
    loads.profiles = { ok: true, value: [] };
  });

  it('shows the panel, and a notice only for a known code', async () => {
    expect(await html({ sending: 'withdrawn' })).toContain('Automatic sending is off.');
    const plain = await html({ sending: 'nonsense' });
    expect(plain).toContain('data-panel="/settings/sending"');
    expect(plain).not.toContain('role="status"');
  });

  it('shows the error from the last action, and ignores an unknown one', async () => {
    expect(await html({ error: 'invalid' })).toContain('That did not look right.');
    expect(await html({ error: 'toString' })).not.toContain('role="alert"');
  });

  it('says why it could not load, from whichever call failed', async () => {
    loads.view = { ok: false, reason: 'signed_out' };
    expect(await html()).toContain('You have been signed out.');
    loads.view = { ok: true, value: {} };
    loads.profiles = { ok: false, reason: 'invalid' };
    expect(await html()).toContain('That did not look right.');
  });
});
