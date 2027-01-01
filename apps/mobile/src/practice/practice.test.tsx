/** T-928 part 3: the phone practice screens through the data layer, with a fake `fetch` as the API. */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { Transport } from '@autopilot/app-client';
import { DataProvider, QueryClient } from '../data';
import { show as showUi } from '../ui/test-support';
import { PracticeScreen } from './practice-screen';
import { PracticeSessionScreen } from './session-screen';

const SESSION = '62000000-0000-4000-8000-000000000001';
const QUESTION = 'Tell me about a time you led a project under pressure.';
const ANSWER =
  'I led the migration of our orders database to PostgreSQL. The team had six weeks. I split the work into three tracks, ran weekly cutover rehearsals, and we finished with no downtime and queries twice as fast.';

type Answer = { status: number; body: unknown };
const ok = (body: unknown): Answer => ({ status: 200, body });
const view = (over: Record<string, unknown> = {}) => ({
  id: SESSION,
  mode: 'text',
  status: 'awaiting_answer',
  failure: null,
  questionKey: 'common:lead',
  questionText: QUESTION,
  transcript: null,
  score: null,
  createdAt: '2026-12-31T10:00:00.000Z',
  ...over,
});
const SCORED = view({
  status: 'done',
  transcript: ANSWER,
  score: {
    overall: 78,
    dimensions: {
      star: 80,
      specificity: 70,
      result: 90,
      relevance: 75,
      length: 80,
      pace: null,
      fillers: null,
    },
    modelScored: false,
    tips: [{ dimension: 'specificity', text: 'Name the tools you used.' }],
    worked: [{ part: 'result', quote: 'we finished with no downtime' }],
    metrics: null,
  },
});

function rig(answers: Record<string, Answer | Answer[]>) {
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
          const found = answers[key];
          const answer = Array.isArray(found)
            ? found.length > 1
              ? found.shift()
              : found[0]
            : found;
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
  return { seen, client, transport };
}
const wrap = (r: ReturnType<typeof rig>, ui: React.ReactElement) =>
  showUi(
    <DataProvider client={r.client} transport={r.transport}>
      {ui}
    </DataProvider>,
  );

const QUEUE = 'GET /v1/practice/queue';
const VOICE = 'GET /v1/practice/voice';
const CONSENT = 'PUT /v1/practice/voice/consent';
const queue = ok({
  items: [{ questionKey: 'common:lead', questionText: QUESTION, reason: 'common', box: null }],
});
const voice = (over: Record<string, unknown> = {}) =>
  ok({ available: true, consented: false, secondsLeft: 600, maxAnswerSeconds: 180, ...over });

describe('practice list (T-928 part 3)', () => {
  it('lists the questions and starts a typed session on the one chosen', async () => {
    const r = rig({
      [QUEUE]: queue,
      [VOICE]: voice(),
      'POST /v1/practice/sessions': ok(view()),
    });
    const open = jest.fn();
    await wrap(r, <PracticeScreen onBack={() => undefined} onOpenSession={open} />);
    expect(await screen.findByText(QUESTION)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Practice this question' }));
    await waitFor(() => {
      expect(open).toHaveBeenCalledWith(SESSION);
    });
    expect(r.seen.find((s) => s.key === 'POST /v1/practice/sessions')?.body).toEqual({
      questionKey: 'common:lead',
      mode: 'text',
    });
  });

  it('says voice is not on when the server does not offer it, and typing still starts', async () => {
    const r = rig({ [QUEUE]: queue, [VOICE]: voice({ available: false }) });
    await wrap(r, <PracticeScreen onBack={() => undefined} onOpenSession={() => undefined} />);
    expect(await screen.findByTestId('voice-unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Practice this question' })).toBeTruthy();
  });

  it('switches voice practice on and off with the person’s consent', async () => {
    const r = rig({
      [QUEUE]: queue,
      [VOICE]: [voice(), voice({ consented: true })],
      [CONSENT]: ok({ available: true, consented: true, secondsLeft: 600, maxAnswerSeconds: 180 }),
    });
    await wrap(r, <PracticeScreen onBack={() => undefined} onOpenSession={() => undefined} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Allow voice practice' }));
    expect(await screen.findByText('Voice practice is on')).toBeTruthy();
    expect(screen.getByText(/Speaking your answer is not on the phone yet/u)).toBeTruthy();
    expect(screen.queryByText(/Voice practice is off/u)).toBeNull();
    expect(r.seen.find((s) => s.key === CONSENT)?.body).toEqual({ granted: true });
    expect(screen.getByRole('button', { name: 'Switch voice practice off' })).toBeTruthy();
  });
});

describe('practice session (T-928 part 3)', () => {
  const GET = `GET /v1/practice/sessions/${SESSION}`;
  const ANSWER_ROUTE = `POST /v1/practice/sessions/${SESSION}/answer`;

  it('T-928 AC 4: a typed answer is sent as text when voice is off, and the feedback shows', async () => {
    const r = rig({
      [GET]: [ok(view()), ok(SCORED)],
      [ANSWER_ROUTE]: ok(view({ status: 'scoring' })),
    });
    await wrap(r, <PracticeSessionScreen sessionId={SESSION} onBack={() => undefined} />);
    await fireEvent.changeText(await screen.findByTestId('practice-answer'), ANSWER);
    await fireEvent.press(await screen.findByRole('button', { name: 'Get feedback' }));
    expect(await screen.findByText('Score: 78 out of 100')).toBeTruthy();
    expect(r.seen.find((s) => s.key === ANSWER_ROUTE)?.body).toEqual({ text: ANSWER });
    expect(screen.getByText('“we finished with no downtime”')).toBeTruthy();
    expect(screen.getByText('Name the tools you used.')).toBeTruthy();
  });

  it('asks for more words before sending anything', async () => {
    const r = rig({ [GET]: ok(view()) });
    await wrap(r, <PracticeSessionScreen sessionId={SESSION} onBack={() => undefined} />);
    await fireEvent.changeText(await screen.findByTestId('practice-answer'), 'Too short.');
    await fireEvent.press(await screen.findByRole('button', { name: 'Get feedback' }));
    expect(await screen.findByText(/Write at least 15 words/u)).toBeTruthy();
    expect(r.seen.filter((s) => s.key === ANSWER_ROUTE)).toHaveLength(0);
  });

  it('says why a failed session failed, in the same words as the website', async () => {
    const r = rig({ [GET]: ok(view({ status: 'failed', failure: 'no_speech' })) });
    await wrap(r, <PracticeSessionScreen sessionId={SESSION} onBack={() => undefined} />);
    expect(await screen.findByText(/We did not hear any speech/u)).toBeTruthy();
  });

  it('deletes the session and goes back', async () => {
    const r = rig({
      [GET]: ok(SCORED),
      [`DELETE /v1/practice/sessions/${SESSION}`]: ok({ ok: true }),
    });
    const back = jest.fn();
    await wrap(r, <PracticeSessionScreen sessionId={SESSION} onBack={back} />);
    await fireEvent.press(await screen.findByRole('button', { name: 'Delete this session' }));
    await waitFor(() => {
      expect(back).toHaveBeenCalledTimes(1);
    });
  });
});
