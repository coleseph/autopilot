import {
  AI_CONSENT_VERSION,
  SEND_APPROVAL_VERSION,
  currentSendApprovalText,
  type SendApprovalView,
  AppError,
  currentDisclosure,
  defineContract,
  strict,
  Id,
  resolveNotificationPrefs,
  type Profile,
  type RouteContract,
  type StartAnswer,
} from '@autopilot/contracts';
import type { EventsService } from '../src/events/types';
import type { GmailConnectService } from '@autopilot/inbox';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildApp, type BuildOptions } from '../src/app';
import type { InsightsService } from '../src/insights/types';
import type { VisibilityService } from '../src/visibility/types';
import type { DocumentsService } from '../src/applications/documents-types';
import type { NotesService } from '../src/experience/notes-types';
import { ConfigSchema, type Config } from '../src/config';
import type { AppDeps, Database, Principal } from '../src/deps';
import { createFilesService } from '../src/files/service';
import type { ProfilesService } from '../src/profiles/types';
import type { SupportService } from '../src/support/types';
import type { NotificationsService } from '../src/notifications/types';
import type { PreferencesService } from '../src/preferences/types';
import type { AiConsentService } from '../src/ai-consent/types';
import type { CompanyPagesService } from '../src/company-pages/types';
import type { GuestOfferService } from '../src/start/offer-types';
import type { StartService } from '../src/start/types';
import type { CurrentEmployerService } from '../src/current-employer/types';
import type { RoleMarkService } from '../src/role-marks/types';
import type { SavedSearchService } from '../src/saved-searches/types';
import type { SendApprovalService } from '../src/send-approval/types';
import type { OnboardingService } from '../src/onboarding/types';
import type { NotifyService } from '../src/notify/types';
import type { OutreachService } from '../src/outreach/types';
import type { IntroAnswersService } from '../src/intro-answers/types';
import type { PracticeService } from '../src/practice/types';
import type { AgentsApiService } from '../src/agents/types';
import type { PrivacyService } from '../src/privacy/types';
import type { VoiceService } from '../src/voice/types';
import type { AnswersService } from '../src/answers/types';
import type { ApplicationsService } from '../src/applications/types';
import type { CopySheetService } from '../src/copy-sheet/service';
import type { ExperienceService } from '../src/experience/types';
import type { InterviewsService } from '../src/interviews/types';
import type { NeedsYouService } from '../src/needs-you/types';
import type { AutoAttemptService } from '../src/auto-attempt/types';
import type { ExtensionSendService } from '../src/extension-send/types';
import type { ExtensionService } from '../src/extension/types';
import type { StepFillService } from '../src/step-fill/types';
import type { QueueService } from '../src/queue/types';
import type { BillingService } from '../src/billing/types';
import { defineRoute } from '../src/routing/defineRoute';
import { createTestAuth } from './auth-helpers';
import { MemoryFilesRepo, MemoryObjectStore } from './files-doubles';

export const USER_A = '018f0000-0000-7000-8000-00000000000a';
export const USER_B = '018f0000-0000-7000-8000-00000000000b';
export const R1 = '018f0000-0000-7000-8000-000000000001'; // owned by A
export const R2 = '018f0000-0000-7000-8000-000000000002'; // owned by B
const OWNERS: Record<string, string> = { [R1]: USER_A, [R2]: USER_B };

export function testConfig(over: Record<string, string> = {}): Config {
  return ConfigSchema.parse({ ENV: 'test', ...over });
}

export const okDb: Database = {
  withUserTx: async (_u, fn) => fn({}),
  ping: () => Promise.resolve(),
};

export const errors: unknown[] = [];
/** Warn-level security events (ASVS V16.3). */
export const warnings: Record<string, unknown>[] = [];

const FAKE_PROFILE: Profile = {
  id: R1,
  name: 'Fake',
  isDefault: true,
  autonomy: null,
  dailyCap: null,
  weeklyCap: null,
  fitThreshold: null,
  contactEmailOverride: null,
  archivedAt: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  titles: [],
  resumeVariants: [],
};

/** Static profile service for route-level tests (the matrix); the real one is exercised in profiles.int.test.ts. */
export const fakeProfiles: ProfilesService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  list: () => Promise.resolve([FAKE_PROFILE]),
  get: () => Promise.resolve(FAKE_PROFILE),
  create: () => Promise.resolve(FAKE_PROFILE),
  update: () => Promise.resolve(FAKE_PROFILE),
  duplicate: () => Promise.resolve(FAKE_PROFILE),
  archive: () => Promise.resolve(FAKE_PROFILE),
  makeDefault: () => Promise.resolve(FAKE_PROFILE),
  putTitles: () => Promise.resolve(FAKE_PROFILE),
  putOverride: (_tx, _c, _id, intentKey) =>
    Promise.resolve({ intentKey, confirmedAt: '2026-12-01T00:00:00.000Z' }),
  deleteOverride: () => Promise.resolve({ deleted: true }),
  resolved: () =>
    Promise.resolve({
      settings: { autonomy: 'one_tap', dailyCap: 10, weeklyCap: 50, fitThreshold: 70 },
      allowance: { day: 10, week: 50 },
      intents: [],
      ignoredOverrides: [],
    }),
};

