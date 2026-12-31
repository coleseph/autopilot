/**
 * T-918: the Applications board, list and detail on the phone, over the shared app-client rules.
 * TODO(T-918): screenshots at 390 wide (light, dark, 200% text) and the Maestro flow come once
 * #647's T-908 harness is on main.
 */
import { act, screen, userEvent, waitFor } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import type { Transport } from '@autopilot/app-client';
import {
  PIPELINE_COLUMNS,
  RECEIPT_UNAVAILABLE,
  STATE_LABEL,
  WITHDRAW_NOTE,
  WITHDRAW_TEXT,
  applyFilter,
  buildTable,
  fromListItem,
  nextStepOf,
  type SortKey,
} from '@autopilot/app-client/applications';
import { APPLICATION_STATES, MOBILE_SCREENS, type ApplicationState } from '@autopilot/contracts';
import { DataProvider, QueryClient } from '../data';
import { show } from '../ui/test-support';
import { ApplicationScreen, NEXT_STEP_SCREEN, detailKey, shownNextStep } from './ApplicationScreen';
import { ApplicationsScreen, LIST_KEY } from './ApplicationsScreen';

const id = (n: number) => `01a2aca6-545a-74db-862b-${n.toString(16).padStart(12, '0')}`;

const item = (n: number, over: Record<string, unknown> = {}) => ({
  id: id(n),
  title: `Role ${String(n)}`,
  company: `Company ${String.fromCharCode(90 - n)}`,
  profile: n % 2 === 0 ? 'Backend' : 'Data',
  state: 'submitted',
  lane: 'one_tap',
  updatedAt: `2026-12-${String(10 + n).padStart(2, '0')}T10:00:00.000Z`,
  strength: (n * 37) % 100,
  ready: false,
  ...over,
});

const ITEMS = [
  item(1, { state: 'awaiting_review' }),
  item(2, { state: 'needs_you', strength: null }),
  item(3, { state: 'interviewing' }),
  item(4, { state: 'queued' }),
  item(5, { state: 'rejected' }),
];

type Answer = { status: number; body: unknown } | 'no_response';

const errorOf = (code: string) => ({
  error: { code, message: 'not shown', traceId: 'f'.repeat(32) },
});

function rig(routes: Record<string, Answer>) {
  const client = new QueryClient({ now: () => 0 });
  const calls: string[] = [];
  let counter = 0;
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => ((counter += 7) + i) % 251 || 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string) => {
          const path = new URL(url).pathname;
          calls.push(path);
          const a = routes[path];
          if (a === undefined || a === 'no_response')
            return Promise.reject(new TypeError('Network request failed'));
          return Promise.resolve({
            ok: a.status < 400,
            status: a.status,
            headers: new Headers({ 'content-type': 'application/json' }),
            json: () => Promise.resolve(a.body),
            text: () => Promise.resolve(JSON.stringify(a.body)),
          } as Response);
        }) as unknown as typeof fetch,
      }),
  };
  const mount = (ui: ReactElement) =>
    show(
      <DataProvider client={client} transport={transport}>
        {ui}
      </DataProvider>,
    );
  return { client, calls, mount };
}

const LIST = '/v1/applications';
const READY = '/v1/applications/ready';
const listOk = (items: unknown[] = ITEMS): Record<string, Answer> => ({
  [LIST]: { status: 200, body: { items, nextCursor: null } },
  [READY]: { status: 200, body: { items: [] } },
});

const noop = () => undefined;

async function openTable() {
  await userEvent.press(await screen.findByRole('tab', { name: /Table/u }));
}

/** The order of the role titles on screen, top to bottom. */
const shownTitles = () =>
  screen
    .getAllByRole('button')
    .map((b) => String(b.props.accessibilityLabel ?? ''))
    .map((l) => /Role (Role \d+)/u.exec(l)?.[1])
    .filter((t): t is string => t !== undefined);

