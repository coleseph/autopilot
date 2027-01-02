/**
 * T-1011 part 2 on web: the review page shows the Send section only where the server offers it,
 * with each statement word for word and an empty box; the action sends only what the person ticked
 * and refuses a page that is no longer the current one.
 */
import { SEND_OUTCOME_TEXT, SEND_TEXT } from '@autopilot/app-client/review';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../../lib/session.js', () => ({
  getSession: () => Promise.resolve({ aiAllowed: true }),
  requireSession: () => Promise.resolve({ aiAllowed: true }),
}));
vi.mock('../../../review/source.js', async () => {
  const { createFixtureReviewSource } = await import('../../../review/fixture.js');
  const source = createFixtureReviewSource();
  return {
    ReviewUnavailableError: class ReviewUnavailableError extends Error {},
    getReviewSource: () => source,
  };
});

const { default: ReviewPage } = await import('./[applicationId]/page.js');
const { sendAction } = await import('./[applicationId]/actions.js');
const { getReviewSource } = await import('../../../review/source.js');
const { FIXTURE_APPLICATION_ID, FIXTURE_IN_APP_ID, FIXTURE_SEND_ID, FIXTURE_SEND_VIEW } =
  await import('../../../review/fixture.js');

const html = async (applicationId: string) =>
  renderToStaticMarkup(await ReviewPage({ params: Promise.resolve({ applicationId }) }));
const STATEMENT = FIXTURE_SEND_VIEW.statements[0] ?? { key: '', text: '', hash: '', options: [] };
const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields))
    for (const one of Array.isArray(v) ? v : [v]) f.append(k, one);
  return f;
};
const pressed = (over: Record<string, string | string[]> = {}) =>
  sendAction(
    { ok: true, message: '' },
    form({
      applicationId: FIXTURE_SEND_ID,
      clientKey: '018f0000-0000-7000-8000-0000000000b2',
      draftVersion: '1',
      viewHash: FIXTURE_SEND_VIEW.viewHash ?? '',
      agree: [STATEMENT.key],
      ...over,
    }),
  );
const decisions = () => (getReviewSource() as unknown as { decisions: string[] }).decisions;

describe('Send on the web review page (T-1011)', () => {
  it('shows no Send section where the server does not offer it', async () => {
    const page = await html(FIXTURE_APPLICATION_ID);
    expect(page).not.toContain(SEND_TEXT.heading);
    expect(page).not.toContain('name="agree"');
    expect(page).toContain('Approve and open in extension');
  });

  it('T-969: a job in the app shows its own Send and never asks for this one', async () => {
    const offer = vi.spyOn(getReviewSource(), 'sendOffer');
    const page = await html(FIXTURE_IN_APP_ID);
    expect(offer).not.toHaveBeenCalled();
    offer.mockRestore();
    expect(page).not.toContain(SEND_TEXT.heading);
    expect(page).not.toContain('Approve and open in extension');
    expect(page.match(/>Send</gu)).toHaveLength(1);
  });

  it('T-1011 AC 4: the statement is shown word for word with a box that is not ticked', async () => {
    const page = await html(FIXTURE_SEND_ID);
    expect(page).toContain(SEND_TEXT.heading);
    expect(page).toContain(STATEMENT.text);
    const box = /<input[^>]*name="agree"[^>]*>/u.exec(page)?.[0] ?? '';
    expect(box).toContain(`value="${STATEMENT.key}"`);
    expect(box).toContain('required');
    expect(box).not.toContain('checked');
    expect(page).toContain(`name="viewHash" value="${FIXTURE_SEND_VIEW.viewHash ?? ''}"`);
    // The older way stays on the page: nobody is made to use Send.
    expect(page).toContain('Approve and open in extension');
  });

  it('sends nothing without the person’s tick, for another page, or for a key that is not on it', async () => {
    expect(await pressed({ agree: [] })).toEqual({ ok: false, summary: [SEND_TEXT.needAgreement] });
    expect(await pressed({ agree: ['e'.repeat(64)] })).toEqual({
      ok: false,
      summary: [SEND_TEXT.needAgreement],
    });
    expect(await pressed({ viewHash: 'd'.repeat(64) })).toEqual({
      ok: false,
      summary: [SEND_OUTCOME_TEXT.view_changed],
    });
    expect(await pressed({ draftVersion: '2' })).toEqual({
      ok: false,
      summary: [SEND_OUTCOME_TEXT.view_changed],
    });
    // An application where Send is not offered is refused whatever the form says.
    expect(await pressed({ applicationId: FIXTURE_APPLICATION_ID })).toEqual({
      ok: false,
      summary: [SEND_OUTCOME_TEXT.not_offered],
    });
    expect(decisions().filter((d) => d.startsWith('send:'))).toEqual([]);
  });
});

describe('Send on the web review page, what goes wrong (T-1011)', () => {
  it('T-1011: a press with no usable answer says it could not confirm, never that nothing was sent', async () => {
    const source = getReviewSource();
    const spy = vi.spyOn(source, 'send').mockResolvedValueOnce({ ok: false, kind: 'unconfirmed' });
    const out = await pressed();
    spy.mockRestore();
    expect(out).toEqual({ ok: false, summary: [SEND_OUTCOME_TEXT.unconfirmed] });
    expect(SEND_OUTCOME_TEXT.unconfirmed).not.toContain('Nothing was sent');
  });

  it('T-1011 (T-998 AC 9): a job at an excluded employer shows why there is no Send, not a button', async () => {
    const source = getReviewSource();
    const spy = vi.spyOn(source, 'sendOffer').mockResolvedValueOnce({
      ...FIXTURE_SEND_VIEW,
      offered: false,
      refusal: 'employer_confirm_needed',
      statements: [],
      viewHash: null,
    });
    const page = await html(FIXTURE_SEND_ID);
    spy.mockRestore();
    expect(page).toContain(SEND_OUTCOME_TEXT.employer_confirm_needed);
    expect(page).not.toContain('name="agree"');
  });
});

describe('Send on the web review page, the press itself (T-1011)', () => {
  it('one press sends exactly the ticked statement, and the page then says it was pressed', async () => {
    expect(await pressed()).toEqual({ ok: true, message: SEND_TEXT.done });
    expect(decisions()).toContain(`send:${FIXTURE_SEND_ID}:${STATEMENT.key}`);
    const page = await html(FIXTURE_SEND_ID);
    expect(page).toContain(SEND_TEXT.pressed);
    expect(page).not.toContain('name="agree"');
    // A second press finds nothing to send.
    expect(await pressed()).toEqual({ ok: false, summary: [SEND_OUTCOME_TEXT.not_offered] });
  });
});
