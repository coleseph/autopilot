/** The address choice says what employers see and what we read, and shows only the person's own addresses (T-1017). */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { res: {} as unknown };
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/session.js', () => ({ requireSession: () => Promise.resolve() }));
vi.mock('../../../../lib/job-mail-api.js', () => ({
  loadReplyAddress: () => Promise.resolve(loads.res),
  chooseReplyAddress: () => Promise.resolve(loads.res),
}));

const { default: Page } = await import('./page.js');
const html = async (q: Record<string, string> = {}) =>
  renderToStaticMarkup(await Page({ searchParams: Promise.resolve(q) }));
const value = (over: Record<string, unknown> = {}) => ({
  ok: true,
  value: {
    available: true,
    choice: null,
    applicationAddress: null,
    forwardingAddress: null,
    jobsAddress: null,
    waitUntil: null,
    ...over,
  },
});

describe('address for employers (T-1017)', () => {
  beforeEach(() => {
    loads.res = value();
  });

  it('T-1017 AC 1: each choice says what employers see and what we read, and the page says forms with an account use the plain address', async () => {
    const out = await html();
    for (const w of ['Employers see', 'We read', 'We do not see', 'always use your plain address'])
      expect(out).toContain(w);
    expect(out.match(/type="radio"/g)).toHaveLength(3);
  });

  it('T-1017 AC 6: says that changing it changes new applications only', async () => {
    expect(await html()).toContain('new applications only');
  });

  it('marks the current choice and shows our address', async () => {
    loads.res = value({ choice: 'application', applicationAddress: 'jane-x1@mail.example' });
    const out = await html();
    expect(out).toMatch(/checked="" value="application"/);
    expect(out).toContain('jane-x1@mail.example');
  });

  it('says it is not open when there is no mail domain', async () => {
    loads.res = value({ available: false });
    expect(await html()).toContain('Not open yet');
  });
});
