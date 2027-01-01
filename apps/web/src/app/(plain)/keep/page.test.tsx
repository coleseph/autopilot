/** What the keep page shows for each state of the offer, and the line that leads to it (T-869 D2). */
import type { GuestOffer } from '@autopilot/contracts';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ID = '0190f000-0000-7000-8000-0000000000a1';
const OFFER: GuestOffer = {
  seen: 's1',
  account: 'nurse@example.test',
  hasProfile: false,
  atProfileLimit: false,
  titles: [{ id: ID, name: 'Registered Nurse' }],
  level: null,
  where: null,
  lowestPay: null,
  workType: null,
  needsSponsorship: { value: false, saved: false },
  usPerson: { value: true, saved: true },
  clearance: { value: 'held', saved: false },
};
const state = { offer: undefined as unknown, titles: undefined as unknown, start: true };
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../lib/guest-offer-api.js', () => ({
  hasStart: () => state.start,
  loadOffer: () => Promise.resolve(state.offer),
}));
vi.mock('../../../lib/profiles-api.js', () => ({
  searchTitles: () => Promise.resolve(state.titles),
}));
vi.mock('./actions.js', () => ({
  keepAction: () => Promise.resolve(),
  discardAction: () => Promise.resolve(),
  pickTitleAction: () => Promise.resolve(),
}));

const { default: KeepPage } = await import('./page.js');
const { KeepLine } = await import('../../../components/keep-line.js');

/** Server components inside the page are async, so the page is streamed to its end. */
const render = async (node: React.ReactNode): Promise<string> => {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return new Response(stream).text();
};
const page = async (q: Record<string, string> = {}) =>
  render(await KeepPage({ searchParams: Promise.resolve(q) }));
const offer = (over: Partial<GuestOffer> = {}) => ({ ok: true, value: { ...OFFER, ...over } });

describe('the keep page (T-869)', () => {
  beforeEach(() => {
    state.offer = offer();
    state.titles = undefined;
    state.start = true;
  });

  it('T-869 AC 5: names the account, shows the facts, and chooses no employer answer', async () => {
    const out = await page();
    expect(out).toContain('nurse@example.test');
    expect(out).toContain('Registered Nurse');
    expect(out).toContain('name="needsSponsorship" value="no"');
    expect(out).not.toContain('name="usPerson"');
    expect(out).toContain('You have an answer to this in your account already.');
    expect(out).toContain('<option value="" selected="">Do not save</option>');
    expect(out).not.toContain('checked');
    expect(out).toContain('Save these');
    expect(out).toContain('Discard');
  });

  it('makes a new profile for somebody who has one', async () => {
    state.offer = offer({ hasProfile: true });
    const out = await page();
    expect(out).toContain('Make a new profile');
    expect(out).toContain('The profiles you have stay as they are.');
  });

  it('at the profile limit it can only be discarded', async () => {
    state.offer = offer({ atProfileLimit: true });
    const out = await page();
    expect(out).toContain('as many profiles as an account can hold');
    expect(out).not.toContain('Save these');
    expect(out).toContain('Discard');
  });

  it('T-869 AC 3: without a title it asks for one before anything can be saved', async () => {
    state.offer = offer({ titles: [] });
    const asked = await page();
    expect(asked).toContain('Which job are you looking for?');
    expect(asked).not.toContain('Save these');

    state.titles = {
      ok: true,
      value: {
        hits: [{ id: ID, title: 'Nurse Manager' }],
        attributions: [{ tag: 'onet', text: 'O*NET', url: 'https://x.test', licence: 'CC BY' }],
      },
    };
    const found = await page({ title: 'nurse' });
    expect(found).toContain('Nurse Manager');
    expect(found).toContain(`name="titleId" value="${ID}"`);
    expect(found).toContain('CC BY');

    state.titles = { ok: true, value: { hits: [], attributions: [] } };
    expect(await page({ title: 'zzz' })).toContain('No job title matches that.');
    state.titles = { ok: false, reason: 'unavailable' };
    expect(await page({ title: 'nurse' })).toContain('role="alert"');
  });
});

describe('the keep page when something went wrong (T-869)', () => {
  beforeEach(() => {
    state.offer = offer();
  });

  it('says why it came back, only from the closed list', async () => {
    expect(await page({ error: 'busy' })).toContain('open in two places at once');
    expect(await page({ error: 'toString' })).not.toContain('role="alert"');
  });

  it('says when there is nothing, and when it could not load', async () => {
    state.offer = { ok: true, value: null };
    expect(await page()).toContain('There is nothing here to save');
    state.offer = { ok: false, reason: 'unavailable' };
    expect(await page()).toContain('Could not load what you told us');
  });
});

describe('the line back to the keep page (T-869)', () => {
  const line = (q: Record<string, string> = {}) =>
    render(<KeepLine searchParams={Promise.resolve(q)} />);
  beforeEach(() => {
    state.offer = offer();
    state.start = true;
  });

  it('shows while something waits, and nothing otherwise', async () => {
    expect(await line()).toContain('href="/keep"');
    state.offer = { ok: true, value: null };
    expect(await line()).not.toContain('/keep');
    state.offer = offer();
    state.start = false;
    expect(await line()).not.toContain('/keep');
  });

  it('says what came of it, only from the closed list', async () => {
    expect(await line({ kept: 'discarded' })).toContain('Nothing you said before signing in was');
    expect(await line({ kept: 'constructor' })).not.toContain('role="status"');
  });
});
