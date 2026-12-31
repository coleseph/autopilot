/**
 * The listing tick (T-968 part 4, docs/design/T-968.md D9 to D12). Closes the jobs whose closing date
 * has passed, then takes up the published jobs that wait for their checks and the listed ones that an
 * older register checked. A job that passes is listed; one that needs a person is held and its public
 * copy comes down; one whose check failed stays as it was and comes round again. Each step is one
 * short transaction as `autopilot_listing`, and the embedder is called outside all of them.
 */
import { cleanTitle, normalizeCompanyName } from '@autopilot/core';
import {
  listingClaim,
  listingCloseDue,
  listingHold,
  listingJob,
  listingNameInUse,
  listingPass,
  type ListingPassResult,
  type Tx,
} from '@autopilot/db';
import { QUESTION_RULES_VERSION } from '@autopilot/intents';
import { defineCounter } from '@autopilot/observability';
import { checkListing, type QuestionVectors } from './checks.js';

export const listingChecks = defineCounter({
  name: 'employer.listing_checks',
  description: 'Employer jobs taken up by the listing worker, by result',
  unit: '1',
  attributes: ['outcome'],
  outcomes: ['listed', 'held', 'stale', 'not_verified', 'closing_date_past', 'gone', 'error'],
});

export interface ListingPorts {
  /** The worker's current trace id, stamped on every audit row (D14). */
  readonly traceId: () => string;
  /** One transaction as `autopilot_listing` (`withListingTx`). */
  readonly withTx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly vectors: QuestionVectors;
  /** The register's version; a parameter so a re-check can be tested. */
  readonly register?: number;
}

type Outcome = ListingPassResult | 'held' | 'gone' | 'error';
export type ListingSummary = Readonly<Record<Outcome | 'closed', number>>;

const CLOSE_LIMIT = 500;

async function checkOne(ports: ListingPorts, jobId: string, register: number): Promise<Outcome> {
  const read = await ports.withTx(async (tx) => {
    const job = await listingJob(tx, jobId);
    if (job === null) return null;
    const company = normalizeCompanyName(job.orgName);
    return { job, company, nameInUse: await listingNameInUse(tx, jobId, company) };
  });
  if (read === null) return 'gone';
  const { job, company, nameInUse } = read;
  const findings = await checkListing(job, { nameInUse, vectors: ports.vectors });
  const traceId = ports.traceId();
  return ports.withTx((tx) =>
    findings.length > 0
      ? listingHold(tx, job, findings, traceId)
      : listingPass(tx, job, {
          register,
          normalizedTitle: cleanTitle(job.title).toLowerCase(),
          normalizedCompany: company,
          traceId,
        }),
  );
}

/** One round. A job that throws is counted and left for the next claim, never retried in a loop. */
export async function runListingTick(
  ports: ListingPorts,
  options: { readonly limit?: number } = {},
): Promise<ListingSummary> {
  const register = ports.register ?? QUESTION_RULES_VERSION;
  const n: Record<Outcome | 'closed', number> = {
    listed: 0,
    held: 0,
    stale: 0,
    not_verified: 0,
    closing_date_past: 0,
    gone: 0,
    error: 0,
    closed: 0,
  };
  n.closed = await ports.withTx((tx) => listingCloseDue(tx, CLOSE_LIMIT, ports.traceId()));
  const ids = await ports.withTx((tx) =>
    listingClaim(tx, { limit: options.limit ?? 20, register }),
  );
  for (const id of ids) {
    let outcome: Outcome = 'error';
    try {
      outcome = await checkOne(ports, id, register);
    } catch {
      // Counted below; the claim's two-minute wait is the retry.
    }
    n[outcome] += 1;
    listingChecks.add(1, { outcome });
  }
  return n;
}
