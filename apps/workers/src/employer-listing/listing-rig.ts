/**
 * Tests only (T-968 part 4): a verified organisation whose people publish through the real employer
 * store, the listing worker as its deployed login, and an embedder whose similarities the test sets.
 */
import { randomUUID } from 'node:crypto';
import {
  employerFormSave,
  employerJobClose,
  employerJobCreate,
  employerJobPublish,
  employerJobReopen,
  employerJobUpdate,
  withEmployerTx,
  withListingTx,
  type EmployerJobEdit,
  type Tx,
} from '@autopilot/db';
import { createTestDatabase, loginDatabase, type TestDatabase } from '@autopilot/db/testing';
import { compileNativeForm, RULE_EXAMPLES, type NativeFormDraft } from '@autopilot/intents';
import type { Embedder } from '@autopilot/llm-gateway';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { questionVectors } from './checks.js';
import { runListingTick, type ListingSummary } from './tick.js';

export const TRACE = 'c'.repeat(32);
const PAY = { min: 120_000, max: 150_000, currency: 'USD', period: 'year' } as const;
const PLACES = {
  austin: { id: randomUUID(), name: 'Austin', region: 'US-TX', lat: 30.27, lon: -97.74 },
  fresno: { id: randomUUID(), name: 'Fresno', region: 'US-CA', lat: 36.75, lon: -119.77 },
};
type Question = NativeFormDraft['questions'][number];
export const library = (intent: string): Question => ({
  kind: 'library',
  id: intent.replaceAll('_', '-').slice(0, 40),
  intent,
  required: true,
});
export const custom = (id: string, label: string): Question => ({
  kind: 'custom',
  id,
  type: 'short_text',
  label,
  required: true,
});
export const formOf = (...questions: Question[]): NativeFormDraft => ({
  libraryVersion: 1,
  questions,
  selfId: false,
});

/** `close.set(text, { rule, score })`: the text is that similar to the rule's first example. */
class FakeVectors {
  readonly close = new Map<string, { rule: string; score: number }>();
  readonly seen: string[] = [];
  down = false;
  /** Runs while the questions are being embedded: what an employer does in the meantime. */
  during: (() => Promise<unknown>) | null = null;

  readonly embed: Embedder['embed'] = async (kind, ctx, texts) => {
    if (this.down) throw new Error('the embedder is down');
    // Not for the register's examples: a second tick waits for those, so it would wait for itself.
    if (texts.some((t) => RULE_EXAMPLES.every((e) => e.text !== t))) await this.during?.();
    if (kind !== 'jobText' || ctx.userId !== null) throw new Error('job text only, for nobody');
    const size = RULE_EXAMPLES.length + 1;
    const vectors = texts.map((text) => {
      const v = new Array<number>(size).fill(0);
      const example = RULE_EXAMPLES.findIndex((e) => e.text === text);
      if (example >= 0) {
        v[example] = 1;
        return v;
      }
      this.seen.push(text);
      const near = this.close.get(text);
      if (near !== undefined) v[RULE_EXAMPLES.findIndex((e) => e.rule === near.rule)] = near.score;
      v[size - 1] = Math.sqrt(1 - (near?.score ?? 0) ** 2);
      return v;
    });
    return { vectors, tokens: 1, costUsdMicros: 0 };
  };
}

interface JobRow {
  status: string;
  hold_codes: string[];
  hold_findings: { code: string; rule?: string; field?: string }[];
  job_id: string | null;
  revision: number;
  checked_register_version: number | null;
}
interface PublicRow {
  id: string;
  title: string;
  source_tier: string;
  comp_source: string;
  comp_period: string;
  pay_min: string;
  pay_max: string;
  location: string;
  remote_type: string;
  closed_at: Date | null;
  company: string;
  domain: string;
  schema: { ats: string; source: string; fields: { key: string }[] };
}

export interface ListingRig {
  readonly tdb: TestDatabase;
  readonly org: string;
  readonly domain: string;
  readonly vectors: FakeVectors;
  readonly places: typeof PLACES;
  readonly as: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  readonly publish: (
    edit?: EmployerJobEdit,
    form?: NativeFormDraft,
    title?: string,
  ) => Promise<string>;
  readonly republish: (id: string, form: NativeFormDraft) => Promise<void>;
  readonly edit: (id: string, edit: EmployerJobEdit) => Promise<void>;
  readonly close: (id: string) => Promise<string>;
  readonly reopen: (id: string) => Promise<string>;
  readonly tick: (register?: number) => Promise<ListingSummary>;
  readonly job: (id: string) => Promise<JobRow>;
  readonly publicCopy: (id: string) => Promise<PublicRow | undefined>;
  readonly audits: (id: string) => Promise<string[]>;
}

type Db = Awaited<ReturnType<typeof loginDatabase>>;

