/**
 * T-956 D1 (W2's condition on #899): the review page says why the application is with the person
 * and was not sent for them, in plain words, and shows no such section when nothing was stored.
 */
import { PLACEMENT_REASONS_HEADING } from '@autopilot/app-client/review';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ reasons: [] as string[] }));

vi.mock('../../../lib/session.js', () => ({
  getSession: () => Promise.resolve({ aiAllowed: true }),
}));
vi.mock('../../../review/source.js', async () => {
  const { createFixtureReviewSource } = await import('../../../review/fixture.js');
  const source = createFixtureReviewSource();
  return {
    ReviewUnavailableError: class ReviewUnavailableError extends Error {},
    getReviewSource: () => ({
      ...source,
      load: async (id: string) => {
        const data = await source.load(id);
        return data === null ? null : { ...data, placementReasons: state.reasons };
      },
    }),
  };
});

const { default: ReviewPage } = await import('./[applicationId]/page.js');
const { FIXTURE_APPLICATION_ID } = await import('../../../review/fixture.js');

const html = async () =>
  renderToStaticMarkup(
    await ReviewPage({ params: Promise.resolve({ applicationId: FIXTURE_APPLICATION_ID }) }),
  );

describe('the review page says why the application is with the person (T-956)', () => {
  it('shows one sentence a stored reason and never the code', async () => {
    state.reasons = ['terms_bar_automation', 'not_in_approval'];
    const page = await html();
    expect(page).toContain(PLACEMENT_REASONS_HEADING);
    expect(page).toContain('terms do not allow automated applications.');
    expect(page).toContain('This is outside what you approved for automatic sending.');
    expect(page).not.toContain('terms_bar_automation');
  });

  it('shows no such section when nothing was stored', async () => {
    state.reasons = [];
    expect(await html()).not.toContain(PLACEMENT_REASONS_HEADING);
  });
});
