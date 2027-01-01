/** T-1021: "I sent it myself" and its Undo on the phone's application detail. */
import { describe, expect, it } from '@jest/globals';
import { screen, userEvent } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import type { Transport } from '@autopilot/app-client';
import { SELF_SENT_TEXT } from '@autopilot/app-client/applications';
import { DataProvider, QueryClient } from '../data';
import { show } from '../ui/test-support';
import { ApplicationScreen } from './ApplicationScreen';

const ID = '01a2aca6-545a-74db-862b-000000000001';
const DETAIL = `/v1/applications/${ID}`;
const noop = () => undefined;

const detail = (state: string, actor: 'user' | 'system') => ({
  id: ID,
  title: 'Role 1',
  company: 'Company Y',
  profile: 'Data',
  state,
  lane: 'one_tap',
  updatedAt: '2026-12-11T10:00:00.000Z',
  strength: 50,
  ready: false,
  strengthParts: [],
  timeline: [{ at: '2026-12-11T10:00:00.000Z', fromState: 'queued', toState: state, actor }],
  emails: [],
  postingUnderReview: false,
});

function rig(state: string, actor: 'user' | 'system', write: { status: number; body: unknown }) {
  const calls: string[] = [];
  const transport: Transport = {
    kind: 'bearer',
    preflight: () => null,
    randomBytes: (n) => Uint8Array.from({ length: n }, (_, i) => i + 1),
    options: () =>
      Promise.resolve({
        baseUrl: 'http://api.test',
        fetch: ((url: string, init?: RequestInit) => {
          const path = new URL(url).pathname;
          calls.push(`${init?.method ?? 'GET'} ${path}`);
          const a = path === DETAIL ? { status: 200, body: detail(state, actor) } : write;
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
      <DataProvider client={new QueryClient({ now: () => 0 })} transport={transport}>
        {ui}
      </DataProvider>,
    );
  return { calls, mount };
}

const screenOf = () => <ApplicationScreen applicationId={ID} onBack={noop} onNextStep={noop} />;

describe('I sent it myself on the phone (T-1021)', () => {
  it('T-1021 AC 1: the button posts once and says what happened', async () => {
    const r = rig('awaiting_review', 'system', { status: 200, body: { state: 'submitted' } });
    await r.mount(screenOf());
    await userEvent.press(await screen.findByRole('button', { name: SELF_SENT_TEXT.mark }));
    expect(await screen.findByText(SELF_SENT_TEXT.marked)).toBeTruthy();
    expect(r.calls.filter((c) => c.startsWith('POST'))).toEqual([`POST ${DETAIL}/mark-sent`]);
  });

  it('T-1021 AC 6: a submitted application you marked offers the Undo, not the mark', async () => {
    const r = rig('submitted', 'user', { status: 200, body: { state: 'awaiting_review' } });
    await r.mount(screenOf());
    expect(screen.queryByRole('button', { name: SELF_SENT_TEXT.mark })).toBeNull();
    await userEvent.press(await screen.findByRole('button', { name: SELF_SENT_TEXT.undo }));
    expect(await screen.findByText(SELF_SENT_TEXT.undone)).toBeTruthy();
    expect(r.calls.filter((c) => c.startsWith('POST'))).toEqual([`POST ${DETAIL}/undo-submit`]);
  });

  it('T-1021 AC 4: a refusal is worded, and nothing is offered while it is being sent', async () => {
    const refused = {
      status: 409,
      body: {
        error: {
          code: 'conflict',
          message: 'hidden',
          traceId: 'f'.repeat(32),
          details: [{ path: 'state', code: 'workflow_waiting', message: 'hidden' }],
        },
      },
    };
    const r = rig('needs_you', 'system', refused);
    await r.mount(screenOf());
    await userEvent.press(await screen.findByRole('button', { name: SELF_SENT_TEXT.mark }));
    expect(await screen.findByText(SELF_SENT_TEXT.waiting)).toBeTruthy();
    const sending = rig('submitting', 'system', refused);
    await sending.mount(screenOf());
    await screen.findByText('Role 1, Company Y');
    expect(screen.queryByRole('button', { name: SELF_SENT_TEXT.mark })).toBeNull();
  });
});
