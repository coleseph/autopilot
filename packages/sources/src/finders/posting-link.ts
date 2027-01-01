/**
 * The posting-link finder (T-971 D3). It fetches nothing: it reads addresses already in our data
 * and proposes the sources they name.
 *
 * - The address of a posting that came through a feed reader, when it points at a hiring-system
 *   board. A feed's own pages are never a source.
 * - An address a person submitted that was turned down as not a board. Only the key is kept: the
 *   evidence is the address built from the key, so nothing the person typed (a query, a token,
 *   credentials) is stored, and the person is not carried along at all.
 */
import { sourceOf } from '../registry/identity.js';
import type { FinderProposal } from './types.js';

/** A board named by the address of a feed posting. */
export function proposalOfFeedAddress(address: string): FinderProposal | undefined {
  const source = sourceOf(address);
  if (source?.kind !== 'ats') return undefined;
  return { source, evidenceUrl: source.url, companyHint: source.slug };
}

/** A source named by a person's declined submission. */
export function proposalOfSubmission(address: string): FinderProposal | undefined {
  const source = sourceOf(address);
  if (source === null) return undefined;
  return { source, evidenceUrl: source.url, foundByUser: true };
}

export interface PostingLinkCursor {
  /** The last feed posting read (jobs.id); null before the first. */
  readonly job: string | null;
  /** The last declined submission read; null before the first. */
  readonly page: string | null;
  /** When that submission was decided, as the database wrote it; read in order of decision. */
  readonly pageAt: string | null;
}

export function isPostingLinkCursor(value: unknown): value is PostingLinkCursor {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  const id = (v: unknown): boolean => v === null || typeof v === 'string';
  return (
    id(c['job']) &&
    id(c['page']) &&
    id(c['pageAt']) &&
    (c['page'] === null) === (c['pageAt'] === null)
  );
}
