import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const s: { session: unknown } = { session: null };
  return s;
});

vi.mock('../../lib/session.js', () => ({ getSession: () => Promise.resolve(state.session) }));
vi.mock('../../lib/server-api.js', () => ({ serverDeps: () => Promise.resolve({}) }));
vi.mock('../../lib/agents-api.js', () => ({
  loadAgentActions: () => Promise.resolve({ ok: false, reason: 'unavailable' }),
}));
vi.mock('../../lib/answers-api.js', () => ({
  loadVoice: () =>
    Promise.resolve({
      ok: true,
      value: { styleFeatures: null, userBannedPhrases: [], globalBannedPhrases: [] },
    }),
}));
vi.mock('../../review/source.js', async () => {
  const { createFixtureReviewSource } = await import('../../review/fixture.js');
  const source = createFixtureReviewSource();
  return {
    ReviewUnavailableError: class ReviewUnavailableError extends Error {},
    getReviewSource: () => source,
  };
});

const { default: AgentsPage } = await import('./agents/page.js');
const { default: VoicePage } = await import('./answers/voice/page.js');
const { default: ReviewPage } = await import('./review/[applicationId]/page.js');
const { FIXTURE_APPLICATION_ID } = await import('../../review/fixture.js');

const search = { searchParams: Promise.resolve({}) };
const html = async (el: Promise<React.ReactElement>) => renderToStaticMarkup(await el);

describe('the turn-on-AI prompt on feature pages (T-924)', () => {
  beforeEach(() => {
    state.session = { aiAllowed: false };
  });

  it.each([
    ['agents', () => AgentsPage(search)],
    ['voice', () => VoicePage(search)],
    [
      'review',
      () => ReviewPage({ params: Promise.resolve({ applicationId: FIXTURE_APPLICATION_ID }) }),
    ],
  ])('shows it on %s while AI is off, and not once it is on', async (_name, page) => {
    expect(await html(page())).toContain('Turn on AI');
    state.session = { aiAllowed: true };
    expect(await html(page())).not.toContain('Turn on AI');
  });
});
