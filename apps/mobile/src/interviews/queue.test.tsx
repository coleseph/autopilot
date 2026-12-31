/** The interview queue (T-927 part 1) through the data layer, with a fake `fetch` as the API. */
import { Linking } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { Transport } from '@autopilot/app-client';
import type { InterviewItem } from '@autopilot/contracts';
import { DataProvider, QueryClient, keyOf } from '../data';
import { show as showUi } from '../ui/test-support';
import { InterviewsScreen } from './queue-screen';

const TRACE = 'abcdef0123456789abcdef0123456789';
const id = (n: number) => `60000000-0000-4000-8000-00000000000${String(n)}`;
const HOUR = 3_600_000;
const iso = (ms: number) => new Date(Date.now() + ms).toISOString();

const item = (n: number, over: Partial<InterviewItem> = {}): InterviewItem => ({
  id: id(n),
  applicationId: id(n + 5),
  schedulingUrl: null,
  provider: null,
  senderVerified: true,
  replyBy: null,
  scheduledAt: null,
  thankYouSentAt: null,
  status: 'to_schedule',
  createdAt: '2026-12-20T09:00:00.000Z',
  timeZone: null,
  ...over,
});
const toSchedule = item(1, { schedulingUrl: 'https://calendly.com/x/y', provider: 'calendly' });
const upcoming = item(2, { status: 'scheduled', scheduledAt: iso(48 * HOUR) });
const followUp = item(3, { status: 'scheduled', scheduledAt: iso(-48 * HOUR) });

type Answer = { status: number; body: unknown };
const failure = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: 'm', traceId: TRACE } },
});
const list = (...items: InterviewItem[]): Answer => ({
  status: 200,
  body: { items, nextCursor: null },
});

function rig(answers: Record<string, Answer | (() => Answer)>) {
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
          const hit = answers[key];
          const answer = typeof hit === 'function' ? hit() : hit;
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
  return { seen, client, transport, posts: () => seen.filter((s) => s.key.startsWith('POST')) };
}

const show = (r: ReturnType<typeof rig>) =>
  showUi(
    <DataProvider client={r.client} transport={r.transport}>
      <InterviewsScreen />
    </DataProvider>,
  );

const LIST = 'GET /v1/interviews';
const done = (status: string, n: number): Answer => ({
  status: 200,
  body: { itemId: id(n), status },
});

describe('InterviewsScreen (T-927 part 1)', () => {
  it('groups the queue into the three buckets, with counts', async () => {
    await show(rig({ [LIST]: list(toSchedule, upcoming, followUp) }));
    expect(await screen.findByText('Ready to schedule (1)')).toBeTruthy();
    expect(screen.getByText('Upcoming (1)')).toBeTruthy();
    expect(screen.getByText('Follow-ups (1)')).toBeTruthy();
  });

  it('T-927 AC 2: shows the interview time in the phone time zone, with the zone named', async () => {
    await show(rig({ [LIST]: list(upcoming) }));
    const text = await screen.findByText(/^Scheduled for /u);
    expect(text).toHaveTextContent(/\d{1,2}:\d{2}\s?(AM|PM) (UTC|GMT|[A-Z]{3,4}|GMT[+-]\d+)$/u);
  });

  it('opens the scheduling link in the system browser', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    await show(rig({ [LIST]: list(toSchedule) }));
    await fireEvent.press(await screen.findByTestId(`interview-link-${id(1)}`));
    expect(open).toHaveBeenCalledWith('https://calendly.com/x/y');
    open.mockRestore();
  });

  it('says why there is no link, in web words', async () => {
    await show(rig({ [LIST]: list(item(1, { senderVerified: false })) }));
    expect(await screen.findByText(/could not verify the sender/u)).toBeTruthy();
  });

  it('shows the empty state', async () => {
    await show(rig({ [LIST]: list() }));
    expect(await screen.findByText('No interviews yet')).toBeTruthy();
  });

  it('shows a failure as the shell state with a reference', async () => {
    await show(rig({ [LIST]: failure(503, 'unavailable') }));
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/Reference: [0-9a-f]{8}/u)).toBeTruthy();
  });
});

