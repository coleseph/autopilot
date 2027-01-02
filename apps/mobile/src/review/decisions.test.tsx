// T-919 decisions: approve names the version on screen, refusals use web's words, writes never retry.
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import {
  EMPLOYER_CONFIRM_LABEL,
  HANDOFF_PHONE,
  REVIEW_DONE_TEXT,
  UNSAVED_EDIT_SHEET_WARNING,
  refusalText,
} from '@autopilot/app-client/review';
import { UNKNOWN_OUTCOME } from '../data';
import { DRAFT_CHANGED_PHONE } from './copy';
import { APPROVED, BASE, conflict, ok, review, rig } from './testing/rig';

describe('a second address (T-1014)', () => {
  it('names the second address the approval covers', async () => {
    await rig({ [`GET ${BASE}`]: [ok(review({ secondAddress: 'jane@example.test' }))] });
    expect(await screen.findByText(/use your own address, jane@example\.test/u)).toBeOnTheScreen();
  });
});

describe('approve (T-919 AC 1)', () => {
  it('sends the draft version that was on screen, then says where to submit', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: [ok(review()), ok(review({ state: 'approved' }))],
      [`POST ${BASE}/approve`]: APPROVED,
    });
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(HANDOFF_PHONE)).toBeOnTheScreen();
    const sent = calls.find((c) => c.key === `POST ${BASE}/approve`);
    expect(sent?.body).toMatchObject({ draftVersion: 3 });
    expect(String(sent?.body?.clientKey)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
  });

  it('T-998 AC 9: a job at the excluded employer shows the warning and approves only after the confirmation', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: [
        ok(review({ atExcludedEmployer: true })),
        ok(review({ atExcludedEmployer: true, state: 'approved' })),
      ],
      [`POST ${BASE}/approve`]: APPROVED,
    });
    expect(await screen.findByText(/may be your current employer/u)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeDisabled();
    await userEvent.press(screen.getByRole('checkbox', { name: EMPLOYER_CONFIRM_LABEL }));
    await userEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(HANDOFF_PHONE)).toBeOnTheScreen();
    const sent = calls.find((c) => c.key === `POST ${BASE}/approve`);
    expect(sent?.body).toMatchObject({ draftVersion: 3, confirmEmployer: true });
  });

  it('when the draft changed, shows the new version and asks again with its version', async () => {
    const newer = review({
      draftVersion: 4,
      resume: {
        ...review().resume,
        sections: [
          {
            ...review().resume.sections[0],
            bullets: [{ text: 'Moved the orders database to PostgreSQL.', factIds: ['fact-1'] }],
          },
        ],
      },
    });
    const { calls } = await rig({
      [`GET ${BASE}`]: [ok(review()), ok(newer)],
      [`POST ${BASE}/approve`]: [conflict('draft_changed', 'draftVersion'), APPROVED],
    });
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(DRAFT_CHANGED_PHONE)).toBeOnTheScreen();
    expect(await screen.findByText('Moved the orders database to PostgreSQL.')).toBeOnTheScreen();
    // Nothing is approved on its own: the person taps again, and the new version is named.
    expect(calls.filter((c) => c.key === `POST ${BASE}/approve`)).toHaveLength(1);
    await userEvent.press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(
        calls.filter((c) => c.key === `POST ${BASE}/approve`).map((c) => c.body?.draftVersion),
      ).toEqual([3, 4]);
    });
  });
});

describe('decision writes (T-919 AC 1)', () => {
  it('keeps approve off while something needs the user', async () => {
    await rig({
      [`GET ${BASE}`]: ok(
        review({
          answers: [
            {
              fieldLabel: 'Why us?',
              source: 'needs_you',
              value: null,
              sensitive: false,
              factIds: [],
            },
          ],
        }),
      ),
    });
    const button = await screen.findByRole('button', { name: 'Approve' });
    expect(button).toBeDisabled();
    expect(screen.getByText('Answer the questions marked "Needs you" first.')).toBeOnTheScreen();
  });

  it('never retries a write with no response, keeps its key for the next tap and says it may have gone through', async () => {
    const { calls, client } = await rig({
      [`GET ${BASE}`]: ok(review()),
      [`POST ${BASE}/approve`]: ['no_response', APPROVED],
    });
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByText(UNKNOWN_OUTCOME)).toBeOnTheScreen();
    expect(screen.queryByText(/Nothing was changed/u)).toBeNull();
    const approves = () => calls.filter((c) => c.key === `POST ${BASE}/approve`);
    expect(approves()).toHaveLength(1);
    // The app is offline now, so a tap is not even sent; once a read gets an answer it is.
    await userEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(approves()).toHaveLength(1);
    client.markResponded();
    await userEvent.press(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(approves()).toHaveLength(2);
    });
    expect(approves()[1]?.body?.clientKey).toBe(approves()[0]?.body?.clientKey);
  });
});