describe('Applications list (T-918)', () => {
  it('shows the board: every column, in web order, with its count', async () => {
    const r = rig(listOk());
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    await screen.findByText('Board');
    const labels = screen
      .getAllByRole('tab')
      .map((t) => String(t.props.accessibilityLabel ?? ''))
      .filter((l) => !/^(Board|Table)/u.test(l));
    expect(labels).toHaveLength(PIPELINE_COLUMNS.length);
    PIPELINE_COLUMNS.forEach((c, i) => {
      expect(labels[i]).toContain(c.label);
    });
  });

  it.each<SortKey>(['updated', 'strength', 'company'])(
    'sorts the table by %s in the same order as web (T-918 AC 1)',
    async (sort) => {
      const r = rig(listOk());
      await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
      await openTable();
      if (sort !== 'updated') {
        await userEvent.press(screen.getByRole('button', { name: 'Filters' }));
        await userEvent.press(screen.getByRole('combobox', { name: /^Sort by, / }));
        await userEvent.press(
          screen.getByRole('radio', { name: sort === 'company' ? 'Company' : 'Strength' }),
        );
      }
      const web = buildTable(
        ITEMS.map((i) => fromListItem(i as never)),
        sort,
      ).map((a) => a.title);
      expect(shownTitles()).toEqual(web);
    },
  );

  it('filters by profile and by stage exactly as web does (T-918 AC 1)', async () => {
    const r = rig(listOk());
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    await openTable();
    await userEvent.press(screen.getByRole('button', { name: 'Filters' }));
    await userEvent.press(screen.getByRole('combobox', { name: /^Profile, / }));
    await userEvent.press(screen.getByRole('radio', { name: 'Backend' }));
    await userEvent.press(screen.getByRole('combobox', { name: /^Stage, / }));
    await userEvent.press(screen.getByRole('radio', { name: 'Preparing' }));
    const all = ITEMS.map((i) => fromListItem(i as never));
    const web = buildTable(
      applyFilter(all, { profile: 'Backend', column: 'preparing' }),
      'updated',
    );
    expect(shownTitles()).toEqual(web.map((a) => a.title));
    expect(screen.getByText('Profile Backend')).toBeTruthy();
    expect(screen.getByText('Stage Preparing')).toBeTruthy();
  });
});

describe('Applications list: filters and states (T-918)', () => {
  it('says nothing matches when the filters leave nothing', async () => {
    const r = rig(listOk([item(1, { profile: 'Data', state: 'queued' })]));
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    await userEvent.press(await screen.findByRole('button', { name: 'Filters' }));
    await userEvent.press(screen.getByRole('combobox', { name: /^Stage, / }));
    await userEvent.press(screen.getByRole('radio', { name: 'Interview' }));
    expect(screen.getByText('Nothing matches')).toBeTruthy();
  });

  it('opens the detail of the card that was tapped', async () => {
    const onOpen = jest.fn();
    const r = rig(listOk());
    await r.mount(<ApplicationsScreen onOpen={onOpen} onFindJobs={noop} />);
    await openTable();
    const [card] = screen.getAllByRole('button', { name: /Role Role 3/u });
    if (card === undefined) throw new Error('no card for Role 3');
    await userEvent.press(card);
    expect(onOpen).toHaveBeenCalledWith(id(3));
  });

  it('empty: says how to start and offers Find jobs', async () => {
    const onFindJobs = jest.fn();
    const r = rig(listOk([]));
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={onFindJobs} />);
    expect(await screen.findByText('No applications yet')).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'Find jobs' }));
    expect(onFindJobs).toHaveBeenCalledTimes(1);
  });

  it('shows what is ready to submit on the computer, and nothing submits from here', async () => {
    const r = rig({
      ...listOk(),
      [READY]: {
        status: 200,
        body: {
          items: [
            {
              applicationId: id(1),
              title: 'Role 1',
              company: 'Acme',
              approvedAt: '2026-12-19T09:00:00.000Z',
            },
          ],
        },
      },
    });
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    expect(await screen.findByText('Ready to submit on your computer')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Role 1, Acme, Approved 2026-12-19' })).toBeTruthy();
    expect(r.calls.every((p) => p === LIST || p === READY)).toBe(true);
  });

  it('still shows the pipeline when the ready list fails, as web does', async () => {
    const r = rig({ ...listOk(), [READY]: { status: 503, body: errorOf('unavailable') } });
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    expect(await screen.findByRole('tab', { name: /^Table/u })).toBeTruthy();
    expect(screen.queryByText('Ready to submit on your computer')).toBeNull();
  });
});

describe('Applications list: failures (T-918)', () => {
  it('error: the server answered, so it is an error with the trace reference and a retry', async () => {
    const r = rig({ [LIST]: { status: 500, body: errorOf('internal') } });
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/^Reference: [0-9a-f]{8}$/u)).toBeTruthy();
    const before = r.calls.length;
    await userEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(r.calls.length).toBe(before + 1);
    });
  });

  it('offline: no response is the offline state', async () => {
    const r = rig({ [LIST]: 'no_response' });
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    expect(await screen.findByText('You are offline')).toBeTruthy();
  });

  it('rate limited: says to wait', async () => {
    const r = rig({ [LIST]: { status: 429, body: errorOf('rate_limited') } });
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    expect(await screen.findByText('Too many requests')).toBeTruthy();
  });

  it('signed out: shows nothing, the session gate takes over', async () => {
    const r = rig({ [LIST]: { status: 401, body: errorOf('unauthenticated') } });
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} />);
    await waitFor(() => {
      expect(r.calls).toContain(LIST);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.queryByText('Something went wrong')).toBeNull();
  });

  it('offline with saved data: shows it, marked as old', async () => {
    const r = rig({ [LIST]: 'no_response', [READY]: 'no_response' });
    r.client.set(
      LIST_KEY,
      ITEMS.map((i) => fromListItem(i as never)),
    );
    r.client.markNoResponse();
    await r.mount(<ApplicationsScreen onOpen={noop} onFindJobs={noop} now={() => 60_000} />);
    expect(await screen.findByText(/^Old data, updated/u)).toBeTruthy();
    expect(screen.getByRole('tab', { name: /^Table/u })).toBeTruthy();
  });
});

