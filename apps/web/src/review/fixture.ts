/** In-memory review source for browser tests. Registered only under the test-session flag. */
import { OK } from './source-types.js';
import type { ReviewSource } from './source.js';
import type { ReviewData } from './view.js';
import type { SendView } from '@autopilot/app-client/review';

export const FIXTURE_APPLICATION_ID = '11111111-1111-4111-8111-111111111111';
export const FIXTURE_NEEDS_YOU_ID = '22222222-2222-4222-8222-222222222222';
export const FIXTURE_FIRST_COVER_ID = '33333333-3333-4333-8333-333333333333';
/** A job an employer wrote in the app (T-969): Send in place of Approve. */
export const FIXTURE_IN_APP_ID = '77777777-7777-4777-8777-777777777777';
export const FIXTURE_IN_APP_CLOSED_ID = '99999999-9999-4999-8999-999999999999';
/** The same at the employer the person excluded (T-998 AC 9). */
export const FIXTURE_IN_APP_EXCLUDED_ID = '88888888-8888-4888-8888-888888888888';
export const FIXTURE_CERTIFICATION =
  'I certify that everything in this application is true and complete.';

const inApp = (id: string, takingApplications: boolean): ReviewData => ({
  ...base(id, false),
  state: 'awaiting_review',
  draftVersion: 1,
  inApp: {
    formVersionId: '66666666-6666-4666-8666-666666666666',
    takingApplications,
    certifications: [FIXTURE_CERTIFICATION],
  },
});
/** T-998 AC 9: a job at the employer the person excluded. */
export const FIXTURE_EXCLUDED_EMPLOYER_ID = '44444444-4444-4444-8444-444444444444';

function base(id: string, needsYou: boolean): ReviewData {
  return {
    applicationId: id,
    posting: {
      title: 'Backend Engineer',
      company: 'Example Co',
      requirements: ['PostgreSQL', 'on-call', 'Kubernetes'],
    },
    resume: {
      summary: null,
      sections: [
        {
          roleId: 'role-1',
          header: {
            title: 'Software Engineer',
            employer: 'Acme',
            startDate: '2021-03-01',
            endDate: null,
            isCurrent: true,
          },
          bullets: [
            {
              text: 'Moved the orders database to PostgreSQL with no downtime.',
              factIds: ['fact-1'],
            },
            { text: 'Joined the on-call rotation for the payments service.', factIds: ['fact-2'] },
          ],
        },
      ],
      skills: ['PostgreSQL'],
    },
    context: {
      facts: [
        {
          id: 'fact-1',
          itemId: 'role-1',
          text: 'Migrated the orders database to PostgreSQL with no downtime.',
          tools: ['PostgreSQL'],
        },
        {
          id: 'fact-2',
          itemId: 'role-1',
          text: 'Part of the on-call rotation for the payments service.',
        },
      ],
      roles: [
        {
          id: 'role-1',
          title: 'Software Engineer',
          employer: 'Acme',
          startDate: '2021-03-01',
          endDate: null,
          isCurrent: true,
        },
      ],
      userSkills: ['PostgreSQL'],
      postingTerms: ['PostgreSQL', 'on-call', 'Kubernetes'],
      bannedPhrases: ['rockstar'],
    },
    answers: [
      {
        fieldLabel: 'Are you authorized to work in the US?',
        source: 'bank',
        value: 'Yes',
        sensitive: false,
        factIds: [],
      },
      {
        fieldLabel: 'Veteran status',
        source: 'bank',
        value: 'SECRET-VALUE-NEVER-SHOWN',
        sensitive: true,
        factIds: [],
      },
      needsYou
        ? {
            fieldLabel: 'Describe a time you disagreed with a PM',
            source: 'needs_you',
            value: null,
            sensitive: false,
            factIds: [],
          }
        : {
            fieldLabel: 'Why do you want to work here?',
            source: 'composed',
            value: 'Your platform work matches what I did at Acme.',
            sensitive: false,
            factIds: ['fact-1'],
          },
    ],
  };
}

const RESUME_MIME = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
} as const;

type ResumeResult = Awaited<ReturnType<ReviewSource['resumeFile']>>;

