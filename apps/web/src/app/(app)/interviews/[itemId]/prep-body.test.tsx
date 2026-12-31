/** T-847 part 4: the prep pack part of the interview page, every tab and every state. */
import type { PrepPack } from '@autopilot/contracts';
import { prerender } from 'react-dom/static';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FIXTURE_PREP_PACK } from '../../../../interviews/fixture.js';
import {
  InterviewsUnavailableError,
  registerInterviewSource,
} from '../../../../interviews/source.js';
import { PREP_TABS, type PrepTab } from '../../../../lib/prep-view.js';
import { PrepBody } from './prep-body.js';

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NOT_FOUND');
  },
}));
vi.mock('./prep/actions.js', () => ({
  editStoryAction: vi.fn(),
  hideStoryAction: vi.fn(),
  regenerateAction: vi.fn(),
}));
vi.mock('@autopilot/ui', async (orig) => {
  const real = await orig<Record<string, unknown>>();
  return {
    ...real,
    ActionForm: (p: { children: unknown; submitLabel: string }) => (
      <form>
        {p.children as never}
        <button>{p.submitLabel}</button>
      </form>
    ),
  };
});

const pack = (over: Partial<PrepPack>): PrepPack => ({ ...FIXTURE_PREP_PACK, ...over });

function use(p: PrepPack | null | Error): void {
  registerInterviewSource({
    list: () => Promise.resolve([]),
    prepPack: () => (p instanceof Error ? Promise.reject(p) : Promise.resolve(p)),
  });
}

async function html(tab: PrepTab, itemId = FIXTURE_PREP_PACK.itemId): Promise<string> {
  const { prelude } = await prerender(<PrepBody itemId={itemId} tab={tab} />);
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
}

afterEach(() => {
  use(FIXTURE_PREP_PACK);
});

describe('prep body tabs (T-847 AC 4)', () => {
  it('shows every tab of a built pack', async () => {
    use(FIXTURE_PREP_PACK);
    const questions = await html('questions');
    expect(questions).toContain('Tell me about a time you debugged');
    expect(questions).toContain('No story answers this yet.');
    expect(questions).toContain('Stories to use:');
    expect(questions).toContain(`/interviews/${FIXTURE_PREP_PACK.itemId}?tab=stories#story-`);
    const stories = await html('stories');
    expect(stories).toContain('Your words');
    expect(stories).toContain('Hide this story');
    expect(stories).toContain('Edit in your words');
    expect(await html('gaps')).toContain('<li>');
    expect(await html('ask')).toContain('How does the team handle on-call?');
    const company = await html('company');
    expect(company).toContain('Sources');
    expect(company).toContain('opens in a new tab');
    for (const t of PREP_TABS) expect(await html(t.id)).toContain(t.label);
  });

  it('says so when a tab has nothing in it', async () => {
    use(
      pack({
        questions: [],
        stories: [],
        gaps: [],
        asks: [],
        brief: { status: null, claims: [], sources: [] },
      }),
    );
    expect(await html('questions')).toContain('No questions yet.');
    expect(await html('stories')).toContain('No stories yet.');
    expect(await html('gaps')).toContain('No gaps found.');
    expect(await html('ask')).toContain('No questions yet.');
    expect(await html('company')).toContain('No company brief yet.');
  });

  it('names a single story in the singular, and a brief that is not ready', async () => {
    const one = FIXTURE_PREP_PACK.stories.slice(0, 1);
    use(pack({ stories: one }));
    expect(await html('stories')).toContain('1 story in this pack.');
    use(pack({ brief: { status: 'failed', claims: [], sources: [] } as never }));
    expect(await html('company')).not.toContain('Sources');
  });
});

describe('prep body states (T-847 AC 4)', () => {
  it('shows the rebuild form but no tabs while the pack waits for a link', async () => {
    use(pack({ status: 'needs_link' }));
    const out = await html('questions');
    expect(out).not.toContain('Rebuild for this stage');
    expect(out).not.toContain('Prep sections');
  });

  it('shows a rebuilding pack as rebuilding', async () => {
    use(pack({ status: 'building' }));
    expect(await html('questions')).toContain('Rebuilding…');
  });

  it('refuses a bad id and a missing pack, and shows an error state when the source is down', async () => {
    await expect(html('questions', 'nope')).rejects.toThrow('NOT_FOUND');
    use(null);
    await expect(html('questions')).rejects.toThrow('NOT_FOUND');
    use(new InterviewsUnavailableError());
    expect(await html('questions')).toContain('Interview prep is not available right now');
    use(new Error('boom'));
    await expect(html('questions')).rejects.toThrow('boom');
  });
});