const EMPTY_VOICE = { styleFeatures: null, userBannedPhrases: [], globalBannedPhrases: [] };
const FAKE_GRANT = {
  id: R1,
  scopes: ['account' as const],
  ticketRef: null,
  createdAt: '2026-12-01T00:00:00.000Z',
  expiresAt: '2026-12-01T01:00:00.000Z',
  revokedAt: null,
};

/** Static support service for route-level tests (the matrix); the real one is exercised in support.int.test.ts. */
export const fakeSupport: SupportService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  create: () => Promise.resolve(FAKE_GRANT),
  list: () => Promise.resolve([FAKE_GRANT]),
  revoke: () => Promise.resolve(FAKE_GRANT),
  activity: () => Promise.resolve({ items: [], nextBefore: null }),
};

/** Static notifications service for route-level tests; the real one is exercised in notifications.int.test.ts. */
export const fakeNotifications: NotificationsService = {
  subscribePush: () => Promise.resolve({ id: R1 }),
  unsubscribePush: () => Promise.resolve({ removed: true }),
  registerNativePush: () => Promise.resolve({ ok: true }),
  removeNativePush: () => Promise.resolve({ ok: true }),
  nativePushStatus: () => Promise.resolve({ available: false, registered: false }),
  getPrefs: () =>
    Promise.resolve(
      resolveNotificationPrefs({ notificationPrefs: null, quietHours: null, timezone: null }),
    ),
  setPrefs: () =>
    Promise.resolve(
      resolveNotificationPrefs({ notificationPrefs: null, quietHours: null, timezone: null }),
    ),
  vapidKey: () => ({ publicKey: null }),
};

/** Static voice service for route-level tests; the real one is exercised in voice.int.test.ts. */
export const fakeVoice: VoiceService = {
  get: () => Promise.resolve(EMPTY_VOICE),
  putBannedPhrases: () => Promise.resolve(EMPTY_VOICE),
  putSamples: () => Promise.resolve(EMPTY_VOICE),
  deleteSamples: () => Promise.resolve(EMPTY_VOICE),
  context: () => Promise.resolve({ styleHints: [], bannedPhrases: [] }),
};

const EMPTY_PREFS = {
  profileId: R1,
  compFloor: null,
  compTarget: null,
  compCurrency: 'USD',
  compBasis: 'base' as const,
  locations: [],
  workModes: [],
  workTypes: [],
  careerStage: null,
  graduation: null,
  relocationOk: null,
  companySizes: [],
  industries: [],
  excludedCompanies: [],
  unresolvedCompanyNames: [],
  visaSponsorshipNeeded: null,
  startDate: null,
};
/** Static preferences service for route-level tests; the real one is exercised in preferences.int.test.ts. */
export const fakePreferences: PreferencesService = {
  get: () => Promise.resolve(EMPTY_PREFS),
  put: () => Promise.resolve(EMPTY_PREFS),
};

/**
 * AI consent stub for route-level tests: nobody has answered, so `/v1/auth/me` asks. The real service
 * (storage, audit, withdrawal) is exercised in ai-consent/ai-consent.int.test.ts.
 */
const FAKE_CONSENT_VIEW = {
  version: AI_CONSENT_VERSION,
  disclosure: currentDisclosure(),
  answer: null,
  answeredVersion: null,
  answeredAt: null,
} as const;
export const fakeAiConsent: AiConsentService = {
  view: () => Promise.resolve(FAKE_CONSENT_VIEW),
  status: () =>
    Promise.resolve({ ask: true, answer: null, version: AI_CONSENT_VERSION, allowed: false }),
  record: (_tx, _userId, input) =>
    Promise.resolve({
      ...FAKE_CONSENT_VIEW,
      answer: input.answer,
      answeredVersion: input.version,
      answeredAt: '2026-12-24T00:00:00.000Z',
    }),
  withdraw: () =>
    Promise.resolve({
      ...FAKE_CONSENT_VIEW,
      answer: 'declined',
      answeredVersion: AI_CONSENT_VERSION,
      answeredAt: '2026-12-24T00:00:00.000Z',
      stopped: [...FAKE_CONSENT_VIEW.disclosure.without],
    }),
};

const NO_START: StartAnswer = {
  state: { v: 1, facts: {}, asked: [], skipped: [], declined: [] },
  count: { is: 'not_counted' },
  jobs: { is: 'not_counted' },
  rulesOnly: true,
  choice: null,
  lines: [],
  next: null,
};
/** Static start service (T-863); the real one is exercised in start.int.test.ts. */
export const fakeStart: StartService = {
  get: () => Promise.resolve(NO_START),
  change: () => Promise.resolve(NO_START),
  message: () => Promise.resolve(NO_START),
  clear: () => Promise.resolve(NO_START),
};

