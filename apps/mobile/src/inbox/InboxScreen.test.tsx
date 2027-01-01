/** Inbox (T-926) through the data layer, with the fake `fetch` below as the API. */
import { Alert } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { Transport } from '@autopilot/app-client';
import { GMAIL_CONSENT_DISCLOSURE, USER_DATA_POLICY_URL } from '@autopilot/contracts';
import { DataProvider, QueryClient } from '../data';
import { show as showUi } from '../ui/test-support';
import type { ConnectOutcome } from './connect-flow';
import { InboxScreen } from './InboxScreen';

type Undone = 'reverted' | 'kept' | 'none';
const TRACE = 'abcdef0123456789abcdef0123456789';
const EVENT = '018f0000-0000-7000-8000-0000000000a1';
const OTHER = '018f0000-0000-7000-8000-0000000000b2';

const CONNECTED = {
  offered: true,
  connected: true,
  status: 'active',
  mode: 'dry_run',
  connectedAt: '2027-01-15T10:00:00.000Z',
  lastSyncAt: '2027-01-15T11:00:00.000Z',
};
const NOT_CONNECTED = {
  offered: true,
  connected: false,
  status: 'not_connected',
  mode: null,
  connectedAt: null,
  lastSyncAt: null,
};
const FUTURE = new Date(Date.now() + 10 * 24 * 3600 * 1000).toISOString();
const item = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  senderDomain: 'acme.com',
  category: 'rejection',
  confidence: 0.9,
  method: 'rules',
  actionTaken: 'archive',
  dryRun: false,
  receivedAt: '2027-01-14T00:00:00.000Z',
  createdAt: '2027-01-14T00:00:00.000Z',
  undoneAt: null,
  undoExpiresAt: FUTURE,
  ...over,
});

type Answer = { status: number; body: unknown };
const failure = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: 'm', traceId: TRACE } },
});

function rig(answers: Record<string, Answer | (() => Answer)>) {
  const seen: string[] = [];
  const bodies: string[] = [];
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
          seen.push(key);
          if (typeof init.body === 'string') bodies.push(init.body);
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
  return { seen, bodies, client, transport };
}

const STATUS = 'GET /v1/inbox/gmail';
const ACTIVITY = 'GET /v1/inbox/gmail/activity';
const connectedRig = (items: unknown[], extra: Record<string, Answer | (() => Answer)> = {}) =>
  rig({
    [STATUS]: { status: 200, body: CONNECTED },
    [ACTIVITY]: { status: 200, body: { items } },
    ...extra,
  });

function show(
  r: ReturnType<typeof rig>,
  connect: () => Promise<ConnectOutcome> = () => Promise.resolve({ kind: 'cancelled' }),
  openLink: (url: string) => void = () => undefined,
) {
  return showUi(
    <DataProvider client={r.client} transport={r.transport}>
      <InboxScreen connect={connect} openLink={openLink} />
    </DataProvider>,
  );
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('InboxScreen, status and connect (T-926)', () => {
  it('shows the full disclosure and the policy link before Connect, and Connect only after them', async () => {
    const opened: string[] = [];
    await show(rig({ [STATUS]: { status: 200, body: NOT_CONNECTED } }), undefined, (u) =>
      opened.push(u),
    );
    expect(await screen.findByTestId('inbox-status')).toHaveTextContent('Not connected');
    const d = GMAIL_CONSENT_DISCLOSURE;
    expect(screen.getByText(d.title)).toBeTruthy();
    for (const p of d.points) expect(screen.getByText(p)).toBeTruthy();
    expect(screen.getByText(d.limitedUse)).toBeTruthy();
    await fireEvent.press(screen.getByTestId('inbox-policy-link'));
    expect(opened).toEqual([USER_DATA_POLICY_URL]);
    expect(screen.queryByTestId('inbox-disconnect')).toBeNull();
    expect(screen.getByTestId('inbox-connect')).toBeTruthy();
  });

  it('T-1018 AC 2: with Gmail switched off the screen offers no Connect and no disclosure', async () => {
    await show(rig({ [STATUS]: { status: 200, body: { ...NOT_CONNECTED, offered: false } } }));
    expect(await screen.findByTestId('inbox-status')).toHaveTextContent('Not connected');
    expect(screen.queryByTestId('inbox-connect')).toBeNull();
    expect(screen.queryByText(GMAIL_CONSENT_DISCLOSURE.title)).toBeNull();
  });

  it('connects through the system browser flow and reloads the status', async () => {
    let connected = false;
    const r = rig({
      [STATUS]: () => ({ status: 200, body: connected ? CONNECTED : NOT_CONNECTED }),
      [ACTIVITY]: { status: 200, body: { items: [] } },
    });
    const connect = jest.fn(() => {
      connected = true;
      return Promise.resolve({ kind: 'connected' } as const);
    });
    await show(r, connect);
    await fireEvent.press(await screen.findByTestId('inbox-connect'));
    expect(await screen.findByTestId('inbox-notice')).toHaveTextContent(/Gmail is connected/);
    expect(connect).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.getByTestId('inbox-status')).toHaveTextContent('Connected');
    });
    expect(screen.queryByTestId('inbox-disclosure')).toBeNull();
  });
});