const detail = (state: ApplicationState, over: Record<string, unknown> = {}) => ({
  ...item(1, { state }),
  strengthParts: [{ key: 'compFit', score: 70 }],
  timeline: [
    { at: '2026-12-11T10:00:00.000Z', fromState: null, toState: 'queued', actor: 'system' },
    { at: '2026-12-12T10:00:00.000Z', fromState: 'queued', toState: state, actor: 'user' },
  ],
  emails: [{ id: id(9), category: 'interview_request', receivedAt: '2026-12-13T08:00:00.000Z' }],
  postingUnderReview: false,
  ...over,
});

const DETAIL = `/v1/applications/${id(1)}`;

describe('Application detail (T-918)', () => {
  it('renders every state with web label and next action (T-918 AC 2)', async () => {
    for (const state of APPLICATION_STATES) {
      const r = rig({ [DETAIL]: { status: 200, body: detail(state) } });
      const onNextStep = jest.fn();
      await r.mount(
        <ApplicationScreen applicationId={id(1)} onBack={noop} onNextStep={onNextStep} />,
      );
      expect(await screen.findByText(STATE_LABEL[state])).toBeTruthy();
      // Web's step for the state, shown once the phone has the screen it opens.
      const next = shownNextStep(nextStepOf({ state, postingUnderReview: false }));
      if (next === null) {
        expect(screen.queryByRole('button', { name: /^Open the /u })).toBeNull();
      } else {
        await userEvent.press(screen.getByRole('button', { name: next.label }));
        expect(onNextStep).toHaveBeenCalledWith(next.kind, id(1));
      }
      await screen.unmount();
    }
  });

  it('shows strength parts, the timeline with who acted, and emails as a kind and a date', async () => {
    const r = rig({ [DETAIL]: { status: 200, body: detail('interviewing') } });
    await r.mount(<ApplicationScreen applicationId={id(1)} onBack={noop} onNextStep={noop} />);
    expect(await screen.findByText('Pay fit: 70 of 100')).toBeTruthy();
    expect(screen.getByText('2026-12-11 Started as queued (Autopilot)')).toBeTruthy();
    expect(screen.getByText('2026-12-12 Moved to interviewing (You)')).toBeTruthy();
    expect(screen.getByText('Interview request, received 2026-12-13')).toBeTruthy();
  });
});

