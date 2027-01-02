import type {
  VisibilityBlockSuggestions,
  VisibilitySeen,
  VisibilityFacts,
  VisibilityView,
} from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); structural to avoid an import cycle with deps.ts. */
type UserTx = object;

interface VisibilityPutInput {
  readonly chosenFacts: VisibilityFacts;
  readonly blocks: readonly { companyId: string; source: 'current_job' | 'past_job' | 'added' }[];
  /** What the screen showed. A different state refuses the write with a `changed_elsewhere` conflict. */
  readonly seen: VisibilitySeen;
}

/** The seam the visibility routes use (T-975 part 3). Every call is scoped to the caller. */
export interface VisibilityService {
  get(tx: UserTx, userId: string): Promise<VisibilityView>;
  /** Opts in, or changes the facts and the block list of an active visibility. */
  put(tx: UserTx, userId: string, input: VisibilityPutInput): Promise<VisibilityView>;
  /** Null when there is nothing active to renew. */
  renew(tx: UserTx, userId: string): Promise<VisibilityView | null>;
  /** Idempotent: stopping what is already off answers with the current view. */
  withdraw(tx: UserTx, userId: string): Promise<VisibilityView>;
  blockSuggestions(tx: UserTx, userId: string): Promise<VisibilityBlockSuggestions>;
}