describe('InboxScreen, connect outcomes (T-926)', () => {
  it('says a decline connected nothing, and keeps the Connect button', async () => {
    const r = rig({ [STATUS]: { status: 200, body: NOT_CONNECTED } });
    await show(r, () => Promise.resolve({ kind: 'declined' }));
    await fireEvent.press(await screen.findByTestId('inbox-connect'));
    expect(await screen.findByTestId('inbox-notice')).toHaveTextContent(/was not connected/);
    expect(screen.getByTestId('inbox-connect')).toBeTruthy();
  });

  it('shows nothing after a closed browser, and a fixed sentence after a failed connect', async () => {
    const r = rig({ [STATUS]: { status: 200, body: NOT_CONNECTED } });
    const results: ConnectOutcome[] = [
      { kind: 'cancelled' },
      { kind: 'failed', reason: 'bad_link' },
    ];
    await show(r, () => Promise.resolve(results.shift() ?? { kind: 'cancelled' }));
    await fireEvent.press(await screen.findByTestId('inbox-connect'));
    await waitFor(() => {
      expect(screen.getByTestId('inbox-connect')).toBeTruthy();
    });
    expect(screen.queryByTestId('inbox-notice')).toBeNull();
    expect(screen.queryByTestId('inbox-write-error')).toBeNull();
    await fireEvent.press(screen.getByTestId('inbox-connect'));
    expect(await screen.findByTestId('inbox-write-error')).toHaveTextContent(
      /Gmail is not available right now/,
    );
  });

  it('turns a failed load into the shell state with its reference', async () => {
    await show(rig({ [STATUS]: failure(503, 'unavailable') }));
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/Reference: [0-9a-f]{8}/)).toBeTruthy();
  });
});

describe('InboxScreen, mode, activity and undo (T-926)', () => {
  it('lists recent activity with a preview mark, and saves a mode change with one call', async () => {
    const r = connectedRig([item(EVENT), item(OTHER, { dryRun: true, undoExpiresAt: null })], {
      'PUT /v1/inbox/gmail/mode': { status: 200, body: { ...CONNECTED, mode: 'active' } },
    });
    await show(r);
    expect(await screen.findByTestId('inbox-activity-0')).toBeTruthy();
    expect(screen.getByText(/Sorted rejection from acme.com: archive/)).toBeTruthy();
    expect(
      screen.getByText(/Would have sorted rejection from acme.com: archive \(preview\)/),
    ).toBeTruthy();
    expect(screen.getByTestId('inbox-undo-0')).toBeTruthy();
    expect(screen.queryByTestId('inbox-undo-1')).toBeNull();
    await fireEvent.press(screen.getByRole('radio', { name: /Active: label job-search mail/ }));
    expect(await screen.findByTestId('inbox-notice')).toHaveTextContent('Mode saved.');
    expect(r.seen.filter((s) => s.startsWith('PUT'))).toEqual(['PUT /v1/inbox/gmail/mode']);
    expect(r.bodies).toContain(JSON.stringify({ mode: 'active' }));
  });

  describe('T-926 AC 3: undo says what happened to the application', () => {
    const undoSays = async (application: Undone, words: RegExp) => {
      const r = connectedRig([item(EVENT)], {
        [`POST /v1/inbox/gmail/activity/${EVENT}/undo`]: {
          status: 200,
          body: { queued: true, application },
        },
      });
      await show(r);
      await fireEvent.press(await screen.findByTestId('inbox-undo-0'));
      expect(await screen.findByTestId('inbox-notice')).toHaveTextContent(words);
      expect(r.seen.filter((s) => s.startsWith('POST'))).toEqual([
        `POST /v1/inbox/gmail/activity/${EVENT}/undo`,
      ]);
    };

    it('reports that the application moved back', async () => {
      await undoSays('reverted', /The application is back to its earlier status/);
    });

    it('reports that the application was kept because it changed since', async () => {
      await undoSays(
        'kept',
        /The application has changed since this email, so its status stays as it is/,
      );
    });

    it('says nothing about an application when none was linked', async () => {
      await undoSays('none', /^Undo queued\. The message goes back where it was\.$/);
    });
  });

  it('marks an undone row and offers no second undo', async () => {
    await show(connectedRig([item(EVENT, { undoneAt: '2027-01-15T00:00:00.000Z' })]));
    expect(await screen.findByText('Undone')).toBeTruthy();
    expect(screen.queryByTestId('inbox-undo-0')).toBeNull();
  });

  it('says so when nothing was sorted yet', async () => {
    await show(connectedRig([]));
    expect(await screen.findByTestId('inbox-activity-empty')).toBeTruthy();
  });
});

describe('InboxScreen, disconnect (T-926)', () => {
  it('asks with the system alert and does nothing on Cancel', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    const r = connectedRig([]);
    await show(r);
    await fireEvent.press(await screen.findByTestId('inbox-disconnect'));
    const [title, message, buttons] = alert.mock.calls[0] ?? [];
    expect([title, message]).toEqual(['Disconnect Gmail?', expect.stringMatching(/revoked/)]);
    buttons?.[0]?.onPress?.();
    await waitFor(() => {
      expect(alert).toHaveBeenCalledTimes(1);
    });
    expect(r.seen.some((s) => s.startsWith('DELETE'))).toBe(false);
  });

  it('disconnects with one call after the person confirms, then reloads', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
    let gone = false;
    const r = rig({
      [STATUS]: () => ({ status: 200, body: gone ? NOT_CONNECTED : CONNECTED }),
      [ACTIVITY]: { status: 200, body: { items: [] } },
      'DELETE /v1/inbox/gmail': () => {
        gone = true;
        return { status: 200, body: { disconnecting: true } };
      },
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId('inbox-disconnect'));
    alert.mock.calls[0]?.[2]?.[1]?.onPress?.();
    expect(await screen.findByTestId('inbox-notice')).toHaveTextContent(/Disconnecting/);
    expect(r.seen.filter((s) => s.startsWith('DELETE'))).toEqual(['DELETE /v1/inbox/gmail']);
    await waitFor(() => {
      expect(screen.getByTestId('inbox-status')).toHaveTextContent('Not connected');
    });
  });
});