describe('InterviewsScreen actions (T-927 part 1)', () => {
  it('saves a time typed in the phone zone with one call, in UTC', async () => {
    const offset = jest.spyOn(Date.prototype, 'getTimezoneOffset').mockReturnValue(300); // New York, winter
    const r = rig({
      [LIST]: list(toSchedule),
      [`POST /v1/interviews/${id(1)}/schedule`]: done('scheduled', 1),
    });
    await show(r);
    await fireEvent.changeText(await screen.findByTestId(`interview-date-${id(1)}`), '2026-12-30');
    await fireEvent.changeText(screen.getByTestId(`interview-time-${id(1)}`), '15:00');
    await fireEvent.press(screen.getByTestId(`interview-save-${id(1)}`));
    expect(await screen.findByTestId('interviews-notice')).toHaveTextContent(/Saved/u);
    expect(r.posts()).toEqual([
      {
        key: `POST /v1/interviews/${id(1)}/schedule`,
        body: { scheduledAt: '2026-12-30T20:00:00.000Z' },
      },
    ]);
    offset.mockRestore();
  });

  it('sends nothing for a time that is not a real date', async () => {
    const r = rig({ [LIST]: list(toSchedule) });
    await show(r);
    await fireEvent.changeText(await screen.findByTestId(`interview-date-${id(1)}`), '2026-02-30');
    await fireEvent.changeText(screen.getByTestId(`interview-time-${id(1)}`), '15:00');
    await fireEvent.press(screen.getByTestId(`interview-save-${id(1)}`));
    expect(await screen.findByTestId(`interview-invalid-${id(1)}`)).toBeTruthy();
    expect(r.posts()).toEqual([]);
  });

  it('marks a thank-you note sent with one call', async () => {
    const r = rig({
      [LIST]: list(followUp),
      [`POST /v1/interviews/${id(3)}/thank-you`]: done('done', 3),
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId(`interview-thanks-${id(3)}`));
    expect(await screen.findByTestId('interviews-notice')).toHaveTextContent(/Marked as done/u);
    expect(r.posts().map((p) => p.key)).toEqual([`POST /v1/interviews/${id(3)}/thank-you`]);
  });

  it('removes an item with one call and reloads the queue', async () => {
    let gone = false;
    const r = rig({
      [LIST]: () => list(...(gone ? [] : [upcoming])),
      [`POST /v1/interviews/${id(2)}/dismiss`]: () => {
        gone = true;
        return done('dismissed', 2);
      },
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId(`interview-dismiss-${id(2)}`));
    expect(await screen.findByText('No interviews yet')).toBeTruthy();
    expect(r.posts().map((p) => p.key)).toEqual([`POST /v1/interviews/${id(2)}/dismiss`]);
  });
});

describe('InterviewsScreen failures and offline (T-927 part 1)', () => {
  it('keeps the item and says why when an action fails', async () => {
    const r = rig({
      [LIST]: list(upcoming),
      [`POST /v1/interviews/${id(2)}/dismiss`]: failure(404, 'not_found'),
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId(`interview-dismiss-${id(2)}`));
    expect(await screen.findByTestId('interviews-write-error')).toHaveTextContent(
      /could not be found/u,
    );
    expect(screen.getByTestId(`interview-${id(2)}`)).toBeTruthy();
  });

  it('offline: shows the saved queue as old and turns every action off', async () => {
    const r = rig({});
    r.client.set(keyOf('interviews.list'), [followUp]);
    r.client.markNoResponse();
    await show(r);
    await waitFor(() => {
      expect(screen.getByText(/Old data, updated/u)).toBeTruthy();
    });
    expect(screen.getByText('You are offline. Reconnect to save changes.')).toBeTruthy();
    expect(screen.getByTestId(`interview-thanks-${id(3)}`)).toBeDisabled();
    expect(screen.getByTestId(`interview-dismiss-${id(3)}`)).toBeDisabled();
  });
});

describe('InterviewsScreen T-847 part 4', () => {
  const unlinked = item(4, { applicationId: null });
  const apps: Answer = {
    status: 200,
    body: {
      items: [
        {
          id: id(9),
          title: 'Platform Engineer',
          company: 'Acme',
          profile: 'Main',
          state: 'applied',
          lane: null,
          updatedAt: '2026-12-20T09:00:00.000Z',
          strength: null,
          ready: false,
        },
      ],
      nextCursor: null,
      total: 1,
    },
  };

  it('T-847 AC 1: an unlinked interview asks which application it is, and one tap links it', async () => {
    const r = rig({
      [LIST]: list(unlinked),
      'GET /v1/applications': apps,
      [`POST /v1/interviews/${id(4)}/link`]: done('to_schedule', 4),
    });
    await show(r);
    expect(await screen.findByText('Which application is this?')).toBeTruthy();
    expect(screen.getByText('Interview request: Say which application this is')).toBeTruthy();
    await fireEvent.press(await screen.findByTestId(`interview-link-app-${id(4)}-${id(9)}`));
    expect(await screen.findByTestId('interviews-notice')).toHaveTextContent(/Linked/u);
    expect(r.posts()).toEqual([
      { key: `POST /v1/interviews/${id(4)}/link`, body: { applicationId: id(9) } },
    ]);
  });
});

describe('InterviewsScreen T-847 part 4, invitation details', () => {
  it('T-847 AC 3, AC 4: a cancelled interview says so, names one next step and offers no join button', async () => {
    const cancelled = item(5, {
      status: 'scheduled',
      scheduledAt: iso(48 * HOUR),
      cancelledAt: iso(-HOUR),
      invitation: {
        endsAt: null,
        timeZone: null,
        location: 'https://meet.google.com/abc-defg-hij',
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        format: 'video',
        interviewers: ['Dana Recruiter'],
      },
    });
    await show(rig({ [LIST]: list(cancelled) }));
    expect(await screen.findByText('Cancelled by the employer')).toBeTruthy();
    expect(screen.getByText('Interview: Check your email for a new time')).toBeTruthy();
    expect(screen.getByText('Video call')).toBeTruthy();
    expect(screen.getByText('Interviewers: Dana Recruiter')).toBeTruthy();
    expect(screen.queryByTestId(`interview-join-${id(5)}`)).toBeNull();
  });

  it('T-847 AC 4: a live invitation shows its kind and a join button', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue();
    const live = item(6, {
      status: 'scheduled',
      scheduledAt: iso(48 * HOUR),
      invitation: {
        endsAt: null,
        timeZone: null,
        location: null,
        meetingUrl: 'https://meet.google.com/abc-defg-hij',
        format: 'video',
        interviewers: [],
      },
    });
    await show(rig({ [LIST]: list(live) }));
    await fireEvent.press(await screen.findByTestId(`interview-join-${id(6)}`));
    expect(open).toHaveBeenCalledWith('https://meet.google.com/abc-defg-hij');
    expect(screen.getByText('Interview: Prepare for the interview')).toBeTruthy();
    open.mockRestore();
  });
});

describe('InterviewsScreen T-845, the kind of interview', () => {
  const guessed = item(7, {
    status: 'scheduled',
    scheduledAt: iso(10 * 24 * HOUR),
    kind: 'one_way_video',
    kindSource: 'suggested',
  });

  it('T-845 AC 1: shows what to expect, a plan for the days left and the rights for a recorded step', async () => {
    await show(rig({ [LIST]: list(guessed) }));
    expect(await screen.findByText('Recorded one-way video')).toBeTruthy();
    expect(screen.getByText(/We guessed this kind from the invitation/u)).toBeTruthy();
    expect(screen.getByText('Your 7-day plan')).toBeTruthy();
    expect(
      screen.getByText(/Is there another way to take this step if I need one\?/u),
    ).toBeTruthy();
    expect(screen.getByText(/never answers an assessment or an interview for you/u)).toBeTruthy();
  });

  it('T-845 AC 2: the person changes the kind with one call', async () => {
    const r = rig({
      [LIST]: list(guessed),
      [`POST /v1/interviews/${id(7)}/kind`]: done('scheduled', 7),
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId(`interview-kind-toggle-${id(7)}`));
    await fireEvent.press(await screen.findByTestId(`interview-kind-${id(7)}-panel`));
    expect(await screen.findByTestId('interviews-notice')).toHaveTextContent(/plan now fits/u);
    expect(r.posts()).toEqual([
      { key: `POST /v1/interviews/${id(7)}/kind`, body: { kind: 'panel' } },
    ]);
  });

  it('asks for the kind when none was found', async () => {
    await show(rig({ [LIST]: list(item(8)) }));
    expect(await screen.findByText('What kind of interview is it?')).toBeTruthy();
    expect(screen.getByText('Choose the kind')).toBeTruthy();
  });
});
