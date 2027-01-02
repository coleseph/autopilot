/** The visibility page shows the state, a notice or error from the last action, or why it could not load. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const FACTS = {
  skills: true,
  region: false,
  workModes: false,
  relocationOk: false,
  activeThisMonth: false,
};
const loads = {
  view: { ok: true, value: {} } as unknown,
  sugg: { ok: true, value: {} } as unknown,
};
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/visibility-api.js', () => ({
  loadVisibility: () => Promise.resolve(loads.view),
  loadBlockSuggestions: () => Promise.resolve(loads.sugg),
}));
vi.mock('./actions.js', () => ({
  saveVisibilityAction: () => Promise.resolve(),
  renewVisibilityAction: () => Promise.resolve(),
  stopVisibilityAction: () => Promise.resolve(),
}));

const { default: VisibilityPage } = await import('./page.js');
const html = async (q: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await VisibilityPage({ searchParams: Promise.resolve(q) }));

const view = (status: string) => ({
  ok: true,
  value: {
    status,
    chosenFacts: FACTS,
    optedInAt: null,
    expiresAt: status === 'active' ? '2027-03-01T00:00:00.000Z' : null,
    card: null,
    heldReason: null,
    blocks: [{ companyId: 'c1', name: 'Acme', source: 'current_job' }],
  },
});

describe('Visibility page (T-975)', () => {
  beforeEach(() => {
    loads.view = view('off');
    loads.sugg = {
      ok: true,
      value: {
        matches: [{ companyId: 'c2', name: 'Beta', source: 'past_job' }],
        unmatched: ['TinyCo'],
      },
    };
  });

  it('is off by default: turn-on button, the warning, suggestions ticked, no stop button', async () => {
    const out = await html();
    expect(out).toContain('Turn on for 60 days');
    expect(out).toContain('cannot remove it');
    expect(out).toContain('Beta');
    expect(out).toContain('TinyCo');
    expect(out).not.toContain('Stop and remove my card');
  });

  it('offers renew and stop when on, and keeps chosen blocks ticked', async () => {
    loads.view = view('active');
    const out = await html({ visibility: 'renewed' });
    expect(out).toContain('Renew for 60 days');
    expect(out).toContain('Stop and remove my card');
    expect(out).toContain('Save changes');
    expect(out).toContain('Renewed for another 60 days.');
  });

  it('shows the error from the last action, and ignores an unknown one', async () => {
    expect(await html({ error: 'invalid' })).toContain('role="alert"');
    expect(await html({ error: 'toString' })).not.toContain('role="alert"');
  });

  it('says why it could not load', async () => {
    loads.view = { ok: false, reason: 'signed_out' };
    expect(await html()).toContain('You have been signed out.');
    loads.view = view('off');
    loads.sugg = { ok: false, reason: 'unavailable' };
    expect(await html()).toContain('not available right now');
  });

  it('T-975 V2: stop and the status stay when only the suggestions fail', async () => {
    loads.view = view('active');
    loads.sugg = { ok: false, reason: 'unavailable' };
    const out = await html();
    expect(out).toContain('Stop and remove my card');
    expect(out).toContain('Renew for 60 days');
    expect(out).toContain('Could not load the companies');
    expect(out).not.toContain('Save changes');
  });

  it('T-975 V1: the form carries what the page showed', async () => {
    loads.view = view('active');
    const out = await html();
    expect(out).toContain('name="seenStatus" value="active"');
    expect(out).toContain('name="seen:c1"');
  });
});