describe('refusals in web words (T-919 AC 2)', () => {
  it("words other refusals as web does, and an answered failure as 'nothing was changed'", async () => {
    await rig({
      [`GET ${BASE}`]: ok(review()),
      [`POST ${BASE}/approve`]: [
        conflict('needs_you_open', 'item-1'),
        {
          status: 503,
          body: { error: { code: 'unavailable', message: 'x', traceId: 'f'.repeat(32) } },
        },
      ],
    });
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText('Answer the 1 question marked "Needs you" first.'),
    ).toBeOnTheScreen();
    await userEvent.press(screen.getByRole('button', { name: 'Approve' }));
    expect(
      await screen.findByText('Review is not available right now. Nothing was changed.'),
    ).toBeOnTheScreen();
  });
});

describe('edit a line (T-919 AC 2)', () => {
  const PATH = 'sections[0].bullets[0]';

  async function editTo(text: string) {
    await userEvent.press(await screen.findByRole('button', { name: 'Edit this line' }));
    const box = screen.getByLabelText('Text');
    await userEvent.clear(box);
    await userEvent.type(box, text);
    await userEvent.press(screen.getByRole('button', { name: 'Check and save' }));
  }

  it("shows web's message when the API's provenance validator refuses the edit", async () => {
    const refused = {
      status: 400,
      body: {
        error: {
          code: 'invalid_request',
          message: 'x',
          traceId: 'f'.repeat(32),
          details: [{ path: PATH, code: 'unsupported_claim' }],
        },
      },
    };
    const { calls } = await rig({ [`GET ${BASE}`]: ok(review()), [`PUT ${BASE}/draft`]: refused });
    await editTo('Moved the orders database to PostgreSQL without downtime.');
    const web = refusalText({
      ok: false,
      kind: 'edit_refused',
      issues: [{ path: PATH, code: 'unsupported_claim' }],
    });
    expect((await screen.findAllByText(web ?? '')).length).toBeGreaterThan(0);
    expect(calls.find((c) => c.key === `PUT ${BASE}/draft`)?.body).toMatchObject({
      baseVersion: 3,
    });
  });

  it('refuses an invented number on the phone, before anything is sent', async () => {
    const { calls } = await rig({ [`GET ${BASE}`]: ok(review()) });
    await editTo('Moved the orders database to PostgreSQL and cut cost by 73%.');
    expect(
      await screen.findByText(
        'That edit was not saved. A line must stay backed by your own facts.',
      ),
    ).toBeOnTheScreen();
    expect(calls.map((c) => c.key)).toEqual([`GET ${BASE}`]);
  });

  it('saves an edit that stays backed and reloads the review', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(review()),
      [`PUT ${BASE}/draft`]: ok({ version: 4, state: 'awaiting_review' }),
    });
    await editTo('Moved the orders database to PostgreSQL without downtime.');
    expect((await screen.findAllByText(REVIEW_DONE_TEXT.edit)).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(calls.filter((c) => c.key === `GET ${BASE}`)).toHaveLength(2);
    });
  });
});

describe('unsaved edit on the phone (T-745 part 2)', () => {
  it('closing a changed, unsaved line warns once, then drops the change', async () => {
    await rig({ [`GET ${BASE}`]: ok(review()) });
    await userEvent.press(await screen.findByRole('button', { name: 'Edit this line' }));
    await userEvent.type(screen.getByLabelText('Text'), ' and more');
    await userEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByText(UNSAVED_EDIT_SHEET_WARNING)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Check and save' })).toBeOnTheScreen();
    await userEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('button', { name: 'Check and save' })).toBeNull();
  });

  it('closing an untouched line asks nothing', async () => {
    await rig({ [`GET ${BASE}`]: ok(review()) });
    await userEvent.press(await screen.findByRole('button', { name: 'Edit this line' }));
    await userEvent.press(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(UNSAVED_EDIT_SHEET_WARNING)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Check and save' })).toBeNull();
  });
});
