import type { EventsService } from './events/types';
import type { CandidateAudience, JobSearchPort } from '@autopilot/contracts';
import type { GmailConnectService } from '@autopilot/inbox';
import type { AuthServices } from './auth/services';
import type { SetCookie } from './auth/cookies';
import type { Config } from './config';
import type { FilesRepo } from './files/ports';
import type { FilesService } from './files/service';
import type { OnboardingService } from './onboarding/types';
import type { NotifyService } from './notify/types';
import type { OutreachService } from './outreach/types';
import type { IntroAnswersService } from './intro-answers/types';
import type { PracticeService } from './practice/types';
import type { AgentsApiService } from './agents/types';
import type { PrivacyService } from './privacy/types';
import type { ProfilesService } from './profiles/types';
import type { NotificationsService } from './notifications/types';
import type { SupportService } from './support/types';
import type { PreferencesService } from './preferences/types';
import type { AiConsentService } from './ai-consent/types';
import type { CompanyPagesService } from './company-pages/types';
import type { GuestOfferService } from './start/offer-types';
import type { StartService } from './start/types';
import type { CurrentEmployerService } from './current-employer/types';
import type { RoleMarkService } from './role-marks/types';
import type { SavedSearchService } from './saved-searches/types';
import type { SendApprovalService } from './send-approval/types';
import type { CatalogService } from './catalog/service';
import type { VoiceService } from './voice/types';
import type { AnswersService } from './answers/types';
import type { NotesService } from './experience/notes-types';
import type { ExperienceService } from './experience/types';
import type { ApplicationsService } from './applications/types';
import type { CopySheetService } from './copy-sheet/service';
import type { InterviewsService } from './interviews/types';
import type { InsightsService } from './insights/types';
import type { VisibilityService } from './visibility/types';
import type { NeedsYouService } from './needs-you/types';
import type { AutoAttemptService } from './auto-attempt/types';
import type { ExtensionSendService } from './extension-send/types';
import type { ExtensionService } from './extension/types';
import type { StepFillService } from './step-fill/types';
import type { QueueService } from './queue/types';
import type { BillingService } from './billing/types';
import type { DocumentsService } from './applications/documents-types';
import type { InAppSendService } from './applications/in-app-types';

export interface Principal {
  userId: string;
  audience: CandidateAudience;
  /** Double-submit CSRF token for web sessions, already verified against the session (T-103). */
  csrfToken?: string;
  /** Seconds since epoch of the last active sign-in, for step-up (T-103). */
  authTime?: number;
  /** Provider session id (web). */
  sid?: string;
  /** Provider user id. Read only by apps/api/src/auth; never log or return it. */
  idpUserId?: string;
  /** A fresh, session-bound step-up grant, if one was presented (T-103 section 6). */
  stepUp?: { method: 'passkey' | 'totp'; at: number };
  /** An identity link awaits confirmation: only /v1/auth/* routes are reachable. */
  linkPending?: boolean;
  /** Web only: the session was created by a phone hand-off sign-in and ends after it (T-902). */
  mobileFlow?: true;
  /**
   * The account is in its deletion grace period (T-810): only PENDING_DELETION_ROUTE_IDS are
   * reachable. Set by the resolver from the users row read in the same step.
   */
  pendingDeletion?: boolean;
  /** The profile first name for the shell label. Returned by auth.me only; never log it. */
  displayName?: string;
  /** Extension pairing and token ids (T-103). */
  pairingId?: string;
  tokenId?: string;
}

/**
 * Resolves the caller from request headers (cookies or bearer). Cookie changes the
 * resolution wants applied (rotation, clearing) are pushed onto `cookies`.
 */
/** Per-request facts the resolver may not take from the client (T-710). */
export interface ResolveContext {
  /** The server's own request id (`req.id`); never the client's `x-request-id`. */
  readonly traceId: string;
  /** Called when a side effect of resolving (an audit write) fails; the request carries on. */
  readonly onSideEffectError?: (err: unknown) => void;
}

export interface PrincipalResolver {
  resolve(
    headers: Record<string, string | string[] | undefined>,
    cookies?: SetCookie[],
    ctx?: ResolveContext,
  ): Promise<Principal | null>;
  /**
   * Called when defineRoute refused a pending_deletion principal (T-810). Records the audit event
   * at most once per session or pairing.
   */
  pendingDeletionRefused?(principal: Principal, ctx: ResolveContext): Promise<void>;
}

