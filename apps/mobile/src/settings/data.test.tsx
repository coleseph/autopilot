/* eslint-disable max-lines-per-function -- one describe per section, a case per acceptance criterion */
/** T-932: Settings > Your data on the phone, over the shared client and a contract-shaped fake API. */
import { screen, userEvent } from '@testing-library/react-native';
import type { ReactNode } from 'react';
import { deletionSentence, DATA_FAILURE_TEXT } from '@autopilot/app-client/privacy';
import type { Outcome, StepUpGrant, Transport } from '@autopilot/app-client';
import { DataProvider, OFFLINE_WRITE, QueryClient } from '../data';
import type { StepUp, StepUpAction } from '../session/step-up/controller';
import { StepUpContext } from '../session/step-up/prompt';
import { show } from '../ui/test-support';
import { DATA_COPY } from './copy';
import { DataScreen, type ExportSaver } from './data-screen';
import { hubPages } from './hub-screen';

const EXPORT_ID = '018f0000-0000-7000-8000-0000000000e1';
const TRACE = 'ab'.repeat(16);
const NONE = { status: 'none', requestedAt: null, scheduledFor: null };
const SCHEDULED = {
  status: 'scheduled',
  requestedAt: '2026-12-25T10:00:00.000Z',
  scheduledFor: '2027-01-01T10:00:00.000Z',
};
const CANCELLED = { status: 'cancelled', requestedAt: SCHEDULED.requestedAt, scheduledFor: null };
const READY = {
  exportId: EXPORT_ID,
  status: 'ready',
  requestedAt: '2026-12-24T09:00:00.000Z',
  expiresAt: '2026-12-31T09:00:00.000Z',
};
const QUEUED = { ...READY, status: 'queued', expiresAt: null };
const LINK = 'https://exports.s3.amazonaws.com/a.zip?X-Amz-Signature=x';

/** A saver that records the link it was given and answers as told. */
function fakeSaver(answer: 'saved' | 'cancelled' | 'throws', available = true) {
  const links: string[] = [];
  const saver: ExportSaver = {
    available,
    save: (url) => {
      links.push(url);
      return answer === 'throws' ? Promise.reject(new Error('disk')) : Promise.resolve(answer);
    },
  };
  return { saver, links };
}

const reply = (status: number, body: unknown) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json' },
    }),
  );
const apiError = (status: number, code: string) =>
  reply(status, { error: { code, message: 'x', traceId: TRACE } });

interface Start {
  readonly deletion?: object;
  readonly export?: object | null;
  readonly down?: boolean;
  readonly exportLimited?: boolean;
  readonly offline?: boolean;
}

/**
 * A fake of the six privacy routes that keeps state, and asks for a step-up on every mutation sent
 * without a grant, as the API does (stepUp: true on each contract).
 */
function rig(start: Start = {}) {
  let deletion: object = start.deletion ?? NONE;
  let latest: object | null = start.export === undefined ? null : start.export;
  const seen: string[] = [];
  const granted: string[] = [];
  const bodies: string[] = [];
  const handler =
    (withGrant: boolean) =>
    (input: string | URL, init?: RequestInit): Promise<Response> => {
      const key = `${init?.method ?? 'GET'} ${new URL(String(input)).pathname}`;
      seen.push(key);
      if (start.down === true) return apiError(503, 'internal');
      if (key === 'GET /v1/privacy/deletion') return reply(200, deletion);
      if (key === 'GET /v1/privacy/exports/latest') return reply(200, { export: latest });
      if (!withGrant) return apiError(403, 'step_up_required');
      granted.push(key);
      if (typeof init?.body === 'string') bodies.push(init.body);
      if (key === 'POST /v1/privacy/deletion') {
        deletion = SCHEDULED;
        return reply(200, deletion);
      }
      if (key === 'DELETE /v1/privacy/deletion') {
        deletion = CANCELLED;
        return reply(200, deletion);
      }
      if (key === `POST /v1/privacy/exports/${EXPORT_ID}/download`) {
        return reply(200, { url: LINK, expiresAt: '2026-12-25T10:10:00.000Z' });
      }
      if (key === 'POST /v1/privacy/exports') {
        if (start.exportLimited === true) return apiError(429, 'rate_limited');
        latest = QUEUED;
        return reply(200, latest);
      }
      return apiError(404, 'not_found');
    };
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    options: (grant?: StepUpGrant) =>
      Promise.resolve({
        baseUrl: 'https://api.test',
        fetch: handler(grant !== undefined) as typeof fetch,
      }),
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
  };
  const labels: string[] = [];
  const GRANT = Object.freeze({}) as StepUpGrant;
  const stepUp: StepUp = {
    view: () => ({ status: 'idle' }),
    subscribe: () => () => {},
    enrollUrl: () => 'https://app.test/settings/security',
    // As the prompt does: run once, and on step_up_required ask, then resume with a grant.
    perform: async <T,>(action: StepUpAction<T>): Promise<Outcome<T>> => {
      labels.push(action.label);
      const first = await action.run();
      return !first.ok && first.reason === 'step_up_required' ? action.run(GRANT) : first;
    },
    confirm: () => Promise.resolve(),
    dismiss: () => {},
    screenChanged: () => {},
  };
  const client = new QueryClient();
  if (start.offline === true) jest.spyOn(client, 'isOffline').mockReturnValue(true);
  const wrap = (children: ReactNode) => (
    <DataProvider client={client} transport={transport}>
      <StepUpContext.Provider value={stepUp}>{children}</StepUpContext.Provider>
    </DataProvider>
  );
  return { seen, granted, bodies, labels, wrap };
}

