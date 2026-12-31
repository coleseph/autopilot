/**
 * The listing worker's store (T-968 part 4, docs/design/T-968.md D9 to D12). Every function takes the
 * transaction `withListingTx` opened, so it runs as `autopilot_listing`: it reads checking and listed
 * jobs and their live versions, and every write is a definer of migration 0141 that names the
 * revision and version that were checked. A job that changed in between answers `stale`.
 */
import { sql } from 'drizzle-orm';
import { employerArray, employerRows, type EmployerPayPeriod } from './employer-jobs.js';
import type { Tx } from './tx.js';

export interface ListingPlace {
  readonly id: string;
  readonly region: string | null;
  readonly country: string;
  readonly lat: number;
  readonly lon: number;
}

export interface ListingJob {
  readonly id: string;
  readonly status: 'checking' | 'listed';
  readonly revision: number;
  readonly title: string;
  readonly description: string;
  readonly remotePolicy: 'onsite' | 'hybrid' | 'remote';
  readonly remoteCountries: readonly string[];
  readonly payMinAnnual: number;
  readonly payMaxAnnual: number;
  readonly payCurrency: string;
  readonly payPeriod: EmployerPayPeriod;
  /** Hold codes staff cleared for this very revision; empty once the job changed. */
  readonly cleared: readonly string[];
  readonly version: {
    readonly id: string;
    readonly schema: unknown;
    readonly contentHash: string;
    readonly certifies: boolean;
    readonly selfIdBlock: string | null;
  };
  readonly orgName: string;
  readonly domain: string;
  /** Question ids of this version that the employer gave a reason for. */
  readonly reasoned: readonly string[];
  readonly places: readonly ListingPlace[];
}

export interface ListingFinding {
  readonly code: string;
  readonly rule?: string;
  /** The question id; absent for the job text and the organisation. */
  readonly field?: string;
}

/** Takes up to `limit` jobs to check: waiting ones, then listed ones checked by an older register. */
export async function listingClaim(
  tx: Tx,
  input: { readonly limit: number; readonly register: number },
): Promise<string[]> {
  const rows = await employerRows<{ id: string }>(
    tx,
    sql`SELECT listing_claim(${input.limit}, ${input.register}) AS id`,
  );
  return rows.map((r) => r.id);
}

type JobDb = {
  id: string;
  status: 'checking' | 'listed';
  revision: number;
  title: string;
  description: string;
  remote_policy: ListingJob['remotePolicy'];
  remote_countries: string[];
  pay_min_annual: string;
  pay_max_annual: string;
  pay_currency: string;
  pay_period: EmployerPayPeriod;
  cleared_codes: string[];
  cleared_revision: number | null;
  version_id: string;
  schema: unknown;
  content_hash: string;
  certifies: boolean;
  self_id_block: string | null;
  org_name: string;
  domain: string;
  reasoned: string[];
};

/** Everything the checks read about one job, or null when it is no longer to be checked. */
export async function listingJob(tx: Tx, jobId: string): Promise<ListingJob | null> {
  const [r] = await employerRows<JobDb>(
    tx,
    sql`SELECT j.id, j.status, j.revision, j.title, j.description, j.remote_policy, j.remote_countries,
               j.pay_min_annual::text, j.pay_max_annual::text, j.pay_currency, j.pay_period,
               j.cleared_codes, j.cleared_revision, v.id AS version_id, v.schema, v.content_hash,
               v.certifies, v.self_id_block, c.org_name, c.domain, c.reasoned
          FROM employer_jobs j
          JOIN employer_form_versions v ON v.id = j.live_form_version_id
          CROSS JOIN LATERAL listing_context(j.id) c
         WHERE j.id = ${jobId}`,
  );
  if (r === undefined) return null;
  const places = await employerRows<ListingPlace>(
    tx,
    sql`SELECT id, region, country, lat, lon FROM listing_places(${jobId}::uuid)`,
  );
  return {
    id: r.id,
    status: r.status,
    revision: r.revision,
    title: r.title,
    description: r.description,
    remotePolicy: r.remote_policy,
    remoteCountries: r.remote_countries,
    payMinAnnual: Number(r.pay_min_annual),
    payMaxAnnual: Number(r.pay_max_annual),
    payCurrency: r.pay_currency,
    payPeriod: r.pay_period,
    cleared: r.cleared_revision === r.revision ? r.cleared_codes : [],
    version: {
      id: r.version_id,
      schema: r.schema,
      contentHash: r.content_hash,
      certifies: r.certifies,
      selfIdBlock: r.self_id_block,
    },
    orgName: r.org_name,
    domain: r.domain,
    reasoned: r.reasoned,
    places,
  };
}

/** True when another company already uses this name and none has the organisation's domain. */
export async function listingNameInUse(
  tx: Tx,
  jobId: string,
  normalizedCompany: string,
): Promise<boolean> {
  const [r] = await employerRows<{ taken: boolean }>(
    tx,
    sql`SELECT listing_name_in_use(${jobId}::uuid, ${normalizedCompany}) AS taken`,
  );
  return r?.taken !== false;
}

export type ListingPassResult = 'listed' | 'stale' | 'not_verified' | 'closing_date_past';
const PASSED: readonly string[] = ['listed', 'stale', 'not_verified', 'closing_date_past'];

type Checked = Pick<ListingJob, 'id' | 'revision' | 'version'>;

export async function listingPass(
  tx: Tx,
  job: Checked,
  input: {
    readonly register: number;
    readonly normalizedTitle: string;
    readonly normalizedCompany: string;
    readonly traceId: string;
  },
): Promise<ListingPassResult> {
  const [r] = await employerRows<{ r: string }>(
    tx,
    sql`SELECT listing_pass(${job.id}::uuid, ${job.revision}, ${job.version.id}::uuid, ${input.register},
                            ${input.normalizedTitle}, ${input.normalizedCompany}, ${input.traceId}) AS r`,
  );
  if (r === undefined || !PASSED.includes(r.r)) throw new Error('unexpected listing result');
  return r.r as ListingPassResult;
}

export async function listingHold(
  tx: Tx,
  job: Checked,
  findings: readonly ListingFinding[],
  traceId: string,
): Promise<'held' | 'stale'> {
  const codes = [...new Set(findings.map((f) => f.code))];
  const [r] = await employerRows<{ r: string }>(
    tx,
    sql`SELECT listing_hold(${job.id}::uuid, ${job.revision}, ${job.version.id}::uuid,
                            ${employerArray(codes, 'text')}, ${JSON.stringify(findings)}::jsonb, ${traceId}) AS r`,
  );
  return r?.r === 'held' ? 'held' : 'stale';
}

/** One embedding call of the listing checks. Public job text only, so it belongs to no user. */
export interface ListingEmbedding {
  readonly model: string;
  readonly tokens: number;
  readonly costUsdMicros: number;
  readonly outcome: string;
  readonly transport: string;
  readonly traceId: string;
}

/** The model ledger's row for it (migration 0143): the only thing this role can add to that table. */
export async function listingRecordEmbedding(tx: Tx, row: ListingEmbedding): Promise<void> {
  await tx.execute(sql`SELECT listing_record_embedding(${row.model}, ${row.tokens}, ${row.costUsdMicros},
    ${row.outcome}, ${row.transport}, ${row.traceId})`);
}

/** D12: closes jobs whose closing date has passed. Returns how many. */
export async function listingCloseDue(tx: Tx, limit: number, traceId: string): Promise<number> {
  const [r] = await employerRows<{ n: number }>(
    tx,
    sql`SELECT listing_close_due(${limit}, ${traceId}) AS n`,
  );
  return r?.n ?? 0;
}