/** Static offer service (T-869); the real one is exercised in offer.int.test.ts. */
export const fakeGuestOffer: GuestOfferService = {
  mark: () => Promise.resolve(null),
  bind: () => Promise.resolve(false),
  get: () => Promise.resolve({ offer: null }),
  claim: () => Promise.resolve({ is: 'nothing' }),
  discard: () => Promise.resolve({ offer: null }),
};

export const fakeCompanyPages: CompanyPagesService = {
  list: () => Promise.resolve({ requests: [] }),
  create: (_tx, _userId, input) =>
    Promise.resolve({
      id: '11111111-1111-4111-8111-111111111111',
      company: input.company,
      url: input.url,
      state: 'pending',
      reason: null,
      createdAt: '2026-12-26T00:00:00.000Z',
      decidedAt: null,
    }),
};

const FAKE_SEND_VIEW: SendApprovalView = {
  version: SEND_APPROVAL_VERSION,
  text: currentSendApprovalText(),
  approval: null,
  ask: true,
};
export const fakeSendApproval: SendApprovalService = {
  view: () => Promise.resolve(FAKE_SEND_VIEW),
  status: () => Promise.resolve({ ask: true, status: 'none' }),
  grant: () => Promise.resolve(FAKE_SEND_VIEW),
  narrow: () => Promise.resolve(FAKE_SEND_VIEW),
  withdraw: () => Promise.resolve({ withdrawnAt: '2026-12-26T00:00:00.000Z', alreadySending: 0 }),
};

const FAKE_EMPLOYER_VIEW = { answered: false, none: false, employers: [] };
export const fakeCurrentEmployer: CurrentEmployerService = {
  view: () => Promise.resolve(FAKE_EMPLOYER_VIEW),
  save: () => Promise.resolve(FAKE_EMPLOYER_VIEW),
};

const FAKE_SAVED_SEARCH = {
  id: '0190f000-0000-7000-8000-0000000000b1',
  name: 'Staff engineer',
  filters: {},
  cadence: 'daily' as const,
  byEmail: false,
  byPush: false,
  paused: false,
  createdAt: '2026-12-31T00:00:00.000Z',
};
export const fakeRoleMarks: RoleMarkService = {
  set: (_tx, _userId, roleId, _kind, on) => Promise.resolve({ roleId, on }),
  marked: () => Promise.resolve({ roleIds: [] }),
};
export const fakeSavedSearches: SavedSearchService = {
  list: () => Promise.resolve({ items: [] }),
  create: () => Promise.resolve(FAKE_SAVED_SEARCH),
  patch: () => Promise.resolve(FAKE_SAVED_SEARCH),
  remove: () => Promise.resolve({ deleted: true }),
};

/** Gmail stub for route-level tests; the real service is exercised in inbox/gmail.int.test.ts. */
export const fakeGmail: GmailConnectService = {
  status: () =>
    Promise.resolve({
      offered: true,
      connected: false,
      status: 'not_connected',
      mode: null,
      connectedAt: null,
      lastSyncAt: null,
    }),
  startConnect: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  completeConnect: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  startMobileConnect: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  beginFlow: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  stashCallback: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  completeMobileConnect: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  cancelMobileConnect: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  setMode: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  activity: () => Promise.resolve([]),
  requestUndo: () => Promise.reject(new AppError('not_found', 'Gmail is not configured')),
  disconnect: () => Promise.resolve(),
  handlePush: () => Promise.reject(new AppError('unauthenticated', 'Authentication required')),
};

const NO_DELETION = { status: 'none' as const, requestedAt: null, scheduledFor: null };
/** Static privacy service for route-level tests; the real one is exercised in privacy.int.test.ts. */
export const fakePrivacy: PrivacyService = {
  requestDeletion: () => Promise.resolve(NO_DELETION),
  cancelDeletion: () => Promise.resolve(NO_DELETION),
  deletionStatus: () => Promise.resolve(NO_DELETION),
  requestExport: () =>
    Promise.resolve({
      exportId: '0190f000-0000-7000-8000-0000000000e1',
      status: 'queued' as const,
      requestedAt: '2026-12-19T00:00:00.000Z',
      expiresAt: null,
    }),
  exportStatus: () => Promise.resolve({ export: null }),
  ownsExport: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  downloadExport: () =>
    Promise.resolve({
      url: 'https://files.example.test/export.zip',
      expiresAt: '2026-12-19T00:10:00.000Z',
    }),
};

/** Static outreach service for route-level tests; the real one is exercised in outreach.int.test.ts. */
export const fakeOutreach: OutreachService = {
  list: () => Promise.resolve([]),
  add: () => Promise.resolve('added'),
  markSuppressed: () => Promise.resolve(),
  startRun: () => Promise.resolve('queued'),
  optOut: () => Promise.resolve(),
};

/** Static notify service for route-level tests; the real one is exercised in notify.int.test.ts. */
export const fakeNotify: NotifyService = {
  unsubscribe: () => Promise.resolve(),
};

