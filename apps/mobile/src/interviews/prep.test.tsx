/** The prep pack (T-927 part 2) through the data layer, with a fake `fetch` as the API. */
import { Linking } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { Transport } from '@autopilot/app-client';
import type { PrepPack, PrepStory } from '@autopilot/contracts';
import { DataProvider, QueryClient } from '../data';
import { show as showUi } from '../ui/test-support';
import { PrepScreen } from './prep-screen';

const TRACE = 'abcdef0123456789abcdef0123456789';
const id = (n: number) => `61000000-0000-4000-8000-00000000000${String(n)}`;
const ITEM = id(1);
const STORY = id(2);

const story: PrepStory = {
  id: STORY,
  title: 'Cut the build time',
  competencies: ['ownership'],
  situation: 'Builds took forty minutes.',
  task: null,
  action: 'I split the pipeline.',
  result: 'Builds took ten minutes.',
  factIds: [id(3)],
  facts: [{ id: id(3), text: 'Reduced CI time from 40 to 10 minutes' }],
  edited: false,
};
const pack = (over: Partial<PrepPack> = {}): PrepPack => ({
  itemId: ITEM,
  applicationId: id(4),
  status: 'ready',
  stage: 'unknown',
  questions: [
    {
      id: id(5),
      text: 'Tell me about a time you owned a project.',
      kind: 'behavioral',
      competencies: ['ownership'],
      storyIds: [STORY],
    },
  ],
  asks: [{ key: 'team', text: 'How is the team organized?' }],
  gaps: [{ kind: 'no_result', storyId: STORY }],
  stories: [story],
  storiesOutcome: 'ok',
  brief: {
    status: 'ready',
    claims: [{ text: 'They sell payroll software.', sourceIds: ['s1'], topic: 'product' }],
    sources: [{ id: 's1', kind: 'company', title: 'About us', url: 'https://example.com/about' }],
  },
  updatedAt: '2026-12-24T10:00:00.000Z',
  ...over,
});

type Answer = { status: number; body: unknown };
const failure = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: 'm', traceId: TRACE } },
});

function rig(answers: Record<string, Answer>) {
  const seen: { key: string; body: unknown }[] = [];
  const client = new QueryClient();
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init: RequestInit) => {
          const key = `${init.method ?? 'GET'} ${new URL(url).pathname}`;
          seen.push({ key, body: typeof init.body === 'string' ? JSON.parse(init.body) : null });
          const answer = answers[key];
          if (answer === undefined) return Promise.reject(new TypeError('Network request failed'));
          return Promise.resolve(
            new Response(JSON.stringify(answer.body), {
              status: answer.status,
              headers: { 'content-type': 'application/json' },
            }),
          );
        }) as unknown as typeof fetch,
      }),
  };
  return { seen, client, transport, posts: () => seen.filter((s) => !s.key.startsWith('GET')) };
}

const show = (r: ReturnType<typeof rig>, onBack: () => void = () => undefined) =>
  showUi(
    <DataProvider client={r.client} transport={r.transport}>
      <PrepScreen itemId={ITEM} onBack={onBack} />
    </DataProvider>,
  );

const PACK = `GET /v1/interviews/${ITEM}/prep-pack`;
const REBUILD = `POST /v1/interviews/${ITEM}/prep-pack`;
const EDIT = `PATCH /v1/stories/${STORY}`;
const HIDE = `POST /v1/stories/${STORY}/hide`;
const ok = (body: unknown): Answer => ({ status: 200, body });
const openTab = async (name: string) => {
  await fireEvent.press(await screen.findByRole('tab', { name }));
};

describe('PrepScreen: reading the pack (T-927 part 2)', () => {
  it('opens on the questions tab and names the stories that answer each', async () => {
    await show(rig({ [PACK]: ok(pack()) }));
    expect(await screen.findByText(/Tell me about a time you owned a project/u)).toBeTruthy();
    expect(screen.getByText(/Stories to use: Cut the build time/u)).toBeTruthy();
  });

  it('shows gaps, questions to ask and a needs-link pack in their own words', async () => {
    await show(rig({ [PACK]: ok(pack()) }));
    await openTab('Gaps');
    expect(await screen.findByText(/has no outcome/u)).toBeTruthy();
    await openTab('Ask them');
    expect(screen.getByText('How is the team organized?')).toBeTruthy();
  });

  it('says to link an application when the interview has none', async () => {
    await show(rig({ [PACK]: ok(pack({ status: 'needs_link', applicationId: null })) }));
    expect(await screen.findByText('No prep pack yet')).toBeTruthy();
    expect(screen.queryByTestId('prep-rebuild')).toBeNull();
  });

  it('shows the failure state, not a blank page, when the pack cannot load', async () => {
    await show(rig({ [PACK]: failure(500, 'internal') }));
    expect(await screen.findByTestId('prep-failed')).toBeTruthy();
  });

  it('goes back through the route', async () => {
    const back = jest.fn();
    await show(rig({ [PACK]: ok(pack()) }), back);
    await fireEvent.press(await screen.findByTestId('prep-back'));
    expect(back).toHaveBeenCalledTimes(1);
  });
});

