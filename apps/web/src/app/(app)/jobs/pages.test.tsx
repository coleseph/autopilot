/**
 * T-852: the jobs page over a stubbed API: the card's facts and actions, the saved and skipped
 * lists, the filters' empty state, and what each form action tells the person.
 */
import type { QueueItem, ShelfItem } from '@autopilot/contracts';
import type { ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  loadProfiles: vi.fn(),
  loadFeed: vi.fn(),
  loadShelf: vi.fn(),
  acceptMatch: vi.fn(),
  skipMatch: vi.fn(),
  reportJob: vi.fn(),
  saveMatch: vi.fn(),
  unskipMatch: vi.fn(),
  loadSponsorship: vi.fn(),
  reportSponsorship: vi.fn(),
}));
vi.mock('../../../lib/jobs-api.js', () => api);
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../lib/session.js', () => ({ requireSession: () => Promise.resolve() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const { default: JobsPage } = await import('./page.js');
const actions = await import('./actions.js');

const PROFILE = { id: '00000000-0000-4000-8000-000000000001', name: 'Main', isDefault: true };
const ID = '00000000-0000-4000-8000-000000000002';

const shelfItem = (over: Partial<ShelfItem> = {}): ShelfItem => ({
  matchId: ID,
  jobId: ID,
  title: 'Data Engineer',
  company: 'Acme',
  location: 'Austin, TX',
  workStyle: 'hybrid',
  pay: { min: 100_000, max: 120_000, currency: 'USD', period: 'year' },
  workType: null,
  url: 'https://jobs.example.test/1',
  reason: 'Skills: strong.',
  gap: 'Pay: below target.',
  savedAt: null,
  companyConfirmed: true,
  fit: 81,
  ageDays: 2,
  skippedAt: null,
  ...over,
});

const queueItem = (over: Partial<QueueItem> = {}): QueueItem =>
  ({
    ...shelfItem(),
    fit: 81,
    strength: { score: 70, parts: [] },
    lane: 'one_tap',
    laneReasons: [],
    knockouts: [{ kind: 'clearance', detail: null }],
    ghostScore: 0.9,
    ghostReasons: [],
    formState: 'ready',
    ...over,
  }) as QueueItem;

const html = async (node: ReactNode): Promise<string> => {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return await new Response(stream).text();
};
const page = async (query: Record<string, string> = {}): Promise<string> =>
  await html(await JobsPage({ searchParams: Promise.resolve(query) }));
const feed = (items: QueueItem[]) =>
  api.loadFeed.mockResolvedValue({
    ok: true,
    value: { items, remaining: { day: 3, week: 9 } },
  });

beforeEach(() => {
  api.loadProfiles.mockResolvedValue({ ok: true, value: [{ ...PROFILE, archivedAt: null }] });
  feed([queueItem({ workType: 'full_time' })]);
  api.loadSponsorship.mockResolvedValue({ ok: true, value: { signal: null } });
});

describe('T-852 AC 1 the jobs page', () => {
  it('shows the facts, the reason, the gap, the posting link and every action', async () => {
    const out = await page();
    for (const text of [
      'Data Engineer at Acme',
      'Austin, TX',
      'Biggest gap',
      'See the original posting',
      'Add to my applications',
      'Save for later',
      'Report this posting',
      'This posting says:',
      'Lowest yearly pay',
      'Work type',
    ])
      expect(out).toContain(text);
  });

  it('T-821 AC 4: says the form is still being read and does not offer adding the job yet', async () => {
    feed([queueItem({ formState: 'reading' })]);
    const reading = await page();
    expect(reading).toContain('We are still reading this job’s application form.');
    expect(reading).not.toContain('Add to my applications');
    // Saving and skipping still work while the form is read.
    expect(reading).toContain('Save for later');

    feed([queueItem({ formState: 'gone' })]);
    const gone = await page();
    expect(gone).toContain('This job may have closed.');
    expect(gone).not.toContain('Add to my applications');

    // No stored form: the person applies on the employer's page, so adding is offered.
    feed([queueItem({ formState: 'on_page' })]);
    expect(await page()).toContain('Add to my applications');
  });

  it('T-894 AC 3: a card on a page nobody confirmed says so, and others do not', async () => {
    feed([queueItem({ companyConfirmed: false })]);
    expect(await page()).toContain('We have not confirmed that it belongs to Acme.');
    feed([queueItem()]);
    expect(await page()).not.toContain('We have not confirmed that it belongs');
  });

  it('pages a long list and offers to loosen filters that hide everything', async () => {
    const many = Array.from({ length: 25 }, (_, i) =>
      queueItem({ matchId: `${ID.slice(0, -2)}${String(i + 10)}`, savedAt: ID }),
    );
    feed(many);
    expect(await page()).toContain('Page 1 of 2');
    expect(await page({ page: '2' })).toContain('Remove from saved');
    const none = await page({ pay: '200000' });
    expect(none).toContain('No jobs pass these filters');
    expect(none).toContain('Clear the filters');
    feed([]);
    expect(await page()).toContain('New matches show up here');
  });

  it('says why when profiles, the feed or a list cannot load', async () => {
    api.loadFeed.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page()).toContain('Could not load your jobs');
    api.loadShelf.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page({ view: 'saved' })).toContain('Could not load your jobs');
    api.loadProfiles.mockResolvedValue({ ok: true, value: [] });
    expect(await page()).toContain('Make a profile to see jobs');
    api.loadProfiles.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page()).toContain('Could not load your profiles');
  });
});