/** Transaction handle; T-102 replaces this with the RLS-scoped `withUserTx` handle. */
export type UserTx = object;

export interface Database {
  /** Runs fn in a transaction scoped to one user (RLS). */
  withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T>;
  /** `select 1`; rejects when the database is unreachable. */
  ping(): Promise<void>;
  /**
   * T-705 D6: stamps `users.last_active_at` (at most once per UTC day) in the request's own
   * transaction. Called for signed-in web requests only. Absent in tests that fake the database.
   */
  markActive?(tx: UserTx, userId: string): Promise<void>;
}

/** T-105 supplies the redacting logger. Never pass S2/S3 values. */
export interface Logger {
  error(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  info(obj: Record<string, unknown>, msg: string): void;
}

export interface AppDeps {
  /** Events a candidate finds, registers for and cancels (T-837 part 2). */
  events: EventsService;
  files: FilesService;
  /** Ownership lookups for file routes (RLS-scoped, own short transaction). */
  filesRepo: FilesRepo;
  config: Config;
  principals: PrincipalResolver;
  auth: AuthServices;
  db: Database;
  logger: Logger;
  profiles: ProfilesService;
  privacy: PrivacyService;
  onboarding: OnboardingService;
  support: SupportService;
  notifications: NotificationsService;
  voice: VoiceService;
  preferences: PreferencesService;
  /** Consent to AI data use (T-924): the disclosure, the answer, withdrawal; read by `/v1/auth/me`. */
  aiConsent: AiConsentService;
  companyPages: CompanyPagesService;
  /** The start page for visitors without an account (T-863). */
  start: StartService;
  /** What a visitor said, offered to the person who signs in from the same browser (T-869). */
  guestOffer: GuestOfferService;
  /** The one approval that covers later sends (T-955): the text, the scope, withdrawal; read by `/v1/auth/me`. */
  sendApproval: SendApprovalService;
  /** The current-employer answers (T-998). */
  currentEmployer: CurrentEmployerService;
  /** Saved and hidden job roles (T-962). */
  roleMarks: RoleMarkService;
  /** Saved searches and their alerts (T-963). */
  savedSearches: SavedSearchService;
  catalog: CatalogService;
  /** Search across every job (T-961). */
  jobSearch: JobSearchPort;
  /** Gmail triage, API side (T-504): consent, status, undo and disconnect requests, push intake. */
  gmail: GmailConnectService;
  answers: AnswersService;
  experience: ExperienceService;
  /** T-741 part 1c: the draft note. Absent when no import key is configured. */
  experienceNotes?: NotesService;
  applications: ApplicationsService;
  /** Rendered resume files (T-704 part 2). Absent in tests that fake the stores; the route is then 503. */
  documents?: DocumentsService;
  /** A person's own press of Send for a job in the app (T-969). Absent without its key; the route is then 503. */
  inAppSend?: InAppSendService;
  /** Manual-lane copy sheet (T-732): answers as text, S3 values only one at a time behind step-up. */
  copySheet: CopySheetService;
  /** Needs-you queue (T-410). */
  needsYou: NeedsYouService;
  /** Interview action queue (T-506). */
  interviews: InterviewsService;
  /** Browser-extension fill sessions, outcomes and saved jobs (T-408). */
  extension: ExtensionService;
  /** Filling a step where the person sends (T-754): answers and records, never sends. */
  stepFill: StepFillService;
  /** The Auto runner's one-time-token attempt API (T-409). */
  autoAttempt: AutoAttemptService;
  /** The paired browser's own send steps (T-957). */
  extensionSend: ExtensionSendService;
  /** Ranked queue and caps (T-311). */
  queue: QueueService;
  /** Plan and limits view (T-508). */
  billing: BillingService;
  /** Outreach contacts and the public recipient opt-out (T-604). */
  outreach: OutreachService;
  /** The public unsubscribe redeem (T-717). */
  notify: NotifyService;
  /** Interview practice sessions and the review queue (T-602). */
  practice: PracticeService;
  /** Introduction answers: requests, saved versions per profile (T-846). */
  introAnswers: IntroAnswersService;
  /** Agent drafts awaiting approval, and the approve, reject and execute handoff (T-604 9c). */
  agents: AgentsApiService;
  /** Outcome insights and accept or dismiss (T-724). */
  insights: InsightsService;
  /** Candidate visibility: opt in, renew, stop (T-975 part 3). */
  visibility: VisibilityService;
}
