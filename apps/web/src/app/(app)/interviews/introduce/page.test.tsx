/** T-846: the introduce page in each state a person can meet it in. */
import { prerender } from 'react-dom/static';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createFixtureIntroduceSource } from '../../../../introduce/fixture.js';
import { registerIntroduceSource } from '../../../../introduce/source.js';
import IntroducePage from './page.js';

vi.mock('./actions.js', () => ({
  requestIntro: vi.fn(),
  editIntro: vi.fn(),
  deleteIntro: vi.fn(),
  dismissIntro: vi.fn(),
}));
vi.mock('../practice/actions.js', () => ({ startPractice: vi.fn() }));
vi.mock('./intro-timer.js', () => ({ IntroTimer: () => <i>timer</i> }));
const session = vi.hoisted(() => ({ aiAllowed: true }));
vi.mock('../../../../lib/session.js', () => ({
  getSession: () => Promise.resolve({ userId: 'u', aiAllowed: session.aiAllowed }),
}));
vi.mock('../../../../components/turn-on-ai.js', () => ({
  TurnOnAi: (p: { what: string }) => <p>{`turn-on-ai: ${p.what}`}</p>,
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

const html = async (): Promise<string> => {
  const { prelude } = await prerender(await IntroducePage());
  return (await new Response(prelude).text()).replaceAll('<!-- -->', '');
};

afterEach(() => {
  session.aiAllowed = true;
  registerIntroduceSource(createFixtureIntroduceSource());
});

describe('introduce page', () => {
  it('starts empty, with the new-answer form', async () => {
    registerIntroduceSource(createFixtureIntroduceSource());
    const out = await html();
    expect(out).toContain('Write a new one');
    expect(out).toContain('Nothing yet');
  });

  it('shows a version with its seconds, edit, delete and practise, and a refusal as one fixed sentence', async () => {
    const s = createFixtureIntroduceSource();
    await s.request({ kind: 'intro_30', profileKey: 'default', ownWords: ['I like building.'] });
    await s.request({ kind: 'gap', profileKey: 'default', ownWords: [] });
    registerIntroduceSource(s);
    const out = await html();
    expect(out).toContain('I like building.');
    expect(out).toContain('seconds spoken');
    expect(out).toContain('Practise with feedback');
    expect(out).toContain('Save my edit');
    expect(out).toContain('Delete this version');
    expect(out).toContain('we need your own words');
    expect(out).toContain('Dismiss</button>');
  });

  it('offers no practise button for a kind with no question, and asks to turn AI on when it is off', async () => {
    const s = createFixtureIntroduceSource();
    await s.request({ kind: 'gap', profileKey: 'default', ownWords: ['I travelled.'] });
    registerIntroduceSource(s);
    expect(await html()).not.toContain('Practise with feedback');
    session.aiAllowed = false;
    const off = await html();
    expect(off).toContain('turn-on-ai');
    expect(off).not.toContain('Write a new one');
  });

  it('is a calm error when the list cannot be loaded', async () => {
    registerIntroduceSource({
      ...createFixtureIntroduceSource(),
      list: () => Promise.resolve({ ok: false, reason: 'unavailable' }),
    });
    expect(await html()).toContain('not available right now');
  });
});

describe('introduce page requests (T-846)', () => {
  it('shows a request that failed, with a way to dismiss it, and none for one still being written', async () => {
    const s = createFixtureIntroduceSource();
    const failed = {
      id: '018f0000-0000-7000-8000-00000000f001',
      kind: 'intro_30' as const,
      profileKey: 'default',
      refusal: null,
      versionId: null,
      createdAt: '2027-01-01T00:00:00.000Z',
    };
    registerIntroduceSource({
      ...s,
      list: () =>
        Promise.resolve({
          ok: true,
          value: {
            versions: [],
            requests: [
              { ...failed, status: 'failed' },
              { ...failed, id: '018f0000-0000-7000-8000-00000000f002', status: 'queued' },
            ],
          },
        }),
    });
    const out = await html();
    expect(out).toContain('We could not write this one');
    expect(out).toContain('Writing your answer');
    expect(out.match(/Dismiss<\/button>/gu)).toHaveLength(1);
  });
});
