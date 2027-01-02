// T-969 part 4c: sending to an employer in the app from the phone, one press on what was on screen.
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import {
  EMPLOYER_CONFIRM_SEND_LABEL,
  SEND_CLOSED,
  SEND_MOVED_ON,
  SEND_UNKNOWN,
  SEND_TEXT,
  SENT,
} from '@autopilot/app-client/review';
import { UNKNOWN_OUTCOME } from '../data';
import { SEND_CHANGED_PHONE } from './copy';
import { BASE, SEND as PRESS_SEND, conflict, ok, review, rig } from './testing/rig';

const FORM = '01a2aca6-545a-74db-862b-0000000000f1';
const NEWER = '01a2aca6-545a-74db-862b-0000000000f2';
const CERTIFY = 'I certify that everything in this application is true and complete.';
const SEND = `POST ${BASE}/send`;
const SENT_ANSWER = ok({ state: 'submitted', sentAt: '2026-12-31T10:00:00.000Z' });
const inApp = (over: Record<string, unknown> = {}, rest: Record<string, unknown> = {}) =>
  review({
    inApp: {
      formVersionId: FORM,
      takingApplications: true,
      certifications: [CERTIFY],
      ...over,
    },
    ...rest,
  });
const pressSend = async () => userEvent.press(await screen.findByRole('button', { name: 'Send' }));

describe('Send in the app (T-969)', () => {
  it('shows what is certified in full, sends once, and says it went out', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: [ok(inApp()), ok(inApp({}, { state: 'submitted' }))],
      [SEND]: SENT_ANSWER,
    });
    expect(await screen.findByText(CERTIFY)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    await pressSend();
    expect(await screen.findByText(SEND_MOVED_ON)).toBeOnTheScreen();
    expect(screen.getByText(SENT)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Send' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull();
    const sent = calls.filter((c) => c.key === SEND);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toMatchObject({ draftVersion: 3, formVersionId: FORM });
  });

  it('shows one Send only, whatever the other way of sending offers (T-1011)', async () => {
    const offer = {
      offered: true,
      refusal: null,
      draftVersion: 3,
      statements: [],
      viewHash: 'c'.repeat(64),
      press: null,
    };
    await rig({ [`GET ${BASE}`]: ok(inApp()), [`GET ${PRESS_SEND}`]: ok(offer) });
    expect(await screen.findAllByRole('button', { name: /^Send/u })).toHaveLength(1);
    expect(screen.queryByText(SEND_TEXT.heading)).toBeNull();
  });

  it('when the form changed, shows the new one and names it only after another press', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: [ok(inApp()), ok(inApp({ formVersionId: NEWER }))],
      [SEND]: [conflict('form_changed', 'send'), SENT_ANSWER],
    });
    await pressSend();
    expect(await screen.findByText(SEND_CHANGED_PHONE.form_changed)).toBeOnTheScreen();
    const forms = () => calls.filter((c) => c.key === SEND).map((c) => c.body?.formVersionId);
    expect(forms()).toEqual([FORM]);
    await pressSend();
    await waitFor(() => {
      expect(forms()).toEqual([FORM, NEWER]);
    });
  });
});

describe('Send in the app (T-969): what stands in its way', () => {
  it('T-998 AC 9: to the excluded employer it sends only after the confirmation', async () => {
    const { calls } = await rig({
      // The answer about the employer came after the screen was loaded: the refusal loads the warning.
      [`GET ${BASE}`]: [ok(inApp()), ok(inApp({}, { atExcludedEmployer: true }))],
      [SEND]: [conflict('employer_confirm_needed', 'employer'), SENT_ANSWER],
    });
    await pressSend();
    expect(await screen.findByText(/You can still send it yourself/u)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await userEvent.press(screen.getByRole('checkbox', { name: EMPLOYER_CONFIRM_SEND_LABEL }));
    await pressSend();
    await waitFor(() => {
      const sent = calls.filter((c) => c.key === SEND).map((c) => c.body?.confirmEmployer);
      expect(sent).toEqual([undefined, true]);
    });
  });

  it('words a refusal as web does', async () => {
    await rig({ [`GET ${BASE}`]: ok(inApp()), [SEND]: conflict('job_not_listed', 'send') });
    await pressSend();
    expect(
      await screen.findByText('This job is not taking applications any more. Nothing was sent.'),
    ).toBeOnTheScreen();
  });

  it('never says that nothing was sent when the answer was lost or broken', async () => {
    const broken = {
      status: 500,
      body: { error: { code: 'internal', message: 'x', traceId: 'f'.repeat(32) } },
    };
    await rig({ [`GET ${BASE}`]: ok(inApp()), [SEND]: [broken, 'no_response'] });
    await pressSend();
    expect(await screen.findByText(SEND_UNKNOWN)).toBeOnTheScreen();
    await pressSend();
    expect(await screen.findByText(UNKNOWN_OUTCOME)).toBeOnTheScreen();
    expect(screen.queryByText(/Nothing was/u)).toBeNull();
  });

  it('keeps Send off when the job takes no applications', async () => {
    await rig({ [`GET ${BASE}`]: ok(inApp({ takingApplications: false, certifications: [] })) });
    expect(await screen.findByText(SEND_CLOSED)).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});
