/**
 * T-919: review an application on the phone, over the shared app-client review rules.
 * TODO(T-919): screenshots at 390 wide (light, dark, 200% text) and the Maestro flow come once
 * #647's T-908 harness is on main.
 */
import { screen, userEvent, waitFor } from '@testing-library/react-native';
import {
  FIRST_COVER_NOTE,
  NO_COVER_PLACE_NOTE,
  PLACEMENT_REASONS_HEADING,
  REVIEW_DONE_TEXT,
} from '@autopilot/app-client/review';
import { clientKeyOf } from './copy';
import { APPROVED, BASE, ok, review, rig } from './testing/rig';

describe('review screen (T-919)', () => {
  it('shows the requirements, the resume, the answers and never an S3 value', async () => {
    await rig({ [`GET ${BASE}`]: ok(review()) });
    expect(await screen.findByText('Backend Engineer at Example Co')).toBeOnTheScreen();
    expect(screen.getByText('Covered')).toBeOnTheScreen();
    expect(screen.getByText('Not covered')).toBeOnTheScreen();
    expect(
      screen.getByText('Moved the orders database to PostgreSQL with no downtime.'),
    ).toBeOnTheScreen();
    expect(screen.getByText('Are you authorized to work in the US?')).toBeOnTheScreen();
    expect(screen.queryByText(/SECRET/u)).toBeNull();
  });

  it('says why the application is with the person, one sentence a reason (T-956)', async () => {
    await rig({
      [`GET ${BASE}`]: ok(review({ placementReasons: ['terms_need_person', 'system_not_open'] })),
    });
    expect(await screen.findByText(PLACEMENT_REASONS_HEADING)).toBeOnTheScreen();
    expect(screen.getByText('This site’s terms need you to send it yourself.')).toBeOnTheScreen();
    expect(screen.getByText('Automatic sending is not open for this site yet.')).toBeOnTheScreen();
    expect(screen.queryByText(/terms_need_person/u)).toBeNull();
  });

  it('shows no such section when nothing was stored', async () => {
    await rig({ [`GET ${BASE}`]: ok(review()) });
    await screen.findByText('Backend Engineer at Example Co');
    expect(screen.queryByText(PLACEMENT_REASONS_HEADING)).toBeNull();
  });

  it('answers a missing application with the not-found page', async () => {
    await rig({
      [`GET ${BASE}`]: {
        status: 404,
        body: { error: { code: 'not_found', message: 'x', traceId: 'f'.repeat(32) } },
      },
    });
    expect(await screen.findByText('Page not found')).toBeOnTheScreen();
  });
});

describe('cover letter and skip (T-919)', () => {
  it('T-745 AC 1: one press on Approve approves the first cover letter too, and says so beforehand', async () => {
    const pending = review({
      coverLetter: {
        text: 'I moved the orders database at Acme.',
        factIds: ['fact-1'],
        firstApprovalPending: true,
      },
    });
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(pending),
      [`POST ${BASE}/approve`]: APPROVED,
    });
    expect(await screen.findByText(FIRST_COVER_NOTE)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: 'Approve this cover letter' })).toBeNull();
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(calls.some((c) => c.key === `POST ${BASE}/approve`)).toBe(true);
    });
    expect(calls.find((c) => c.key === `POST ${BASE}/approve`)?.body).toMatchObject({
      approveCoverTemplate: true,
    });
    expect(calls.some((c) => c.key === `POST ${BASE}/approve-cover`)).toBe(false);
  });

  it('T-745: a letter that is already approved sends no template flag', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(
        review({
          coverLetter: { text: 'Letter.', factIds: ['fact-1'], firstApprovalPending: false },
        }),
      ),
      [`POST ${BASE}/approve`]: APPROVED,
    });
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(calls.some((c) => c.key === `POST ${BASE}/approve`)).toBe(true);
    });
    expect(calls.find((c) => c.key === `POST ${BASE}/approve`)?.body).not.toHaveProperty(
      'approveCoverTemplate',
    );
  });

  it('skips with the fixed reason', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(review()),
      [`POST ${BASE}/skip`]: ok({ state: 'skipped' }),
    });
    await userEvent.press(await screen.findByRole('button', { name: 'Skip' }));
    expect(await screen.findByText(REVIEW_DONE_TEXT.skip)).toBeOnTheScreen();
    expect(calls.find((c) => c.key === `POST ${BASE}/skip`)?.body).toMatchObject({
      reason: 'skip_other',
    });
  });
});

describe('nothing submits (T-919 AC 3)', () => {
  it('every control on the screen reaches only the review routes', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(
        review({
          coverLetter: { text: 'Letter.', factIds: ['fact-1'], firstApprovalPending: true },
        }),
      ),
      [`POST ${BASE}/approve`]: APPROVED,
      [`POST ${BASE}/skip`]: ok({ state: 'skipped' }),
    });
    await screen.findByRole('button', { name: 'Skip' });
    for (const name of ['Approve', 'Skip'])
      await userEvent.press(screen.getByRole('button', { name }));
    await waitFor(() => {
      expect(calls.some((c) => c.key === `POST ${BASE}/skip`)).toBe(true);
    });
    const allowed = new Set([
      `GET ${BASE}`,
      `PUT ${BASE}/draft`,
      `POST ${BASE}/approve`,
      `POST ${BASE}/skip`,
    ]);
    for (const c of calls) expect(allowed.has(c.key)).toBe(true);
    expect(calls.some((c) => /submit|fill|extension/u.test(c.key))).toBe(false);
  });
});

describe('source facts for screen readers (T-919 AC 4)', () => {
  it('opens on a tap from a named button that reports its state, and each fact is its own text', async () => {
    await rig({ [`GET ${BASE}`]: ok(review()) });
    const toggle = await screen.findByRole('button', { name: 'Source facts (1)' });
    expect(toggle.props.accessibilityState).toMatchObject({ expanded: false });
    expect(
      screen.queryByText('Migrated the orders database to PostgreSQL with no downtime.'),
    ).toBeNull();
    await userEvent.press(toggle);
    expect(
      screen.getByRole('button', { name: 'Source facts (1)' }).props.accessibilityState,
    ).toMatchObject({
      expanded: true,
    });
    const fact = screen.getByText('Migrated the orders database to PostgreSQL with no downtime.');
    expect(fact).toBeOnTheScreen();
  });
});

describe('client key (T-919)', () => {
  it('is a version 4 UUID made from the data layer key', () => {
    expect(clientKeyOf('0123456789abcdef0123456789abcdef')).toBe(
      '01234567-89ab-4def-8123-456789abcdef',
    );
  });
});

describe('no place for a cover letter (T-982)', () => {
  it('T-982 AC 5: says why there is no letter, and Approve still works', async () => {
    const { calls } = await rig({
      [`GET ${BASE}`]: ok(review({ coverLetter: null, noCoverPlace: true })),
      [`POST ${BASE}/approve`]: APPROVED,
    });
    expect(await screen.findByText(NO_COVER_PLACE_NOTE)).toBeOnTheScreen();
    await userEvent.press(await screen.findByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      expect(calls.some((c) => c.key === `POST ${BASE}/approve`)).toBe(true);
    });
  });
});