describe('T-855 AC 1 and 2 the sponsorship history on a card', () => {
  const signal = {
    employerId: 'acme|TX',
    employerName: 'Acme Inc.',
    years: [
      {
        year: 2024,
        certified: 5,
        kinds: [{ label: 'Computer and math', count: 5 }],
        fileName: 'LCA_FY2024.xlsx',
        fileUrl: 'https://www.dol.gov/agencies/eta/foreign-labor/performance',
      },
    ],
  };

  it('shows the year, the count, the kinds, the source link and a way to report a wrong match', async () => {
    api.loadSponsorship.mockResolvedValue({ ok: true, value: { signal } });
    const out = await page();
    for (const text of [
      '2024: 5 certified filings (Computer and math 5)',
      'not what it will do for you',
      'https://www.dol.gov/agencies/eta/foreign-labor/performance',
      'Not the same company?',
    ])
      expect(out).toContain(text);
    expect(api.loadSponsorship).toHaveBeenCalledWith({}, 'Acme');
  });

  it('shows nothing when there is no sure match or the lookup fails', async () => {
    expect(await page()).not.toContain('sponsorship filings');
    api.loadSponsorship.mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect(await page()).not.toContain('Not the same company?');
  });

  it('reports a wrong match through the action', async () => {
    api.reportSponsorship.mockResolvedValue({ ok: true, value: { hidden: true } });
    const form = new FormData();
    form.set('company', 'Acme');
    form.set('employerId', 'acme|TX');
    expect((await actions.reportSponsorshipAction({ ok: true, message: '' }, form)).ok).toBe(true);
    expect(api.reportSponsorship).toHaveBeenCalledWith({}, 'Acme', 'acme|TX');
    expect(
      (await actions.reportSponsorshipAction({ ok: true, message: '' }, new FormData())).ok,
    ).toBe(false);
  });
});

describe('T-852 AC 2 the saved and skipped lists', () => {
  it('offers removing a saved job and applying only while it still matches', async () => {
    api.loadShelf.mockResolvedValue({ ok: true, value: [shelfItem({ savedAt: ID })] });
    const saved = await page({ view: 'saved' });
    expect(saved).toContain('Remove from saved');
    expect(saved).toContain('Add to my applications');
    api.loadShelf.mockResolvedValue({ ok: true, value: [shelfItem({ fit: null, url: null })] });
    const stale = await page({ view: 'saved' });
    expect(stale).toContain('no longer matches');
    expect(stale).not.toContain('Add to my applications');
  });

  it('offers bringing back a skipped job and says when a list is empty', async () => {
    api.loadShelf.mockResolvedValue({ ok: true, value: [shelfItem()] });
    expect(await page({ view: 'skipped' })).toContain('Bring back');
    api.loadShelf.mockResolvedValue({ ok: true, value: [] });
    expect(await page({ view: 'skipped' })).toContain('Nothing skipped lately');
    expect(await page({ view: 'saved' })).toContain('Nothing saved yet');
  });
});

describe('T-852 AC 2 the card’s actions', () => {
  const form = (fields: Record<string, string>): FormData => {
    const f = new FormData();
    for (const [k, v] of Object.entries(fields)) f.set(k, v);
    return f;
  };
  const prev = { ok: true, message: '' };
  const cases = [
    ['acceptAction', 'acceptMatch', { matchId: ID }, 'Added to your applications.'],
    ['skipAction', 'skipMatch', { matchId: ID, reason: 'not_interested' }, 'Skipped.'],
    ['reportAction', 'reportJob', { jobId: ID, reason: 'scam', note: 'x' }, 'Reported.'],
    ['saveAction', 'saveMatch', { matchId: ID, saved: 'true' }, 'Saved for later.'],
    ['saveAction', 'saveMatch', { matchId: ID, saved: 'false' }, 'Removed from saved.'],
    ['unskipAction', 'unskipMatch', { matchId: ID }, 'Back in your matches.'],
  ] as const;

  it.each(cases)('%s reports the outcome', async (action, call, fields, message) => {
    api[call].mockResolvedValue({ ok: true });
    const done = await actions[action](prev, form(fields));
    expect(done.ok).toBe(true);
    expect(done.message).toContain(message);
    api[call].mockResolvedValue({ ok: false, reason: 'unavailable' });
    expect((await actions[action](prev, form(fields))).ok).toBe(false);
    api[call].mockClear();
    expect((await actions[action](prev, form({}))).ok).toBe(false);
    expect(api[call]).not.toHaveBeenCalled();
  });
});
