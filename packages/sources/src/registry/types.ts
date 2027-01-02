import type { AtsKind } from '@autopilot/contracts';

/** A board to register. `ats` is a known ATS kind, or 'jsonld' for a career page with JobPosting markup. */
export interface BoardInput {
  readonly company: string;
  readonly domain?: string | undefined;
  readonly ats: AtsKind | 'jsonld';
  readonly slug: string;
  readonly url?: string | undefined;
  readonly discoveredVia: 'directory' | 'crawler';
}

/**
 * A board a user adds (T-894 D1): there is no company here, so the typed text cannot reach the
 * registry. The store names the company from the board with `boardCompanyName`.
 */
export interface UserBoardInput {
  readonly userId: string;
  readonly ats: AtsKind | 'jsonld';
  readonly slug: string;
  readonly url?: string | undefined;
}

export interface UpsertResult {
  readonly created: number;
  readonly existing: number;
}

/** Persistence port; the Drizzle implementation lives in @autopilot/db (registry.ts). */
export interface RegistryStore {
  upsertBoards(inputs: readonly BoardInput[]): Promise<UpsertResult>;
  /** Boards a user has added that are not confirmed (their quota). */
  countAddedBy(userId: string): Promise<number>;
  /**
   * Adds the board with a company of its own and a row for the person. `confirmed` is true when
   * everybody already sees its jobs, which is the only time the request ends as `exists`. `retired` is
   * set when an operator retired the board: nothing is added and the request is refused.
   */
  addUserBoard(
    input: UserBoardInput,
  ): Promise<{ created: boolean; confirmed: boolean; retired?: true }>;
}

/** Slug rule shared with the URL resolver. */
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