/** A new verified organisation per test: the audit trail is append-only. */
async function seedOrg(pool: TestDatabase['pool'], name: string) {
  const who = { org: randomUUID(), user: randomUUID() };
  const domain = `acme-${who.org.slice(0, 8)}.example`;
  await pool.query('INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)', [
    who.user,
    `s${who.user}`,
    `${who.user}@listing.test`,
  ]);
  await pool.query(
    `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, $2, $3, 'verified')`,
    [who.org, name, who.user],
  );
  await pool.query(
    `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
    [who.org, who.user],
  );
  await pool.query(
    `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, verified_at, expires_at)
       VALUES ($1, $2, 'dns', sha256($3), 'verified', now(), now() + interval '14 days')`,
    [who.org, domain, Buffer.from(domain)],
  );
  return { ...who, domain };
}

function readsOf(pool: TestDatabase['pool']): Pick<ListingRig, 'job' | 'publicCopy' | 'audits'> {
  return {
    job: async (id) => {
      const r = await pool.query<JobRow>('SELECT * FROM employer_jobs WHERE id = $1', [id]);
      if (r.rows[0] === undefined) throw new Error('no such job');
      return r.rows[0];
    },
    publicCopy: async (id) =>
      (
        await pool.query<PublicRow>(
          `SELECT j.*, c.name AS company, c.domain, f.schema FROM jobs j
             JOIN companies c ON c.id = j.company_id JOIN form_schemas f ON f.id = j.form_schema_id
            WHERE j.external_id = $1`,
          [id],
        )
      ).rows[0],
    audits: async (id) =>
      (
        await pool.query<{ action: string }>(
          `SELECT action FROM employer_audit_events WHERE subject_id = $1 AND employer_user_id IS NULL
            ORDER BY created_at, id`,
          [id],
        )
      ).rows.map((r) => r.action),
  };
}

function writesOf(
  as: ListingRig['as'],
  who: { org: string; user: string },
): Pick<ListingRig, 'publish' | 'republish' | 'edit' | 'close' | 'reopen'> {
  const store = async (tx: Tx, jobId: string, draft: NativeFormDraft) => {
    await employerFormSave(tx, { orgId: who.org, jobId, updatedBy: who.user, draft }, TRACE);
    const done = await employerJobPublish(tx, { jobId, ...compileNativeForm(draft) }, TRACE);
    if (done.kind !== 'published') throw new Error(done.kind);
  };
  return {
    publish: (edit = {}, form = formOf(library('email')), title = 'Backend engineer') =>
      as(async (tx) => {
        const made = await employerJobCreate(
          tx,
          { orgId: who.org, createdBy: who.user, title },
          TRACE,
        );
        if (made === 'too_many_drafts') throw new Error(made);
        const base = {
          description: 'Build and run our payments service with a small team.',
          placeIds: [PLACES.austin.id],
          pay: PAY,
        };
        await employerJobUpdate(tx, made.id, { ...base, ...edit }, TRACE);
        await store(tx, made.id, form);
        return made.id;
      }),
    republish: (id, form) => as((tx) => store(tx, id, form)),
    edit: (id, edit) =>
      as(async (tx) => {
        if (!(await employerJobUpdate(tx, id, edit, TRACE))) throw new Error('not changed');
      }),
    close: (id) => as((tx) => employerJobClose(tx, id, TRACE)),
    reopen: (id) => as((tx) => employerJobReopen(tx, id, null, TRACE)),
  };
}

/** Registers the suite's hooks; the returned getter gives the current test's rig. */
export function useListingRig(): (orgName?: string) => Promise<ListingRig> {
  let tdb: TestDatabase;
  let employer: Db;
  let listing: Db;
  let vectors: FakeVectors;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    employer = await loginDatabase(tdb, 'employer');
    listing = await loginDatabase(tdb, 'listing');
    for (const p of Object.values(PLACES))
      await tdb.pool.query(
        `INSERT INTO geo_places (id, name, ascii_name, region, country, lat, lon, population)
           VALUES ($1, $2, $2, $3, 'US', $4, $5, 500000)`,
        [p.id, p.name, p.region, p.lat, p.lon],
      );
  });
  afterAll(async () => {
    await tdb.drop();
  });
  beforeEach(async () => {
    vectors = new FakeVectors();
    // Jobs of earlier tests are out of the way, so each tick is about this test's own.
    await tdb.pool.query(`UPDATE employer_orgs SET verification_status = 'lapsed'`);
  });
  return async (orgName = `Acme ${randomUUID().slice(0, 8)}`) => {
    const who = await seedOrg(tdb.pool, orgName);
    const as: ListingRig['as'] = (fn) =>
      withEmployerTx(employer, { employerUserId: who.user, orgId: who.org }, fn);
    const cache = questionVectors(vectors);
    return {
      tdb,
      org: who.org,
      domain: who.domain,
      vectors,
      places: PLACES,
      as,
      ...writesOf(as, who),
      ...readsOf(tdb.pool),
      tick: (register) =>
        runListingTick({
          traceId: () => TRACE,
          withTx: (fn) => withListingTx(listing, fn),
          vectors: cache,
          ...(register === undefined ? {} : { register }),
        }),
    };
  };
}