/** Static introduction service for route-level tests; the real one is exercised in intro-answers.int.test.ts. */
export const fakeIntroAnswers: IntroAnswersService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  list: () => Promise.resolve({ versions: [], requests: [] }),
  request: (_tx, _u, b) =>
    Promise.resolve({
      id: R1,
      kind: b.kind,
      profileKey: b.profileKey,
      status: 'queued' as const,
      refusal: null,
      versionId: null,
      createdAt: '2027-01-01T00:00:00.000Z',
    }),
  edit: () =>
    Promise.resolve({
      id: R1,
      kind: 'intro_30' as const,
      profileKey: 'default',
      pieces: [{ text: 'Mine.', own: true }],
      text: 'Mine.',
      seconds: 1,
      edited: true,
      createdAt: '2027-01-01T00:00:00.000Z',
    }),
  delete: () => Promise.resolve(),
  dismiss: () => Promise.resolve(),
};

/** Static practice service for route-level tests; the real one is exercised in practice.int.test.ts. */
const PRACTICE_VIEW = {
  id: R1,
  mode: 'text' as const,
  status: 'awaiting_answer' as const,
  failure: null,
  questionKey: 'common:q1',
  questionText: 'Tell me about a time you led a project.',
  transcript: null,
  score: null,
  createdAt: '2026-12-19T00:00:00.000Z',
};
export const fakePractice: PracticeService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  create: () => Promise.resolve(PRACTICE_VIEW),
  answer: () => Promise.resolve(PRACTICE_VIEW),
  get: () => Promise.resolve(PRACTICE_VIEW),
  delete: () => Promise.resolve(),
  queue: () => Promise.resolve([]),
  voiceStatus: () =>
    Promise.resolve({
      available: false,
      consented: false,
      secondsLeft: 0,
      maxAnswerSeconds: 180 as const,
    }),
  setVoiceConsent: () =>
    Promise.resolve({
      available: false,
      consented: true,
      secondsLeft: 0,
      maxAnswerSeconds: 180 as const,
    }),
};

/** Static agents service for route-level tests; the real one is exercised in actions.int.test.ts. */
export const fakeAgents: AgentsApiService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  list: () => Promise.resolve([]),
  approve: () => Promise.resolve(),
  reject: () => Promise.resolve(),
  execute: () => Promise.resolve({ channel: 'copy', text: 'Thanks for your time.' }),
};

/** Static applications service for route-level tests; the real one is exercised in applications.int.test.ts. */
export const fakeCopySheet: CopySheetService = {
  sheet: (_userId, applicationId) =>
    Promise.resolve({
      applicationId,
      title: 'Engineer',
      company: 'Example',
      postingUrl: null,
      rows: [],
    }),
  field: () => Promise.resolve('fake'),
};

export const fakeApplications: ApplicationsService = {
  list: () => Promise.resolve({ items: [], nextCursor: null, total: 0 }),
  ready: () => Promise.resolve({ items: [] }),
  detail: (_tx, userId, id) =>
    Promise.resolve(
      OWNERS[id] === userId
        ? {
            id,
            title: 'Engineer',
            company: 'Example',
            profile: 'Backend',
            state: 'queued' as const,
            lane: null,
            updatedAt: new Date(0).toISOString(),
            strength: null,
            ready: false,
            sentReported: false,
            strengthParts: [],
            timeline: [],
            emails: [],
            postingUnderReview: false,
            repliesToInbox: false,
          }
        : null,
    ),
  ownsApplication: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  snapshot: (_tx, _userId, applicationId) =>
    Promise.resolve({ applicationId, snapshot: null, artifacts: [] }),
  prepareAnswers: () => Promise.resolve('queued'),
  reviewEdit: () => Promise.resolve({ version: 2, state: 'awaiting_review' }),
  reviewApproveCover: () => Promise.resolve({ firstApprovalPending: false }),
  reviewApprove: () =>
    Promise.resolve({ state: 'approved', approvedAt: new Date(0).toISOString() }),
  sendView: () =>
    Promise.resolve({
      offered: false,
      refusal: 'route_closed' as const,
      draftVersion: 1,
      statements: [],
      viewHash: null,
      press: null,
    }),
  sendPress: () => Promise.resolve({ state: 'approved', pressedAt: new Date(0).toISOString() }),
  reviewSkip: () => Promise.resolve({ state: 'skipped' }),
  markSent: () => Promise.resolve({ state: 'submitted' as const }),
  receipt: () =>
    Promise.resolve({
      orgName: 'Example',
      jobTitle: 'Engineer',
      sentAt: new Date(0).toISOString(),
      sentBy: 'you',
      sharedFields: ['Full name'],
      openedOn: [],
      withdrawnAt: null,
    }),
  withdraw: () => Promise.resolve({ state: 'withdrawn', withdrawnAt: new Date(0).toISOString() }),
  openReview: (_userId, applicationId) =>
    Promise.resolve({
      applicationId,
      state: 'awaiting_review',
      draftVersion: 1,
      placementReasons: [],
      atExcludedEmployer: false,
      secondAddress: null,
      posting: { title: 'Engineer', company: 'Example', requirements: [] },
      resume: { summary: null, sections: [], skills: [] },
      coverLetter: null,
      noCoverPlace: false,
      context: {
        facts: [],
        roles: [],
        userSkills: [],
        postingTerms: [],
        bannedPhrases: [],
        voice: null,
      },
      answers: [],
    }),
};