async function fixtureResumeFile(
  store: ReadonlyMap<string, ReviewData>,
  id: string,
  format: keyof typeof RESUME_MIME,
): Promise<ResumeResult> {
  // The two other fixture applications stand in for the API's refusals.
  if (id === FIXTURE_NEEDS_YOU_ID) return { ok: false, kind: 'render_refused' };
  if (id === FIXTURE_FIRST_COVER_ID) return { ok: false, kind: 'busy' };
  if (!store.has(id)) return { ok: false, kind: 'not_found' };
  const bytes = new TextEncoder().encode(`fixture ${format} resume for ${id}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return {
    ok: true,
    file: {
      filename: `resume.${format}`,
      mimeType: RESUME_MIME[format],
      sha256: Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join(''),
      size: bytes.length,
      contentBase64: btoa(String.fromCharCode(...bytes)),
    },
  };
}

type ApproveResult = Awaited<ReturnType<ReviewSource['approve']>>;

/** The fixture's approve: a job at the excluded employer needs the confirmation (T-998 AC 9). */
function approveFixture(
  store: Map<string, ReviewData>,
  decisions: string[],
  id: string,
  withCover: boolean,
  confirmed: boolean,
): Promise<ApproveResult> {
  const data = store.get(id);
  if (data?.atExcludedEmployer === true && !confirmed) {
    decisions.push(`approve-refused:${id}`);
    return Promise.resolve({ ok: false, kind: 'employer_confirm_needed' });
  }
  decisions.push(withCover ? `approve+cover:${id}` : `approve:${id}`);
  if (data) {
    const letter =
      withCover && data.coverLetter
        ? { coverLetter: { ...data.coverLetter, firstApprovalPending: false } }
        : {};
    store.set(id, { ...data, ...letter, state: 'approved' });
  }
  return Promise.resolve(OK);
}

/** T-1011: the application the fixture offers Send on, and the screen it shows. */
export const FIXTURE_SEND_ID = '55555555-5555-4555-8555-555555555555';
export const FIXTURE_SEND_VIEW: SendView = {
  offered: true,
  refusal: null,
  draftVersion: 1,
  statements: [
    {
      key: 'a'.repeat(64),
      text: 'I certify that the information in this application is true and complete.',
      options: [],
      hash: 'b'.repeat(64),
    },
  ],
  viewHash: 'c'.repeat(64),
  press: null,
};

/** T-1011: the fixture offers Send on one application, with one statement to certify. */
function fixtureSend(
  store: Map<string, ReviewData>,
  decisions: string[],
): Pick<ReviewSource, 'sendOffer' | 'send'> {
  // The same draft version as the offer: the press is refused for any other page (view_changed).
  store.set(FIXTURE_SEND_ID, {
    ...base(FIXTURE_SEND_ID, false),
    draftVersion: FIXTURE_SEND_VIEW.draftVersion ?? 0,
  });
  return {
    sendOffer: (id) =>
      Promise.resolve(
        id === FIXTURE_SEND_ID && store.get(id)?.state !== 'approved'
          ? FIXTURE_SEND_VIEW
          : {
              offered: false,
              refusal: 'route_closed' as const,
              draftVersion: store.get(id)?.draftVersion ?? null,
              statements: [],
              viewHash: null,
              press:
                id === FIXTURE_SEND_ID && store.get(id)?.state === 'approved'
                  ? { status: 'pending' as const, pressedAt: '2026-12-31T00:00:00.000Z' }
                  : null,
            },
      ),
    send: (id, view, agreedKeys) => {
      if (view.viewHash !== FIXTURE_SEND_VIEW.viewHash)
        return Promise.resolve({ ok: false as const, kind: 'view_changed' as const });
      if (!FIXTURE_SEND_VIEW.statements.every((st) => agreedKeys.includes(st.key)))
        return Promise.resolve({ ok: false as const, kind: 'statement_not_agreed' as const });
      decisions.push(`send:${id}:${agreedKeys.join(',')}`);
      const data = store.get(id);
      if (data) store.set(id, { ...data, state: 'approved' });
      return Promise.resolve({ ok: true as const });
    },
  };
}

function fixtureStore(): Map<string, ReviewData> {
  return new Map<string, ReviewData>([
    [FIXTURE_IN_APP_ID, inApp(FIXTURE_IN_APP_ID, true)],
    [FIXTURE_IN_APP_CLOSED_ID, inApp(FIXTURE_IN_APP_CLOSED_ID, false)],
    [
      FIXTURE_IN_APP_EXCLUDED_ID,
      { ...inApp(FIXTURE_IN_APP_EXCLUDED_ID, true), atExcludedEmployer: true },
    ],
    [FIXTURE_APPLICATION_ID, base(FIXTURE_APPLICATION_ID, false)],
    [FIXTURE_NEEDS_YOU_ID, base(FIXTURE_NEEDS_YOU_ID, true)],
    [
      FIXTURE_EXCLUDED_EMPLOYER_ID,
      { ...base(FIXTURE_EXCLUDED_EMPLOYER_ID, false), atExcludedEmployer: true },
    ],
    [
      FIXTURE_FIRST_COVER_ID,
      {
        ...base(FIXTURE_FIRST_COVER_ID, false),
        coverLetter: {
          text: 'I moved the orders database to PostgreSQL with no downtime at Acme.',
          factIds: ['fact-1'],
          firstApprovalPending: true,
        },
      },
    ],
  ]);
}

export function createFixtureReviewSource(): ReviewSource & {
  readonly decisions: string[];
} {
  const store = fixtureStore();
  const decisions: string[] = [];
  return {
    decisions,
    load: (id) => Promise.resolve(store.get(id) ?? null),
    saveEdit: (id, data) => {
      store.set(id, data);
      return Promise.resolve(OK);
    },
    approveCoverTemplate: (id) => {
      const data = store.get(id);
      if (data?.coverLetter) {
        store.set(id, {
          ...data,
          coverLetter: { ...data.coverLetter, firstApprovalPending: false },
        });
      }
      decisions.push(`cover:${id}`);
      return Promise.resolve(OK);
    },
    approve: (id, _v, _k, withCoverTemplate, confirmEmployer) =>
      approveFixture(store, decisions, id, withCoverTemplate === true, confirmEmployer === true),
    ...fixtureSend(store, decisions),
    sendInApp: ({ applicationId: id, formVersionId, confirmEmployer }) => {
      const data = store.get(id);
      if (data?.inApp?.formVersionId !== formVersionId)
        return Promise.resolve({ ok: false, kind: 'form_changed' });
      if (data.atExcludedEmployer === true && !confirmEmployer)
        return Promise.resolve({ ok: false, kind: 'employer_confirm_needed' });
      decisions.push(`send:${id}`);
      store.set(id, { ...data, state: 'submitted' });
      return Promise.resolve({ ok: true, sentAt: '2026-12-31T10:00:00.000Z' });
    },
    skip: (id, reason) => {
      decisions.push(`skip:${id}:${reason}`);
      return Promise.resolve(OK);
    },
    resumeFile: (id, format) => {
      decisions.push(`resume:${id}:${format}`);
      return fixtureResumeFile(store, id, format);
    },
  };
}
