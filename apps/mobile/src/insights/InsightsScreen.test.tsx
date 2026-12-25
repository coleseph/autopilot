/** Insights (T-929) through the data layer: layer L1 of T-908, with the fake `fetch` below as the API. */
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { Transport } from '@autopilot/app-client';
import type { InsightView, InsightsResponse } from '@autopilot/contracts';
import { DataProvider, QueryClient, keyOf } from '../data';
import { show as showUi } from '../ui/test-support';
import { InsightsScreen } from './InsightsScreen';

const TRACE = 'abcdef0123456789abcdef0123456789';
const A = '018f0000-0000-7000-8000-0000000000a1';
const B = '018f0000-0000-7000-8000-0000000000b2';

const group = (label: string, n: number, k: number) => ({
  label,
  n,
  k,
  mean: k / n,
  lo: 0.1,
  hi: 0.6,
});
const card = (id: string, status: InsightView['status'] = 'new'): InsightView => ({
  id,
  ruleKey: 'cover_letter',
  status,
  narrative: 'Applications with a cover letter heard back more often.',
  action: { kind: 'attach_cover_letter' },
  better: group('With a cover letter', 12, 5),
  worse: group('Without', 14, 2),
  confidence: 0.91,
  createdAt: '2026-12-25T00:00:00.000Z',
});
const totals = { submitted: 31, resolved: 26, positive: 7, pending: 5 };
const list = (items: InsightView[]): InsightsResponse => ({ minSample: 5, totals, items });

type Answer = { status: number; body: unknown };
const failure = (status: number, code: string): Answer => ({
  status,
  body: { error: { code, message: 'm', traceId: TRACE } },
});

/** A fake API: answers by "METHOD /path"; every request is recorded. */
function rig(answers: Record<string, Answer | (() => Answer)>) {
  const seen: string[] = [];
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
  return { seen, client, transport };
}

const show = (r: ReturnType<typeof rig>) =>
  showUi(
    <DataProvider client={r.client} transport={r.transport}>
      <InsightsScreen />
    </DataProvider>,
  );

const LIST = 'GET /v1/insights';

describe('InsightsScreen (T-929)', () => {
  it('shows the sample size and the range of both groups on every card (T-929 AC 1)', async () => {
    await show(rig({ [LIST]: { status: 200, body: list([card(A), card(B)]) } }));
    expect(await screen.findByTestId('insights-card-0')).toBeTruthy();
    expect(screen.getByTestId('insights-card-1')).toBeTruthy();
    expect(
      screen.getAllByText(
        /With a cover letter: 42% replied \(likely 10% to 60%\), 12 applications/,
      ),
    ).toHaveLength(2);
    expect(
      screen.getAllByText(/Without: 14% replied \(likely 10% to 60%\), 14 applications/),
    ).toHaveLength(2);
  });

  it('marks taken and dismissed cards and gives them no buttons', async () => {
    await show(
      rig({ [LIST]: { status: 200, body: list([card(A, 'applied'), card(B, 'dismissed')]) } }),
    );
    expect(await screen.findByText('Taken')).toBeTruthy();
    expect(screen.getByText('Dismissed')).toBeTruthy();
    expect(screen.queryByTestId('insights-accept-0')).toBeNull();
    expect(screen.queryByTestId('insights-dismiss-1')).toBeNull();
  });

  it('shows how far along the person is when there is nothing to suggest', async () => {
    await show(rig({ [LIST]: { status: 200, body: list([]) } }));
    expect(await screen.findByTestId('insights-empty')).toHaveTextContent(
      /26 of your 31 submitted applications have an outcome/,
    );
  });

  it('turns a failure into the shell state with its reference, never the API message', async () => {
    await show(rig({ [LIST]: failure(429, 'rate_limited') }));
    expect(await screen.findByText('Too many requests')).toBeTruthy();
    expect(screen.queryByText('m')).toBeNull();
  });

  it('shows an error reference and a way to retry when the API breaks', async () => {
    const r = rig({ [LIST]: failure(503, 'unavailable') });
    await show(r);
    expect(await screen.findByText('Something went wrong')).toBeTruthy();
    expect(screen.getByText(/Reference: [0-9a-f]{8}/)).toBeTruthy();
    await fireEvent.press(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => {
      expect(r.seen.filter((s) => s === LIST)).toHaveLength(2);
    });
  });
});

describe('InsightsScreen writes (T-929)', () => {
  it('dismisses one card with one call, says so, and reloads the list', async () => {
    let status: InsightView['status'] = 'new';
    const r = rig({
      [LIST]: () => ({ status: 200, body: list([card(A, status)]) }),
      [`POST /v1/insights/${A}/dismiss`]: () => {
        status = 'dismissed';
        return { status: 200, body: { id: A, status: 'dismissed' } };
      },
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId('insights-dismiss-0'));
    expect(await screen.findByTestId('insights-notice')).toHaveTextContent(/Dismissed/);
    await waitFor(() => {
      expect(screen.queryByTestId('insights-dismiss-0')).toBeNull();
    });
    expect(r.seen.filter((s) => s.startsWith('POST'))).toEqual([`POST /v1/insights/${A}/dismiss`]);
  });

  it('asks before accepting, names what it does and what it does not do (T-929 AC 2)', async () => {
    const r = rig({ [LIST]: { status: 200, body: list([card(A)]) } });
    await show(r);
    await fireEvent.press(await screen.findByTestId('insights-accept-0'));
    expect(await screen.findByText('Mark this as taken?')).toBeTruthy();
    expect(
      screen.getAllByText('Suggested: add a cover letter to your applications.').length,
    ).toBeGreaterThan(0);
    expect(screen.getByText(/does not change any setting/)).toBeTruthy();
    expect(r.seen.some((s) => s.startsWith('POST'))).toBe(false);
  });

  it('sends the accept only after the confirmation, once', async () => {
    const r = rig({
      [LIST]: { status: 200, body: list([card(A)]) },
      [`POST /v1/insights/${A}/accept`]: { status: 200, body: { id: A, status: 'applied' } },
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId('insights-accept-0'));
    await fireEvent.press(await screen.findByTestId('insights-confirm-accept'));
    expect(await screen.findByTestId('insights-notice')).toHaveTextContent(/Marked as taken/);
    expect(r.seen.filter((s) => s.startsWith('POST'))).toEqual([`POST /v1/insights/${A}/accept`]);
  });
});

describe('InsightsScreen failures and offline (T-929)', () => {
  it('keeps the card and says why when the dismiss fails', async () => {
    const r = rig({
      [LIST]: { status: 200, body: list([card(A)]) },
      [`POST /v1/insights/${A}/dismiss`]: failure(404, 'not_found'),
    });
    await show(r);
    await fireEvent.press(await screen.findByTestId('insights-dismiss-0'));
    expect(await screen.findByTestId('insights-write-error')).toHaveTextContent(/already handled/);
    expect(screen.getByTestId('insights-card-0')).toBeTruthy();
  });

  it('offline: shows the saved list as old, turns the buttons off and says why', async () => {
    const r = rig({});
    r.client.set(keyOf('insights.list'), list([card(A)]));
    r.client.markNoResponse();
    await show(r);
    expect(await screen.findByTestId('insights-card-0')).toBeTruthy();
    expect(screen.getByText(/Old data, updated/)).toBeTruthy();
    expect(screen.getByText('You are offline. Reconnect to save changes.')).toBeTruthy();
    expect(screen.getByTestId('insights-accept-0')).toBeDisabled();
    expect(screen.getByTestId('insights-dismiss-0')).toBeDisabled();
  });
});