describe('Application detail: edges (T-918)', () => {
  it('a posting under review offers no way to review or fill, and says why (CO-16)', async () => {
    const r = rig({
      [DETAIL]: { status: 200, body: detail('awaiting_review', { postingUnderReview: true }) },
    });
    await r.mount(<ApplicationScreen applicationId={id(1)} onBack={noop} onNextStep={noop} />);
    expect(await screen.findByText('Under review')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Open the review screen' })).toBeNull();
  });

  it('an id that is not a UUID is not found without asking the API', async () => {
    const r = rig({});
    await r.mount(<ApplicationScreen applicationId={null} onBack={noop} onNextStep={noop} />);
    expect(screen.getByText('Page not found')).toBeTruthy();
    expect(r.calls).toEqual([]);
  });

  it('an unknown id is not found, with the way back', async () => {
    const onBack = jest.fn();
    const r = rig({ [DETAIL]: { status: 404, body: errorOf('not_found') } });
    await r.mount(<ApplicationScreen applicationId={id(1)} onBack={onBack} onNextStep={noop} />);
    expect(await screen.findByText('Page not found')).toBeTruthy();
    await userEvent.press(screen.getByRole('button', { name: 'All applications' }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it('error and offline states keep the way back', async () => {
    for (const answer of [{ status: 500, body: errorOf('internal') }, 'no_response'] as const) {
      const r = rig({ [DETAIL]: answer });
      await r.mount(<ApplicationScreen applicationId={id(1)} onBack={noop} onNextStep={noop} />);
      expect(
        await screen.findByText(
          answer === 'no_response' ? 'You are offline' : 'Something went wrong',
        ),
      ).toBeTruthy();
      expect(screen.getByRole('button', { name: 'All applications' })).toBeTruthy();
      await screen.unmount();
    }
  });

  it('never shows a next step whose screen is not in the route table', () => {
    const screens = new Set<string>(MOBILE_SCREENS);
    for (const state of APPLICATION_STATES) {
      const shown = shownNextStep(nextStepOf({ state, postingUnderReview: false }));
      if (shown !== null)
        expect([state, screens.has(NEXT_STEP_SCREEN[shown.kind])]).toEqual([state, true]);
    }
    const review = nextStepOf({ state: 'awaiting_review', postingUnderReview: false });
    expect(shownNextStep(review, new Set())).toBeNull();
    expect(shownNextStep(review, new Set([NEXT_STEP_SCREEN.review]))).toEqual(review);
  });

  it('caches the detail under its own key per application', () => {
    expect(detailKey(id(1))).not.toBe(detailKey(id(2)));
    expect(detailKey(id(1))).not.toBe(LIST_KEY);
  });
});

describe('What the employer received, and taking it back (T-969)', () => {
  const RECEIPT = `${DETAIL}/receipt`;
  const WITHDRAW = `${DETAIL}/withdraw`;
  const receipt = {
    orgName: 'Company Y',
    jobTitle: 'Role 1',
    sentAt: '2026-12-31T10:00:00.000Z',
    sentBy: 'you',
    sharedFields: ['Full name', 'resume.pdf'],
    openedOn: ['2027-01-02'],
    withdrawnAt: null,
  };
  const sent = { status: 200, body: detail('submitted', { hasReceipt: true }) };
  const mount = (r: ReturnType<typeof rig>) =>
    r.mount(<ApplicationScreen applicationId={id(1)} onBack={noop} onNextStep={noop} />);
  const askToWithdraw = async () => {
    await userEvent.press(await screen.findByRole('button', { name: /^Take this/u }));
    expect(screen.getByText(new RegExp(WITHDRAW_NOTE, 'u'))).toBeTruthy();
  };

  it('shows the labels and the days it was opened, and takes it back on a second press', async () => {
    const routes: Record<string, Answer> = {
      [DETAIL]: sent,
      [RECEIPT]: { status: 200, body: receipt },
      [WITHDRAW]: {
        status: 200,
        body: { state: 'withdrawn', withdrawnAt: '2027-01-03T10:00:00.000Z' },
      },
    };
    const r = rig(routes);
    await mount(r);
    expect(await screen.findByText('The company opened it on 2027-01-02.')).toBeTruthy();
    expect(screen.getByText('resume.pdf')).toBeTruthy();
    await askToWithdraw();
    expect(r.calls).not.toContain(WITHDRAW);
    routes[DETAIL] = { status: 200, body: detail('withdrawn', { hasReceipt: true }) };
    routes[RECEIPT] = {
      status: 200,
      body: { ...receipt, withdrawnAt: '2027-01-03T10:00:00.000Z' },
    };
    await userEvent.press(screen.getByRole('button', { name: 'Withdraw application' }));
    expect(await screen.findByText(/^You took it back on 2027-01-03/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Take this/u })).toBeNull();
    expect(r.calls.filter((c) => c === WITHDRAW)).toHaveLength(1);
  });

  it('keeps it on the second question, and words a refusal', async () => {
    const r = rig({
      [DETAIL]: sent,
      [RECEIPT]: { status: 200, body: receipt },
      [WITHDRAW]: { status: 409, body: errorOf('conflict') },
    });
    await mount(r);
    await askToWithdraw();
    await userEvent.press(screen.getByRole('button', { name: 'Keep it' }));
    expect(screen.queryByRole('button', { name: 'Withdraw application' })).toBeNull();
    await askToWithdraw();
    await userEvent.press(screen.getByRole('button', { name: 'Withdraw application' }));
    expect(await screen.findByText(WITHDRAW_TEXT.state)).toBeTruthy();
  });

  it('says so when the receipt cannot be read, and asks for none when nothing was sent', async () => {
    const broken = rig({ [DETAIL]: sent, [RECEIPT]: { status: 500, body: errorOf('internal') } });
    await mount(broken);
    expect(await screen.findByText(RECEIPT_UNAVAILABLE)).toBeTruthy();
    await screen.unmount();
    const none = rig({ [DETAIL]: { status: 200, body: detail('submitted') } });
    await mount(none);
    expect(await screen.findByText('Strength')).toBeTruthy();
    expect(none.calls).toEqual([DETAIL]);
  });
});