/** Static answers service for route-level tests; the real one is exercised in answers.int.test.ts. */
export const fakeAnswers: AnswersService = {
  list: () => Promise.resolve([]),
  put: (_tx, _u, intentKey, value) =>
    Promise.resolve({
      intentKey,
      label: 'Fake',
      answerType: 'text',
      value,
      source: 'user',
      confirmedAt: null,
    }),
  selfIdStatus: () => Promise.resolve({ questions: [], complete: false }),
  selfIdGet: () => Promise.resolve(['decline']),
  selfIdPut: () => Promise.resolve(),
  selfIdComplete: () => Promise.resolve(false),
};

const EMPTY_ONBOARDING = { steps: [], currentStep: null, complete: false };
/** Static onboarding service for route-level tests; the real one is exercised in onboarding.int.test.ts. */
export const fakeOnboarding: OnboardingService = {
  get: () => Promise.resolve(EMPTY_ONBOARDING),
  record: () => Promise.resolve(EMPTY_ONBOARDING),
};

const FAKE_IMPORT = {
  id: R1,
  fileId: R1,
  status: 'queued' as const,
  errorCode: null,
  nameCheck: null,
  stats: null,
  createdAt: '2026-01-01T00:00:00.000Z',
};
const FAKE_FACT = {
  id: R1,
  itemId: null,
  text: 'Shipped it',
  metric: null,
  tools: [],
  origin: 'user' as const,
  verified: true,
  neverUse: false,
  isPublic: false,
  isNew: false,
  userEdited: false,
  hasSource: false,
};
const FAKE_ITEM = {
  id: R1,
  kind: 'role' as const,
  origin: 'user' as const,
  employer: null,
  title: 'Engineer',
  location: null,
  employmentType: null,
  start: null,
  end: null,
  isCurrent: false,
  facts: [],
};
const fakeNote = {
  id: R1,
  label: 'volunteering' as const,
  status: 'question' as const,
  round: 1 as const,
  question: 'When was this?',
  errorCode: null,
  text: 'I ran the chess club.',
  reading: null,
  expiresAt: '2027-01-01T00:00:00.000Z',
};
/** Static notes service for route-level tests; the real one is exercised in notes.int.test.ts. */
const EVENT_VIEW = {
  id: R1,
  kind: 'info_session' as const,
  place: 'online' as const,
  access: 'open' as const,
  title: 'Talk',
  text: '',
  address: null,
  timeZone: 'America/New_York',
  viewerTimeZone: null,
  startsAt: '2027-03-15T17:00:00.000Z',
  endsAt: '2027-03-15T18:00:00.000Z',
  capacity: 100,
  ended: false,
  registration: null,
};

/** Static events service for route-level tests; the real one is exercised in events.int.test.ts. */
export const fakeEvents: EventsService = {
  list: () => Promise.resolve([EVENT_VIEW]),
  get: () => Promise.resolve(EVENT_VIEW),
  register: () =>
    Promise.resolve({ ...EVENT_VIEW, registration: { id: R1, state: 'registered' as const } }),
  cancel: () => Promise.resolve(),
  calendar: () =>
    Promise.resolve({
      filename: 'event.ics',
      ics: 'BEGIN:VCALENDAR',
      googleUrl: 'https://calendar.google.com/x',
    }),
  slots: () =>
    Promise.resolve([
      {
        slotId: R1,
        startsAt: '2027-03-15T17:10:00.000Z',
        employer: 'Acme',
        status: 'open' as const,
        bookingId: null,
        entryId: null,
      },
    ]),
  book: () => Promise.resolve(R1),
  unbook: () => Promise.resolve(),
  waitlistJoin: () => Promise.resolve(R1),
  waitlistLeave: () => Promise.resolve(),
  waitlistTake: () => Promise.resolve(R1),
};

export const fakeExperienceNotes: NotesService = {
  ownsNote: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  create: () => Promise.resolve(fakeNote),
  current: () => Promise.resolve(fakeNote),
  answer: () => Promise.resolve(fakeNote),
  confirm: () => Promise.resolve({ itemId: R1, factIds: [R1] }),
  delete: () => Promise.resolve(),
};
/** Static experience service for route-level tests; the real one is exercised in experience.int.test.ts. */
/** Static needs-you service for route-level tests; the real one is exercised in needs-you.int.test.ts. */
export const fakeDocuments: DocumentsService = {
  resumeFile: (_u, _a, format) =>
    Promise.resolve({
      filename: `resume.${format}`,
      mimeType: 'application/pdf',
      sha256: 'a'.repeat(64),
      size: 4,
      contentBase64: 'JVBERg==',
    }),
  ensureResume: () => Promise.resolve(null),
  firstResume: () => Promise.resolve({ sections: [], skills: [], leftOut: [] }),
  firstResumeFile: (_u, format) =>
    Promise.resolve({
      filename: `resume.${format}`,
      mimeType: 'application/pdf',
      sha256: 'a'.repeat(64),
      size: 4,
      contentBase64: 'JVBERg==',
    }),
};

