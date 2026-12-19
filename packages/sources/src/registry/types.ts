import type { AtsKind } from '@autopilot/contracts';

/** A board to register. `ats` is a known ATS kind, or 'jsonld' for a career page with JobPosting markup. */
export interface BoardInput {
  readonly company: string;
  readonly domain?: string | undefined;
  readonly ats: AtsKind | 'jsonld';
  readonly slug: string;
  readonly url?: string | undefined;
  readonly discoveredVia: 'directory' | 'crawler' | 'user';
  readonly addedByUserId?: string | undefined;
}

export interface UpsertResult {
  readonly created: number;
  readonly existing: number;
}

/** Persistence port; the Drizzle implementation lives in @autopilot/db (registry.ts). */
export interface RegistryStore {
  upsertBoards(inputs: readonly BoardInput[]): Promise<UpsertResult>;
  /** Companies a user has added (their quota). */
  countAddedBy(userId: string): Promise<number>;
}

/** Slug rule shared with the URL resolver. */
export const SLUG = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
