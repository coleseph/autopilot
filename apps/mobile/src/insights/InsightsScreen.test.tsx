/** T-908 layer L1 on the example screen: cards, the empty state, a failure and the dismiss action. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fail, ok, type Call } from '@autopilot/app-client';
import type { InsightView, InsightsResponse } from '@autopilot/contracts';
import { InsightsScreen } from './InsightsScreen';

const group = (label: string, n: number, k: number) => ({
  label,
  n,
  k,
  mean: k / n,
  lo: 0.1,
  hi: 0.6,
});
const card = (id: string): InsightView => ({
  id,
  ruleKey: 'cover_letter',
  status: 'new',
  narrative: 'Applications with a cover letter heard back more often.',
  action: { kind: 'attach_cover_letter' },
  better: group('With a cover letter', 12, 5),
  worse: group('Without', 14, 2),
  confidence: 0.91,
  createdAt: '2026-12-25T00:00:00.000Z',
});
const totals = { submitted: 31, resolved: 26, positive: 7, pending: 5 };
const response = (items: InsightView[]): InsightsResponse => ({ minSample: 5, totals, items });

/** A Call that answers by the call's own order: list first, then any dismissals. */
function scripted(...answers: unknown[]): Call & { readonly calls: number } {
  let n = 0;
  const call = (() => Promise.resolve(answers[n++])) as unknown as Call;
  return Object.defineProperty(call, 'calls', { get: () => n }) as Call & {
    readonly calls: number;
  };
}

describe('InsightsScreen (T-908 L1)', () => {
  it('lists the open suggestions with their evidence', async () => {
    await render(<InsightsScreen call={scripted(ok(response([card('a'), card('b')])))} />);
    expect(await screen.findByTestId('insights-card-0')).toBeTruthy();
    expect(screen.getByTestId('insights-card-1')).toBeTruthy();
    expect(screen.getAllByText(/With a cover letter: 42% replied/)).toHaveLength(2);
  });

  it('shows how far along the person is when there is nothing to suggest', async () => {
    await render(<InsightsScreen call={scripted(ok(response([])))} />);
    expect(await screen.findByTestId('insights-empty')).toHaveTextContent(
      /26 of your 31 submitted applications have an outcome/,
    );
  });

  it('turns a limit_reached failure into the closed wording, never the API message', async () => {
    await render(<InsightsScreen call={scripted(fail('limit_reached'))} />);
    expect(await screen.findByTestId('insights-error')).toHaveTextContent(
      new RegExp('Too many attempts'),
    );
  });

  it('says signed out when the build has no way to call the API', async () => {
    await render(<InsightsScreen call={null} />);
    expect(await screen.findByTestId('insights-error')).toHaveTextContent(new RegExp('signed out'));
  });

  it('dismisses one card with one call and confirms it', async () => {
    const call = scripted(ok(response([card('a')])), ok(true));
    await render(<InsightsScreen call={call} />);
    await fireEvent.press(await screen.findByTestId('insights-dismiss-0'));
    expect(await screen.findByTestId('insights-notice')).toHaveTextContent(new RegExp('Dismissed'));
    await waitFor(() => {
      expect(screen.queryByTestId('insights-card-0')).toBeNull();
    });
    expect(call.calls).toBe(2);
  });

  it('keeps the card and says why when the dismiss fails', async () => {
    await render(<InsightsScreen call={scripted(ok(response([card('a')])), fail('not_found'))} />);
    await fireEvent.press(await screen.findByTestId('insights-dismiss-0'));
    expect(await screen.findByTestId('insights-error')).toHaveTextContent(
      new RegExp('already handled'),
    );
  });
});