export const fakeInsights: InsightsService = {
  list: () =>
    Promise.resolve({
      minSample: 20,
      totals: { submitted: 0, resolved: 0, positive: 0, pending: 0 },
      items: [],
    }),
  decide: (_tx, _user, id, status) => Promise.resolve({ id, status }),
};

const FAKE_VISIBILITY = {
  status: 'off',
  chosenFacts: {
    skills: false,
    region: false,
    workModes: false,
    relocationOk: false,
    activeThisMonth: false,
  },
  optedInAt: null,
  expiresAt: null,
  card: null,
  heldReason: null,
  blocks: [],
} as const;

export const fakeVisibility: VisibilityService = {
  get: () => Promise.resolve({ ...FAKE_VISIBILITY, blocks: [] }),
  put: () => Promise.resolve({ ...FAKE_VISIBILITY, blocks: [] }),
  renew: () => Promise.resolve({ ...FAKE_VISIBILITY, blocks: [] }),
  withdraw: () => Promise.resolve({ ...FAKE_VISIBILITY, blocks: [] }),
  blockSuggestions: () => Promise.resolve({ matches: [], unmatched: [] }),
};

export const fakeNeedsYou: NeedsYouService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  list: () => Promise.resolve([]),
  resolve: (_tx, _u, itemId) =>
    Promise.resolve({ itemId, applicationId: R2, resolution: 'done', outcome: 'resumed' }),
};

export const fakeInterviews: InterviewsService = {
  owns: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  list: () => Promise.resolve([]),
  schedule: (_tx, _u, itemId) => Promise.resolve({ itemId, status: 'scheduled' }),
  link: (_tx, _u, itemId) => Promise.resolve({ itemId, status: 'to_schedule' }),
  setKind: (_tx, _u, itemId) => Promise.resolve({ itemId, status: 'to_schedule' }),
  thankYou: (_tx, _u, itemId) => Promise.resolve({ itemId, status: 'done' }),
  dismiss: (_tx, _u, itemId) => Promise.resolve({ itemId, status: 'dismissed' }),
  prepPack: (_tx, _u, itemId) =>
    Promise.resolve({
      itemId,
      applicationId: null,
      status: 'needs_link' as const,
      stage: 'unknown' as const,
      questions: [],
      asks: [],
      gaps: [],
      stories: [],
      storiesOutcome: null,
      brief: { status: null, claims: [], sources: [] },
      updatedAt: null,
    }),
  regeneratePrepPack: (_tx, _u, itemId) => Promise.resolve({ itemId, status: 'building' as const }),
  ownsStory: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  editStory: (_tx, _u, storyId) =>
    Promise.resolve({
      id: storyId,
      title: 'Story',
      competencies: [],
      situation: null,
      task: null,
      action: 'Did it.',
      result: null,
      factIds: [],
      facts: [],
      edited: true,
    }),
  hideStory: (_tx, _u, storyId) => Promise.resolve({ storyId, hidden: true as const }),
};

export const fakeBilling: BillingService = {
  get: () =>
    Promise.resolve({
      plan: 'free' as const,
      catalogVersion: 1,
      entitlements: { dailyCap: 3, weeklyCap: 10, voiceMinutesMonth: 20, agentDraftsWeek: 3 },
      subscription: null,
      purchaseLinks: { ios: true, android: true },
    }),
  receiveStripeEvent: () => Promise.reject(new AppError('invalid_request', 'Invalid signature')),
  checkout: () => Promise.resolve({ url: 'https://checkout.stripe.com/c/pay/cs_test_fixture' }),
  portal: () => Promise.resolve({ url: 'https://billing.stripe.com/p/session/test_fixture' }),
};

/** The attempt API answers 401 to anything without a valid one-time token; the real service is in auto-attempt tests. */
export const fakeAutoAttempt: AutoAttemptService = {
  bundle: () => Promise.reject(new AppError('unauthenticated', 'Authentication required')),
  submitIntent: () => Promise.reject(new AppError('unauthenticated', 'Authentication required')),
  result: () => Promise.reject(new AppError('unauthenticated', 'Authentication required')),
};

/** T-957: a credential that does not fit is one 401; the real service is in extension-send tests. */
const noSend = () => Promise.reject(new AppError('unauthenticated', 'Authentication required'));
export const fakeExtensionSend: ExtensionSendService = {
  next: () => Promise.resolve({ idle: 'nothing_waiting' }),
  permit: noSend,
  redeem: noSend,
  result: noSend,
};

