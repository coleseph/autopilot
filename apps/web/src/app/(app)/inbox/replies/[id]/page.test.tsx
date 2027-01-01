/** One reply as plain text (T-1015): nothing loads from outside, and the text is never markup. */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const loads = { res: { ok: true, value: {} } as unknown };
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('../../../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../../../lib/job-mail-api.js', () => ({
  openJobMail: () => Promise.resolve(loads.res),
}));

const { default: Page } = await import('./page.js');
const ID = '11111111-1111-4111-8111-111111111111';
const html = async (id = ID): Promise<string> =>
  renderToStaticMarkup(await Page({ params: Promise.resolve({ id }) }));
const hostile =
  '<img src="https://evil.example/p.gif"><script>alert(1)</script> <a href="https://evil.example">x</a> https://evil.example/reset?token=1';
const value = (over: Record<string, unknown> = {}) => ({
  id: ID,
  fromName: '<b>Acme</b>',
  fromAddress: 'jobs@acme.example',
  subject: 'Hello',
  text: hostile,
  receivedAt: '2027-01-04T10:00:00.000Z',
  readableUntil: '2027-01-11T10:00:00.000Z',
  ...over,
});

describe('a reply opened as text (T-1015 AC 2)', () => {
  beforeEach(() => {
    loads.res = { ok: true, value: value() };
  });

  it('T-1015 AC 2: a hostile message shows as text, with no image, script or link from it', async () => {
    const out = await html();
    expect(out).not.toMatch(/<img|<script|<iframe|<b>Acme/u);
    expect(out).toContain('&lt;img src=');
    expect(out).toContain('&lt;script&gt;');
    // The only link on the page is ours, back to the list.
    expect([...out.matchAll(/<a [^>]*href="([^"]*)"/gu)].map((m) => m[1])).toEqual([
      '/inbox/replies',
    ]);
  });

  it('says the sender domain in xn-- form, and until when it can be read', async () => {
    const out = await html();
    expect(out).toContain('acme[.]example');
    expect(out).toContain('until');
  });

  it('a message that is gone, and an id that is not one, are not found', async () => {
    loads.res = { ok: false, reason: 'not_found' };
    await expect(html()).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(html('nope')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('a failure to load says so and shows no text', async () => {
    loads.res = { ok: false, reason: 'unavailable' };
    const out = await html();
    expect(out).toContain('could not open');
    expect(out).not.toContain('evil');
  });
});