describe('T-932 deletion', () => {
  it('T-932 AC 1: deletion starts in the app after the DELETE word and a step-up', async () => {
    const r = rig();
    await show(r.wrap(<DataScreen />));
    const del = await screen.findByRole('button', { name: DATA_COPY.deleteLabel });
    expect(del.props.accessibilityState).toMatchObject({ disabled: true });
    await userEvent.type(screen.getByTestId('delete-confirm'), 'delete');
    expect(del.props.accessibilityState).toMatchObject({ disabled: true });
    await userEvent.clear(screen.getByTestId('delete-confirm'));
    await userEvent.type(screen.getByTestId('delete-confirm'), 'DELETE');
    await userEvent.press(screen.getByRole('button', { name: DATA_COPY.deleteLabel }));
    expect(await screen.findByText(deletionSentence(SCHEDULED as never))).toBeTruthy();
    expect(r.granted).toEqual(['POST /v1/privacy/deletion']);
    expect(r.bodies).toEqual([JSON.stringify({ confirm: 'DELETE' })]);
    expect(r.labels).toEqual([DATA_COPY.deleteLabel]);
  });

  it('T-932 AC 1: a scheduled deletion is cancelled in the app, through step-up', async () => {
    const r = rig({ deletion: SCHEDULED });
    await show(r.wrap(<DataScreen />));
    await userEvent.press(await screen.findByRole('button', { name: DATA_COPY.cancelLabel }));
    expect(await screen.findByText(deletionSentence(CANCELLED as never))).toBeTruthy();
    expect(r.granted).toEqual(['DELETE /v1/privacy/deletion']);
    expect(r.labels).toEqual([DATA_COPY.cancelLabel]);
    // After a cancel the account can be scheduled again, as on web.
    expect(screen.getByRole('button', { name: DATA_COPY.deleteLabel })).toBeTruthy();
  });

  it('T-932 AC 3: the deletion date is shown in the words and format web uses', async () => {
    const r = rig({ deletion: SCHEDULED });
    await show(r.wrap(<DataScreen />));
    const line = await screen.findByTestId('deletion-sentence');
    expect(line.props.children).toBe(deletionSentence(SCHEDULED as never));
    expect(line.props.children).toContain(new Date(SCHEDULED.scheduledFor).toUTCString());
    // While it is scheduled the screen offers only the cancel, never a second delete.
    expect(screen.queryByRole('button', { name: DATA_COPY.deleteLabel })).toBeNull();
  });

  it('a deletion that is running can no longer be cancelled', async () => {
    const r = rig({ deletion: { ...SCHEDULED, status: 'running' } });
    await show(r.wrap(<DataScreen />));
    expect(await screen.findByText(/can no longer be cancelled/u)).toBeTruthy();
    expect(screen.queryByRole('button', { name: DATA_COPY.cancelLabel })).toBeNull();
    expect(screen.queryByRole('button', { name: DATA_COPY.deleteLabel })).toBeNull();
  });
});