/** Static step-fill service for route-level tests; the real one is exercised in step-fill.int.test.ts. */
export const fakeStepFill: StepFillService = {
  open: () => Promise.resolve({ allowed: false, reason: 'switch_off' }),
  noticeSeen: () => Promise.resolve({ seen: true }),
  permission: () => Promise.resolve({ recorded: true }),
  values: () => Promise.resolve({ allowed: false, reason: 'switch_off' }),
  result: () => Promise.resolve({ stepNo: 1 }),
  ended: () => Promise.resolve({ ended: true }),
  confirmed: () => Promise.resolve({ state: 'manual_prep', changed: false }),
};

/** Static extension service for route-level tests; the real one is exercised in extension.int.test.ts. */
export const fakeExtension: ExtensionService = {
  fillSession: () =>
    Promise.resolve({
      applicationId: R1,
      ats: 'greenhouse',
      lane: 'one_tap',
      state: 'awaiting_review',
      plan: { version: 1, ats: 'greenhouse', ops: [], needsYou: [], skipped: [], complete: true },
    }),
  outcome: () => Promise.resolve({ state: 'submitted', changed: true }),
  ownsApplication: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  undoObservedSubmit: () => Promise.resolve({ state: 'awaiting_review' }),
  resumeFile: () =>
    Promise.resolve({
      url: 'https://files.example.test/resume?sig=x',
      expiresInSeconds: 300,
      name: 'resume.pdf',
      mimeType: 'application/pdf',
      size: 1024,
    }),
  resumeArtifact: () =>
    Promise.resolve({
      name: 'resume.pdf',
      mimeType: 'application/pdf',
      sha256: 'a'.repeat(64),
      size: 4,
      contentBase64: 'JVBERg==',
    }),
  saveJob: () => Promise.resolve({ id: R2, created: true }),
};

export const fakeQueue: QueueService = {
  ownsJob: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  reportPosting: () => Promise.resolve({ created: true }),
  ownsProfile: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  ownsMatch: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  list: () => Promise.resolve({ items: [], remaining: { day: 10, week: 50 }, held: [] }),
  accept: () =>
    Promise.resolve({
      applicationId: R2,
      lane: 'one_tap',
      created: true,
      remaining: { day: 9, week: 49 },
    }),
  acceptRole: () =>
    Promise.resolve({
      applicationId: R2,
      lane: 'one_tap',
      created: true,
      remaining: { day: 9, week: 49 },
    }),
  skip: () => Promise.resolve(),
  shelf: () => Promise.resolve([]),
  save: () => Promise.resolve(),
  unskip: () => Promise.resolve(),
};

export const fakeExperience: ExperienceService = {
  ownsImport: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  createImport: () => Promise.resolve(FAKE_IMPORT),
  getImport: () => Promise.resolve(FAKE_IMPORT),
  ownsFact: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  ownsItem: (_tx, userId, id) => Promise.resolve(OWNERS[id] === userId),
  bank: () =>
    Promise.resolve({ items: [], otherFacts: [], projects: [], skills: [], latestImportId: null }),
  factSource: () =>
    Promise.resolve({ status: 'available', importId: R1, before: '', quote: 'q', after: '' }),
  updateFact: () => Promise.resolve(FAKE_FACT),
  deleteFact: () => Promise.resolve(),
  createFact: () => Promise.resolve(FAKE_FACT),
  createItem: () => Promise.resolve(FAKE_ITEM),
  updateItem: () => Promise.resolve(FAKE_ITEM),
  deleteItem: () => Promise.resolve(),
};

