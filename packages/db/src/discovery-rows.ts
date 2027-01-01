/** The rows of the bulk job upsert (discovery.ts): one per posting, in the columns it writes. */
import { TermsFlagsSchema, type EmploymentType, type TermsFlags } from '@autopilot/contracts';
import { storedDescription, upsertHashes } from '@autopilot/core';
import { createHash } from 'node:crypto';
import { employmentColumns } from './job-upsert-columns.js';
import { int4OrNull } from './pay.js';

export interface DiscoveredJob {
  readonly externalId: string;
  readonly canonicalUrl: string;
  readonly title: string;
  readonly location?: string | undefined;
  readonly remoteType?: 'onsite' | 'hybrid' | 'remote' | undefined;
  readonly compMin?: number | undefined;
  readonly compMax?: number | undefined;
  readonly compCurrency?: string | undefined;
  /** T-830: the type the hiring system states. */
  readonly employmentType?: EmploymentType | undefined;
  readonly descriptionText?: string | undefined;
  readonly postedAt?: Date | undefined;
  readonly termsFlags: TermsFlags;
  /** T-714 §4: hash of the list entry this detail was built from. */
  readonly listingHash?: string | undefined;
}

const sha256Hex = (text: string): string => createHash('sha256').update(text).digest('hex');

/** One row per posting for the bulk upsert: a posting listed twice keeps its last entry. */
export function discoveredRows(jobs: readonly DiscoveredJob[]) {
  const byId = new Map<string, DiscoveredJob>();
  for (const job of jobs) {
    byId.delete(job.externalId);
    byId.set(job.externalId, job);
  }
  return [...byId.values()].map((job) => {
    const terms = TermsFlagsSchema.parse(job.termsFlags);
    const description = storedDescription(job.descriptionText);
    const hashes = upsertHashes(
      {
        title: job.title,
        locations: job.location === undefined || job.location === '' ? [] : [job.location],
        description,
        comp: { min: job.compMin, max: job.compMax, currency: job.compCurrency },
      },
      sha256Hex,
    );
    return {
      external_id: job.externalId,
      canonical_url: job.canonicalUrl,
      title: job.title,
      location: job.location ?? null,
      remote_type: job.remoteType ?? null,
      // T-822: the bigint columns always carry the pay; the 32-bit ones only a figure that fits.
      pay_min: job.compMin ?? null,
      pay_max: job.compMax ?? null,
      comp_min: int4OrNull(job.compMin),
      comp_max: int4OrNull(job.compMax),
      comp_currency: job.compCurrency ?? null,
      ...employmentColumns(job),
      description_text: description,
      posted_at: job.postedAt?.toISOString() ?? null,
      terms_flags: terms,
      normalized_title: hashes.normalizedTitle,
      description_hash: hashes.descriptionHash,
      content_hash: hashes.contentHash,
      listing_hash: job.listingHash ?? null,
    };
  });
}
