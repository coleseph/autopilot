/** The current-employer page shows what is stored, the step-up prompt for a change, a notice or error, or why it could not load. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { view: { ok: true, value: {} } as unknown };
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/current-employer-api.js', () => ({
  loadCurrentEmployer: () => Promise.resolve(loads.view),
}));
vi.mock('./actions.js', () => ({
  saveEmployerAction: () => Promise.resolve(),
  requestEmployerCodeAction: () => Promise.resolve(),
}));

const { default: EmployerPage } = await import('./page.js');
const html = async (q: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await EmployerPage({ searchParams: Promise.resolve(q) }));
const view = (over: Record<string, unknown> = {}) => ({
  ok: true,
  value: { answered: true, none: false, employers: [], ...over },
});

describe('current employer page (T-998)', () => {
  beforeEach(() => {
    loads.view = view({ answered: false });
  });

  it('T-998: asks the question, and says sending stays off until it is answered', async () => {
    const out = await html();
    expect(out).toContain('Who do you work for now?');
    expect(out).toContain('Automatic sending stays off until you do.');
    expect(out).toContain('Add your employer');
    expect(out).toContain('I have no employer now');
  });

  it('shows each stored answer with change and remove, and the typed name as text', async () => {
    loads.view = view({
      employers: [
        { name: 'Acme <b>', answer: 'never', matchedCompany: 'Acme Corp' },
        { name: 'Globex', answer: 'left' },
      ],
    });
    const out = await html({ returnTo: '/onboarding' });
    expect(out).toContain('Acme &lt;b&gt;');
    expect(out).toContain('Never apply there');
    expect(out).toContain('We will hold jobs at Acme Corp too.');
    expect(out).toContain('I have left');
    expect(out).toContain('Add another employer');
    expect(out.match(/value="remove"/g)).toHaveLength(2);
    expect(out).toContain('value="/onboarding"');
  });

  it('with one stored employer there is no remove, and with none it says so', async () => {
    loads.view = view({ employers: [{ name: 'Acme', answer: 'never' }] });
    expect(await html()).not.toContain('value="remove"');
    loads.view = view({ none: true });
    const out = await html();
    expect(out).toContain('You told us you have no employer now.');
    expect(out).not.toContain('I have no employer now</button>');
  });

  it('shows the step-up prompt for a change, carrying a position and never a name', async () => {
    loads.view = view({ employers: [{ name: 'Acme', answer: 'never' }] });
    const out = await html({ stepup: 'answer', index: '0', answer: 'usual', challenge: 'c1' });
    expect(out).toContain('Confirm it is you');
    expect(out).toContain('name="challenge"');
    expect(out).toContain('name="index" value="0"');
    const asked = await html({ stepup: 'none' });
    expect(asked).toContain('Send me a code');
  });

  it('shows a notice and an error only for known codes, and why it could not load', async () => {
    expect(await html({ saved: '1' })).toContain('Saved.');
    expect(await html({ error: 'invalid' })).toContain('Name each employer once');
    expect(await html({ error: 'toString' })).not.toContain('role="alert"');
    loads.view = { ok: false, reason: 'signed_out' };
    expect(await html()).toContain('Your session has ended.');
  });
});