export function testDeps(over: Partial<AppDeps> = {}): AppDeps {
  const filesRepo = new MemoryFilesRepo();
  void filesRepo.insert({
    id: R1,
    userId: USER_A,
    purpose: 'resume',
    objectKey: `users/${USER_A}/resume/${R1}`,
    originalFilename: 'cv.pdf',
    mimeSniffed: 'application/pdf',
    sizeBytes: 10,
    sha256: 'a'.repeat(64),
    scanStatus: 'clean',
    scanEngineVersion: 'test',
    dekEncrypted: false,
  });
  return {
    filesRepo,
    files: createFilesService({
      repo: filesRepo,
      store: new MemoryObjectStore(),
    }),
    config: testConfig(),
    auth: createTestAuth().services,
    db: okDb,
    profiles: fakeProfiles,
    privacy: fakePrivacy,
    onboarding: fakeOnboarding,
    support: fakeSupport,
    notifications: fakeNotifications,
    voice: fakeVoice,
    preferences: fakePreferences,
    aiConsent: fakeAiConsent,
    companyPages: fakeCompanyPages,
    start: fakeStart,
    guestOffer: fakeGuestOffer,
    sendApproval: fakeSendApproval,
    currentEmployer: fakeCurrentEmployer,
    roleMarks: fakeRoleMarks,
    savedSearches: fakeSavedSearches,
    catalog: { searchTitles: () => Promise.resolve({ hits: [], attributions: [] }) },
    jobSearch: {
      search: () => Promise.resolve({ results: [], next: null }),
      counts: () =>
        Promise.resolve({ facets: { seniority: [], remote: [], tier: [], sponsorship: [] } }),
      role: (roleId) =>
        Promise.resolve({ roleId, resolvedRoleId: roleId, open: false, role: null }),
    },
    gmail: fakeGmail,
    answers: fakeAnswers,
    experience: fakeExperience,
    experienceNotes: fakeExperienceNotes,
    applications: fakeApplications,
    copySheet: fakeCopySheet,
    needsYou: fakeNeedsYou,
    insights: fakeInsights,
    visibility: fakeVisibility,
    documents: fakeDocuments,
    events: fakeEvents,
    inAppSend: {
      send: () => Promise.resolve({ state: 'submitted', sentAt: new Date(0).toISOString() }),
    },
    interviews: fakeInterviews,
    extension: fakeExtension,
    stepFill: fakeStepFill,
    autoAttempt: fakeAutoAttempt,
    extensionSend: fakeExtensionSend,
    queue: fakeQueue,
    billing: fakeBilling,
    outreach: fakeOutreach,
    notify: fakeNotify,
    practice: fakePractice,
    introAnswers: fakeIntroAnswers,
    agents: fakeAgents,
    logger: {
      error: (o) => void errors.push(o),
      warn: (o) => void warnings.push(o),
      info: () => undefined,
    },
    principals: {
      resolve: (h): Promise<Principal | null> => {
        const user = h['x-test-user'];
        if (typeof user !== 'string') return Promise.resolve(null);
        const claimed = h['x-test-audience'];
        const audience = claimed === 'extension' || claimed === 'mobile' ? claimed : 'web';
        // A paired device has no web session: no sid or CSRF token. The extension never steps up;
        // a phone here carries a valid step-up grant (T-901 2.1), as the real resolver sets it.
        if (audience === 'extension')
          return Promise.resolve({ userId: user, audience, pairingId: R1 });
        if (audience === 'mobile')
          return Promise.resolve({
            userId: user,
            audience,
            pairingId: R1,
            authTime: Math.floor(Date.now() / 1000),
            stepUp: { method: 'passkey' as const, at: Math.floor(Date.now() / 1000) },
          });
        return Promise.resolve({
          userId: user,
          audience,
          csrfToken: 'csrf-1',
          authTime: Math.floor(Date.now() / 1000),
          sid: 'sid-1',
          idpUserId: `idp-${user}`,
          stepUp: { method: 'passkey' as const, at: Math.floor(Date.now() / 1000) },
        });
      },
    },
    ...over,
  };
}

export const Widget = z.object({ id: Id, name: z.string() });

export const widgetsMe = defineContract({
  id: 'widgets.me',
  method: 'GET',
  path: '/v1/widgets',
  response: z.object({ userId: Id }),
  auth: { kind: 'authenticated', audiences: ['web'] },
});
export const widgetsGet = defineContract({
  id: 'widgets.get',
  method: 'GET',
  path: '/v1/widgets/:widgetId',
  params: strict({ widgetId: Id }),
  response: Widget,
  auth: {
    kind: 'owner',
    audiences: ['web', 'extension', 'mobile'],
    resource: 'widget',
    idParam: 'widgetId',
  },
});
export const widgetsCreate = defineContract({
  id: 'widgets.create',
  method: 'POST',
  path: '/v1/widgets',
  body: strict({ name: z.string().max(100) }),
  response: Widget,
  auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
});
export const authPing = defineContract({
  id: 'auth.ping',
  method: 'GET',
  path: '/v1/auth/ping',
  response: z.object({ ip: z.string() }),
  auth: { kind: 'public' },
});
export const demoTable: RouteContract[] = [widgetsMe, widgetsGet, widgetsCreate, authPing];

/** Demo routes used by the authz matrix and several behaviour tests. */
export function demoRoutes(app: FastifyInstance): void {
  defineRoute(app, widgetsMe, {
    handler: (ctx) => Promise.resolve({ userId: ctx.principal?.userId ?? '' }),
  });
  defineRoute(app, widgetsGet, {
    ownership: (_tx, p, id) => Promise.resolve(OWNERS[id] === p.userId),
    handler: (ctx) =>
      Promise.resolve({ id: ctx.params.widgetId, name: 'w', secret: 'must-be-stripped' } as {
        id: string;
        name: string;
      }),
  });
  defineRoute(app, widgetsCreate, {
    handler: (ctx) => Promise.resolve({ id: R1, name: ctx.body.name }),
  });
  defineRoute(app, authPing, { handler: (ctx) => Promise.resolve({ ip: ctx.ip }) });
}

export async function testApp(
  deps: Partial<AppDeps> = {},
  opts: BuildOptions = { extraRoutes: demoRoutes },
): Promise<FastifyInstance> {
  const app = await buildApp(testDeps(deps), opts);
  await app.ready();
  return app;
}

export const as = (user: string, extra: Record<string, string> = {}) => ({
  'x-test-user': user,
  'x-csrf-token': 'csrf-1',
  ...extra,
});
