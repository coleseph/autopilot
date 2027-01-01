import type { KeyProvider } from '../answers/types';
import type {
  ApplicationState,
  PersonSendsSystem,
  StepFillRefusal,
  STEP_FILL_ENDINGS,
} from '@autopilot/contracts';
import type { FillTermsSource } from '@autopilot/db';

/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** Where an address is, by a system's own reviewed rule (`ats-adapters/<system>/tenant.ts`, D12). */
export interface StepTenantResolver {
  readonly system: PersonSendsSystem;
  /** Null for any address that is not this vendor's application form. */
  tenantOf(url: URL): { readonly tenant: string; readonly job: string | null } | null;
}

export interface StepFillServiceOptions {
  /** For the two routes that mark an application sent: the key is fetched before their transaction. */
  readonly db: { withUserTx<T>(userId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> };
  /** The person's key, which seals the record of what was prepared when an application is sent. */
  readonly keys: KeyProvider;
  /**
   * One resolver per system that has an adapter. A system without one is never filled: every
   * address on it is `not_a_form`. Empty until parts 5 and 6 add SmartRecruiters and Workable.
   */
  readonly tenants: readonly StepTenantResolver[];
  /** The fill register and the date; tests pass their own, production passes nothing. */
  readonly terms?: FillTermsSource;
}

export type Refused = { readonly allowed: false; readonly reason: StepFillRefusal };

type OpenResult =
  | {
      readonly allowed: true;
      readonly sessionId: string;
      readonly applicationId: string;
      readonly system: PersonSendsSystem;
      readonly tenant: string;
      readonly jobRef: string;
      readonly notice: { readonly version: string; readonly seen: boolean };
      readonly savedQuestionKeys: string[];
    }
  | Refused;

type ValuesResult =
  | {
      readonly allowed: true;
      readonly answers: { key: string; value: string | string[] }[];
      readonly questions: { key: string; value: string }[];
      readonly withheld: { key: string; why: 'sensitive' | 'never_filled' | 'no_answer' }[];
    }
  | Refused;

interface StepResultInput {
  readonly sessionId: string;
  readonly filled: number;
  readonly hadValue: number;
  readonly yours: number;
  readonly neverFilled: number;
  readonly s3Keys: readonly string[];
}

/** The server side of "we fill a step, the person sends" (T-754 part 3). Each call opens its own transaction. */
export interface StepFillService {
  /** Whether this application is the caller's own (the route's ownership check). */
  ownsApplication(tx: UserTx, userId: string, applicationId: string): Promise<boolean>;
  open(tx: UserTx, userId: string, url: string): Promise<OpenResult>;
  noticeSeen(
    tx: UserTx,
    userId: string,
    system: PersonSendsSystem,
    version: string,
  ): Promise<{ seen: true }>;
  permission(
    tx: UserTx,
    userId: string,
    system: PersonSendsSystem,
    granted: boolean,
  ): Promise<{ recorded: true }>;
  values(
    tx: UserTx,
    userId: string,
    input: { sessionId: string; url: string; answerKeys: string[]; questionKeys: string[] },
  ): Promise<ValuesResult>;
  result(tx: UserTx, userId: string, input: StepResultInput): Promise<{ stepNo: number }>;
  ended(
    tx: UserTx,
    userId: string,
    sessionId: string,
    reason: (typeof STEP_FILL_ENDINGS)[number],
  ): Promise<{ ended: boolean }>;
  confirmed(
    userId: string,
    input: { sessionId: string; url: string; trustedPress: boolean },
  ): Promise<{ state: ApplicationState; changed: boolean }>;
  reportSent(
    userId: string,
    applicationId: string,
  ): Promise<{ state: ApplicationState; changed: boolean }>;
}
