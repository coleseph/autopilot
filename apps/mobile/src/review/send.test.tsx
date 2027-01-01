// T-1011 part 2 on the phone: Send is shown only where the server offers it, a statement is never
// ticked for the person, one tap sends exactly what was ticked, and a refusal sends nothing.
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import { HANDOFF_PHONE, SEND_OUTCOME_TEXT, SEND_TEXT } from '@autopilot/app-client/review';
import { BASE, NO_SEND, SEND, conflict, ok, review, rig } from './testing/rig';

const STATEMENT = {
  key: 'a'.repeat(64),
  text: 'I certify that the information in this application is true and complete.',
  options: [],
  hash: 'b'.repeat(64),
};
const OFFER = {
  offered: true,
  refusal: null,
  draftVersion: 3,
  statements: [STATEMENT],
  viewHash: 'c'.repeat(64),
  press: null,
};
const PRESSED = {
  ...NO_SEND,
  press: { status: 'pending', pressedAt: '2026-12-31T10:00:00.000Z' },
};
const DONE = ok({ state: 'approved', pressedAt: '2026-12-31T10:00:00.000Z' });
const box = () => screen.findByRole('checkbox', { name: SEND_TEXT.agree });
const sendButton = () => screen.getByRole('button', { name: SEND_TEXT.button });
const presses = <C extends { key: string }>(calls: C[]) =>
  calls.filter((c) => c.key === `POST ${SEND}`);

describe('Send on the phone review screen (T-1011)', () => {
  it('shows no Send section where the server does not offer it', async () => {
    const { offerReads } = await rig({ [`GET ${BASE}`]: ok(review()) });
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeOnTheScreen();
    expect(offerReads.n).toBe(1);
    expect(screen.queryByText(SEND_TEXT.heading)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: SEND_TEXT.button })).toBeNull();
  });

  it('shows no Send section when the offer cannot be read, and the review still works', async () => {
    await rig({ [`GET ${BASE}`]: ok(review()), [`GET ${SEND}`]: { status: 500, body: {} } });
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.queryByText(SEND_TEXT.heading)).toBeNull();
  });

  it('T-1011 AC 4: the statement is shown word for word, not ticked, and Send is off until the person ticks it', async () => {
    const { calls } = await rig({ [`GET ${BASE}`]: ok(review()), [`GET ${SEND}`]: ok(OFFER) });
    expect(await screen.findByText(STATEMENT.text)).toBeOnTheScreen();
    expect(await box()).not.toBeChecked();
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText(SEND_TEXT.needAgreement)).toBeOnTheScreen();
    await userEvent.press(sendButton());
    expect(presses(calls)).toEqual([]);
    // The older way is still there.
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
  });

  it('one tap sends the page the person saw and exactly the statement they ticked', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: [ok(review()), ok(review({ state: 'approved' }))],
      [`GET ${SEND}`]: [ok(OFFER), ok(PRESSED)],
      [`POST ${SEND}`]: DONE,
    });
    await userEvent.press(await box());
    expect(await box()).toBeChecked();
    await userEvent.press(sendButton());
    expect(await screen.findByText(SEND_TEXT.pressed)).toBeOnTheScreen();
    const sent = presses(calls);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({
      draftVersion: 3,
      viewHash: OFFER.viewHash,
      statements: [{ key: STATEMENT.key, hash: STATEMENT.hash, agreed: true }],
    });
    // It is being sent for the person: the phone does not send them to a computer.
    expect(screen.queryByText(HANDOFF_PHONE)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });
});

describe('a Send press that does not go through (T-1011)', () => {
  it('when the page changed, nothing is sent again and the new statement starts unticked', async () => {
    const changed = {
      ...OFFER,
      viewHash: 'd'.repeat(64),
      statements: [{ ...STATEMENT, text: 'I certify this and agree to a background check.' }],
    };
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(review()),
      [`GET ${SEND}`]: [ok(OFFER), ok(changed)],
      [`POST ${SEND}`]: conflict('view_changed', 'viewHash'),
    });
    await userEvent.press(await box());
    await userEvent.press(sendButton());
    expect(await screen.findByText(SEND_OUTCOME_TEXT.view_changed)).toBeOnTheScreen();
    expect(await screen.findByText(changed.statements[0]?.text ?? '')).toBeOnTheScreen();
    await waitFor(async () => {
      expect(await box()).not.toBeChecked();
    });
    expect(sendButton()).toBeDisabled();
    expect(presses(calls)).toHaveLength(1);
  });
});

describe('Send on the phone review screen, what goes wrong (T-1011)', () => {
  it('a press that got no response is not sent again by itself and does not say nothing was sent', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(review()),
      [`GET ${SEND}`]: ok(OFFER),
      [`POST ${SEND}`]: 'no_response',
    });
    await userEvent.press(await box());
    await userEvent.press(sendButton());
    expect(await screen.findByText(SEND_OUTCOME_TEXT.unconfirmed)).toBeOnTheScreen();
    expect(screen.queryByText(SEND_OUTCOME_TEXT.unavailable)).toBeNull();
    expect(presses(calls)).toHaveLength(1);
  });

  it('keeps Send off while the review itself is not ready', async () => {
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
      [`GET ${SEND}`]: ok(OFFER),
    });
    await userEvent.press(await box());
    expect(sendButton()).toBeDisabled();
    expect(screen.getByText(SEND_TEXT.notReady)).toBeOnTheScreen();
  });
  it('T-1011 (T-998 AC 9): a job at an excluded employer shows why there is no Send, and no button', async () => {
    await rig({
      [`GET ${BASE}`]: ok(review()),
      [`GET ${SEND}`]: ok({ ...NO_SEND, refusal: 'employer_confirm_needed' }),
    });
    expect(await screen.findByText(SEND_OUTCOME_TEXT.employer_confirm_needed)).toBeOnTheScreen();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: SEND_TEXT.button })).toBeNull();
  });
});