describe('T-932 export', () => {
  it('requests an export through step-up and shows its status', async () => {
    const r = rig();
    await show(r.wrap(<DataScreen />));
    await userEvent.press(await screen.findByRole('button', { name: DATA_COPY.exportLabel }));
    expect(await screen.findByText('Waiting to start')).toBeTruthy();
    expect(r.granted).toEqual(['POST /v1/privacy/exports']);
    // One export at a time: no second request while it is queued.
    expect(screen.queryByRole('button', { name: DATA_COPY.exportLabel })).toBeNull();
  });

  it('a ready export shows when it was asked for and until when it is kept', async () => {
    const r = rig({ export: READY });
    await show(r.wrap(<DataScreen />));
    expect(await screen.findByText('Ready to download')).toBeTruthy();
    expect(
      screen.getByText(
        `Asked for ${new Date(READY.requestedAt).toUTCString()}, available until ${new Date(READY.expiresAt).toUTCString()}`,
      ),
    ).toBeTruthy();
    expect(screen.getByText(DATA_COPY.downloadLater)).toBeTruthy();
  });

  it('a refused export says why in the shared words', async () => {
    const r = rig({ exportLimited: true });
    await show(r.wrap(<DataScreen />));
    await userEvent.press(await screen.findByRole('button', { name: DATA_COPY.exportLabel }));
    expect(await screen.findByText(DATA_FAILURE_TEXT.limit_reached)).toBeTruthy();
  });
});

describe('T-932 states', () => {
  it('a failed load says so, shows the reference and offers a retry', async () => {
    const r = rig({ down: true });
    await show(r.wrap(<DataScreen />));
    expect(await screen.findByText(DATA_COPY.loadFailed)).toBeTruthy();
    // The reference is the request's own trace id, which the client sends and the API logs.
    expect(screen.getByText(/Reference: [0-9a-f]{8}/u)).toBeTruthy();
    expect(screen.getByText('Try again')).toBeTruthy();
  });

  it('offline, a mutation is not sent and the screen says so', async () => {
    const r = rig({ offline: true, deletion: SCHEDULED });
    await show(r.wrap(<DataScreen />));
    await userEvent.press(await screen.findByRole('button', { name: DATA_COPY.cancelLabel }));
    expect(await screen.findByText(OFFLINE_WRITE)).toBeTruthy();
    expect(r.seen.filter((s) => !s.startsWith('GET'))).toEqual([]);
  });

  it('the settings hub links to Your data', () => {
    expect(hubPages().map((p) => p.href)).toContain('/settings/data');
  });
});

describe('T-932 AC 2: saving a ready export', () => {
  it('T-932 AC 2: the link is fetched behind step-up and handed straight to the saver', async () => {
    const r = rig({ export: READY });
    const f = fakeSaver('saved');
    await show(r.wrap(<DataScreen saver={f.saver} />));
    // The screen says the saved copy is the person's before any picker opens (R1a).
    expect(await screen.findByText(DATA_COPY.saveNote)).toBeTruthy();
    expect(screen.queryByText(DATA_COPY.downloadLater)).toBeNull();
    await userEvent.press(screen.getByRole('button', { name: DATA_COPY.saveLabel }));
    expect(await screen.findByText(DATA_COPY.saved)).toBeTruthy();
    expect(r.granted).toEqual([`POST /v1/privacy/exports/${EXPORT_ID}/download`]);
    expect(r.labels).toEqual([DATA_COPY.saveLabel]);
    expect(f.links).toEqual([LINK]);
  });

  it.each([
    ['cancelled', DATA_COPY.saveCancelled],
    ['throws', DATA_COPY.saveFailed],
  ] as const)('a %s save says so', async (answer, text) => {
    const r = rig({ export: READY });
    await show(r.wrap(<DataScreen saver={fakeSaver(answer).saver} />));
    await userEvent.press(await screen.findByRole('button', { name: DATA_COPY.saveLabel }));
    expect(await screen.findByText(text)).toBeTruthy();
  });

  it('a build without the native picker points to the website instead', async () => {
    const r = rig({ export: READY });
    await show(r.wrap(<DataScreen saver={fakeSaver('saved', false).saver} />));
    expect(await screen.findByText(DATA_COPY.downloadLater)).toBeTruthy();
    expect(screen.queryByRole('button', { name: DATA_COPY.saveLabel })).toBeNull();
  });
});
