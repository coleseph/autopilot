import type { SourceIdentity } from '../registry/identity.js';

/** One sighting of a source by a finder. The key and its address always come from `sourceOf`. */
export interface FinderProposal {
  readonly source: SourceIdentity;
  /**
   * Where it was seen: a homepage or a posting with no query and no fragment (`evidenceOf`), or
   * the index request we made ourselves, whose query is our own pattern and page number.
   */
  readonly evidenceUrl?: string | undefined;
  readonly companyHint?: string | undefined;
  /** It came from a person's submission. The person is never carried along. */
  readonly foundByUser?: boolean | undefined;
}

/** What one step of a finder gives back: what it saw and where the next step starts. */
export interface FinderStep<C> {
  readonly proposals: readonly FinderProposal[];
  readonly cursor: C;
  /** The finder has nothing more to read for now. */
  readonly done: boolean;
}

/** An address reduced to what may be stored as evidence: https, no credentials, query or fragment. */
export function evidenceOf(address: string): string | undefined {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  const plain = `https://${url.hostname}${url.pathname}`;
  return plain.length <= 2048 ? plain : undefined;
}
