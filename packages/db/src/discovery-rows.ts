/** The rows of the bulk job upsert (discovery.ts): one per posting, in the columns it writes. */
import { TermsFlagsSchema, type EmploymentType, type TermsFlags } from '@autopilot/contracts';
import { annualize, cents, storedDescription, upsertHashes } from '@autopilot/core';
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
  /** T-830: how the posting wrote `compMin` / `compMax`; a year when absent. */
  readonly payPeriod?: 'year' | 'month' | 'hour' | undefined;
  /** T-830: the type the hiring system states. */
  readonly employmentType?: EmploymentType | undefined;
  readonly descriptionText?: string | undefined;
  readonly postedAt?: Date | undefined;
  readonly termsFlags: TermsFlags;
  /** T-714 §4: hash of the list entry this detail was built from. */
  readonly listingHash?: string | undefined;
}

/**
 * T-830: the pay columns of one posting. The figures arrive as the posting wrote them; the yearly
 * columns hold the documented conversion (`annualize`), `comp_period` says it was computed and the
 * `pay_orig_*` columns keep the figures as written. A yearly figure needs none of the three.
 */
function payColumns(job: DiscoveredJob) {
  const period = job.payPeriod === 'hour' || job.payPeriod === 'month' ? job.payPeriod : null;
  const yearly = (v: number | undefined): number | null =>
    v === undefined ? null : period === null ? v : annualize(v, period);
  const paid = job.compMin !== undefined && job.compMax !== undefined && period !== null;
  return {
    // T-822: the bigint columns always carry the pay; the 32-bit ones only a figure that fits.
    pay_min: yearly(job.compMin),
    pay_max: yearly(job.compMax),
    comp_min: int4OrNull(yearly(job.compMin)),
    comp_max: int4OrNull(yearly(job.compMax)),
    comp_period: paid ? period : null,
    pay_orig_min: paid ? cents(job.compMin ?? 0) : null,
    pay_orig_max: paid ? cents(job.compMax ?? 0) : null,
  };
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
      ...payColumns(job),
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
