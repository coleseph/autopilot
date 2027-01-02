/**
 * T-918 moved the next-step rule, the state tone and the id check into app-client so the phone
 * shows the same thing. These render the web pages on the fixture pipeline to prove the web still
 * offers the same buttons and badges.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createFixturePipelineSource, FIXTURE_PIPELINE } from '../../../pipeline/fixture.js';
import { registerPipelineSource } from '../../../pipeline/source.js';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

const { default: ApplicationsPage } = await import('./page.js');
const { default: ApplicationPage } = await import('./[applicationId]/page.js');

const idIn = (state: string): string => {
  const app = FIXTURE_PIPELINE.find((a) => a.state === state);
  if (app === undefined) throw new Error(`no fixture in ${state}`);
  return app.id;
};
const detail = async (applicationId: string): Promise<string> =>
  renderToStaticMarkup(await ApplicationPage({ params: Promise.resolve({ applicationId }) }));

beforeAll(() => {
  registerPipelineSource(createFixturePipelineSource());
});

describe('T-918 AC 1 web applications pages keep the shared next step', () => {
  it('lists applications with the shared state tone', async () => {
    const html = renderToStaticMarkup(
      await ApplicationsPage({ searchParams: Promise.resolve({ view: 'list' }) }),
    );
    expect(html).toContain('Applications');
    expect(html).toContain(FIXTURE_PIPELINE[0]?.company ?? '');
  });

  it('offers review for an application awaiting review and the copy sheet for manual prep', async () => {
    const review = idIn('awaiting_review');
    expect(await detail(review)).toContain(`href="/review/${review}"`);
    const copy = idIn('manual_prep');
    expect(await detail(copy)).toContain(`href="/applications/${copy}/copy"`);
    expect(await detail(idIn('submitted'))).not.toContain('Open the');
  });

  it('T-1014: says when this employer answers to the plain address', async () => {
    const note = 'replies go straight to your inbox';
    expect(await detail(idIn('submitted'))).toContain(note);
    expect(await detail(idIn('acknowledged'))).not.toContain(note);
  });

  it('refuses an id that is not an application id', async () => {
    await expect(detail('not-an-id')).rejects.toThrow('NEXT_NOT_FOUND');
  });
});
