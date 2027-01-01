/** Domain: discovery, what belongs to one job besides its own row: requirements, knockouts, embeddings. */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  halfvec,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { EMBEDDING_DIMENSIONS, pk, timestamps } from './columns.js';
import { jobs } from './discovery.js';

/** job_requirements (global, T-306). Retention: with the job. */
export const jobRequirements = pgTable(
  'job_requirements',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    kind: text('kind').notNull(), // S0
    text: text('text'), // S0 U
    importance: doublePrecision('importance'), // S0
    route: text('route').notNull(), // S0
    promptVersion: text('prompt_version'), // S0
    required: boolean('required').default(true).notNull(), // S0
    years: integer('years'), // S0
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    index('job_requirements_job_idx').on(t.jobId),
    check(
      'job_requirements_kind_ck',
      sql`${t.kind} in ('skill', 'experience', 'education', 'certification', 'language', 'authorization', 'other')`,
    ),
  ],
);

/** job_knockouts (global, T-306). Retention: with the job. */
export const jobKnockouts = pgTable(
  'job_knockouts',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    kind: text('kind').notNull(), // S0
    text: text('text'), // S0 U
    confidence: doublePrecision('confidence'), // S0
    quoteStart: integer('quote_start'), // S0
    quoteEnd: integer('quote_end'), // S0
    detail: text('detail'), // S0 U
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    index('job_knockouts_job_idx').on(t.jobId),
    check(
      'job_knockouts_kind_ck',
      sql`${t.kind} in ('citizenship', 'clearance', 'licence', 'on_site', 'no_sponsorship', 'other')`,
    ),
  ],
);

/** job_embeddings (global, T-308). Retention: with the job. */
export const jobEmbeddings = pgTable(
  'job_embeddings',
  {
    id: pk(),
    jobId: uuid('job_id').references(() => jobs.id), // S0
    model: text('model').notNull(), // S0
    vector: vector('vector', { dimensions: EMBEDDING_DIMENSIONS }), // S0
    // T-886: the same vector at half precision, kept in the row itself (STORAGE PLAIN, set in the
    // migration). The exact search over one area's jobs reads it; the full vector lives out of line
    // and costs several page reads a job. The database fills it, no writer sets it.
    half: halfvec('half', { dimensions: EMBEDDING_DIMENSIONS }).generatedAlwaysAs(
      sql`("vector")::halfvec(1024)`,
    ), // S0
    contentHash: text('content_hash'), // S0
    ...timestamps(),
  },
  (t) => [
    uniqueIndex('job_embeddings_job_model_key').on(t.jobId, t.model),
    // T-831: built with ef_construction 200; the default 64 keeps recall at 200 under 0.95.
    index('job_embeddings_vector_ef200_idx')
      .using('hnsw', t.vector.op('vector_cosine_ops'))
      .with({ m: 16, ef_construction: 200 }),
  ],
);