describe('PrepScreen: the company brief', () => {
  it('T-927 AC 3: opens a source link in the system browser', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    await show(rig({ [PACK]: ok(pack()) }));
    await openTab('Company');
    await fireEvent.press(await screen.findByText('[1] About us'));
    expect(open).toHaveBeenCalledWith('https://example.com/about');
    open.mockRestore();
  });

  it('shows a source with no link as plain text, and a thin brief in words', async () => {
    const r = rig({
      [PACK]: ok(
        pack({
          brief: {
            status: 'ready',
            claims: [{ text: 'Hiring in sales.', sourceIds: ['p'], topic: 'hiring' }],
            sources: [{ id: 'p', kind: 'posting', title: null, url: null }],
          },
        }),
      ),
    });
    await show(r);
    await openTab('Company');
    expect(await screen.findByText('[1] Job posting')).toBeTruthy();
  });
});

describe('PrepScreen: actions', () => {
  it('T-927 AC 1: rebuilds for a stage and says your edited stories are kept', async () => {
    const r = rig({ [PACK]: ok(pack()), [REBUILD]: ok({ itemId: ITEM, status: 'building' }) });
    await show(r);
    await fireEvent.press(await screen.findByTestId('prep-rebuild'));
    expect(await screen.findByTestId('prep-notice')).toHaveTextContent(
      /Rebuilding your prep pack/u,
    );
    expect(r.posts()).toEqual([{ key: REBUILD, body: { stage: 'unknown' } }]);
  });

  it('tells the daily limit in web’s words when a rebuild is refused', async () => {
    await show(rig({ [PACK]: ok(pack()), [REBUILD]: failure(429, 'rate_limited') }));
    await fireEvent.press(await screen.findByTestId('prep-rebuild'));
    expect(await screen.findByTestId('prep-write-error')).toHaveTextContent(/3 times a day/u);
  });
});

describe('PrepScreen: story edits', () => {
  it('T-927 AC 1: edits a story in your words and sends only what changed shape', async () => {
    const r = rig({ [PACK]: ok(pack()), [EDIT]: ok({ ...story, edited: true }) });
    await show(r);
    await openTab('Stories');
    await fireEvent.press(await screen.findByTestId(`story-edit-${STORY}`));
    await fireEvent.changeText(await screen.findByTestId('story-title'), 'Faster builds');
    await fireEvent.changeText(screen.getByTestId('story-task'), '');
    await fireEvent.press(screen.getByTestId('story-save'));
    await waitFor(() => {
      expect(r.posts()).toHaveLength(1);
    });
    expect(r.posts()[0]).toEqual({
      key: EDIT,
      body: {
        title: 'Faster builds',
        action: 'I split the pipeline.',
        situation: 'Builds took forty minutes.',
        result: 'Builds took ten minutes.',
      },
    });
    expect(await screen.findByTestId('prep-notice')).toHaveTextContent('Saved in your words.');
  });

  it('refuses a short title or an empty action before anything is sent', async () => {
    const r = rig({ [PACK]: ok(pack()) });
    await show(r);
    await openTab('Stories');
    await fireEvent.press(await screen.findByTestId(`story-edit-${STORY}`));
    await fireEvent.changeText(await screen.findByTestId('story-title'), 'ab');
    await fireEvent.press(screen.getByTestId('story-save'));
    expect(await screen.findByTestId('story-invalid')).toBeTruthy();
    expect(r.posts()).toHaveLength(0);
  });

  it('T-927 AC 1: hides a story and reads the pack again', async () => {
    const r = rig({ [PACK]: ok(pack()), [HIDE]: ok({ hidden: true }) });
    await show(r);
    await openTab('Stories');
    await fireEvent.press(await screen.findByTestId(`story-hide-${STORY}`));
    expect(await screen.findByTestId('prep-notice')).toHaveTextContent(
      'Story hidden from your bank.',
    );
    await waitFor(() => {
      expect(r.seen.filter((s) => s.key === PACK).length).toBeGreaterThan(1);
    });
  });

  it('does not log story text', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) =>
      jest.spyOn(console, m).mockImplementation(() => undefined),
    );
    await show(rig({ [PACK]: ok(pack()), [HIDE]: failure(500, 'internal') }));
    await openTab('Stories');
    await fireEvent.press(await screen.findByTestId(`story-hide-${STORY}`));
    await screen.findByTestId('prep-write-error');
    for (const s of spies) {
      expect(JSON.stringify(s.mock.calls)).not.toContain('I split the pipeline');
      s.mockRestore();
    }
  });
});
