/** The replies page groups what came to the person's addresses and shows no text or link (T-1015). */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { res: { ok: true, value: [] } as unknown };
vi.mock('../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../lib/job-mail-api.js', () => ({
  loadJobMail: () => Promise.resolve(loads.res),
}));

const { default: Page } = await import('./page.js');
const html = async (q: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await Page({ searchParams: Promise.resolve(q) }));
const item = (over: Record<string, unknown> = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  group: 'needs_you',
  category: 'interview_scheduling',
  senderDomain: 'acme.com',
  receivedAt: '2027-01-04T10:00:00.000Z',
  state: 'waiting',
  heldReason: null,
  way: 'application',
  applicationId: null,
  toldAt: null,
  readable: false,
  ...over,
});

describe('replies page (T-1015)', () => {
  beforeEach(() => {
    loads.res = { ok: true, value: [] };
  });

  it('says there are none', async () => {
    expect(await html()).toContain('No replies yet');
  });

  it('lists rows in groups, as text without a link', async () => {
    loads.res = {
      ok: true,
      value: [
        item(),
        item({
          id: '22222222-2222-4222-8222-222222222222',
          group: 'rejections',
          category: 'rejection',
          senderDomain: 'b.com',
        }),
      ],
    };
    const out = await html();
    expect(out.indexOf('Needs you')).toBeLessThan(out.indexOf('Rejections'));
    expect(out).toContain('Interview request from acme[.]com');
    expect(out).not.toContain('<a ');
  });

  it('links only a message that can be read here', async () => {
    loads.res = { ok: true, value: [item({ readable: true })] };
    const out = await html();
    expect(out).toContain('href="/inbox/replies/11111111-1111-4111-8111-111111111111"');
  });

  it('says why it could not load', async () => {
    loads.res = { ok: false, reason: 'unavailable' };
    expect(await html()).toContain('We could not load your replies');
  });

  it('T-1015 AC 5: a sorted reply can be marked wrong; a waiting one and a sign-in code cannot', async () => {
    loads.res = {
      ok: true,
      value: [
        item({ id: '22222222-2222-4222-8222-222222222222', state: 'sorted' }),
        item({ id: '33333333-3333-4333-8333-333333333333', state: 'waiting' }),
        item({
          id: '44444444-4444-4444-8444-444444444444',
          state: 'sorted',
          category: 'verification_code',
        }),
      ],
    };
    const out = await html();
    expect(out).toContain('22222222-2222-4222-8222-222222222222');
    expect(out.match(/name="category"/g)).toHaveLength(1);
  });

  it('says what became of the application after a correction', async () => {
    expect(await html({ notice: 'kept' })).toContain('left it as it is');
    expect(await html({ notice: 'nonsense' })).not.toContain('role="status"');
  });
});
