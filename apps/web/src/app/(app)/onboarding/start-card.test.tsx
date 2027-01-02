/** The start card and the first jobs (T-853 D3), rendered on the server with the API faked. */
import { renderToReadableStream } from 'react-dom/server';
import type { OnboardingView } from '@autopilot/contracts';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';

const T = '0190f000-0000-7000-8000-000000000002';
let hits: unknown[] = [];
let feed: unknown = { ok: true, value: { items: [] } };
vi.mock('../../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../../lib/support-api.js', () => ({ call: () => Promise.resolve({ ok: true }) }));
vi.mock('../../../lib/profiles-api.js', () => ({
  searchTitles: () => Promise.resolve({ ok: true, value: { hits, attributions: [] } }),
}));
vi.mock('@autopilot/app-client/jobs', () => ({
  loadProfiles: () =>
    Promise.resolve({ ok: true, value: [{ id: T, isDefault: true, archivedAt: null }] }),
  loadFeed: () => Promise.resolve(feed),
}));
vi.mock('./actions.js', () => ({ saveStartAction: () => Promise.resolve() }));
vi.mock('../jobs/card.js', () => ({
  Facts: ({ job }: { job: { title: string } }) => <h3>{job.title}</h3>,
}));
const { FirstJobs, StartCard } = await import('./start-card.js');

const html = async (node: ReactNode) => {
  const stream = await renderToReadableStream(node);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll('<!-- -->', '');
};
const view = (ran: boolean): OnboardingView => ({
  steps: [{ id: 'first_results', label: 'x', skippable: false, status: ran ? 'done' : 'upcoming' }],
  currentStep: null,
  complete: false,
});

describe('start card (T-853 D3)', () => {
  it('asks only for the place when the titles are saved', async () => {
    const page = await html(<StartCard q={{}} titlesOpen={false} placeOpen />);
    expect(page).toContain('City or state');
    expect(page).not.toContain('type="search"');
  });

  it('shows the search, and the titles found with the place fields', async () => {
    expect(await html(<StartCard q={{ start: 'no_title' }} titlesOpen placeOpen />)).toContain(
      'Choose at least one title',
    );
    hits = [{ id: T, title: 'Support engineer', familyName: 'Support' }];
    const page = await html(<StartCard q={{ tq: 'support' }} titlesOpen placeOpen />);
    expect(page).toContain('Support engineer');
    expect(page).toContain('In the office');
    hits = [];
    expect(await html(<StartCard q={{ tq: 'zzz' }} titlesOpen placeOpen />)).toContain(
      'No titles matched',
    );
  });

  it('shows the best ten jobs, or says it is still looking', async () => {
    expect(await html(await FirstJobs({ view: view(false) }))).toContain('Finding jobs');
    const items = Array.from({ length: 12 }, (_, n) => ({
      matchId: String(n),
      title: `Job ${String(n)}`,
      fit: n,
    }));
    feed = { ok: true, value: { items } };
    const page = await html(await FirstJobs({ view: view(true) }));
    expect(page).toContain('The 10 that fit best of 12 so far.');
    expect(page.indexOf('Job 11')).toBeLessThan(page.indexOf('Job 10'));
    feed = { ok: false, reason: 'unavailable' };
    expect(await html(await FirstJobs({ view: view(true) }))).toContain('could not load your jobs');
  });
});
