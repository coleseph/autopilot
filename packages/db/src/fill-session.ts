/**
 * Reads behind an extension fill session (T-408 §6) and the posting -> application lookup.
 *
 * Call inside withUserTx (RLS). Nothing here decrypts: S3 ciphertext is returned to the caller,
 * which holds the user's key, decrypts only what the plan needs and audits each read
 * (`answers.s3_fill_read`). Answer references use one of these forms (T-404 resolver refs):
 *
 * - `answer:<uuid>`   a row of `answers` (account-level and shared answers; S3 in enc_value)
 * - `override:<uuid>` a row of `profile_answer_overrides` (never ciphertext, T-202)
 * - `account:<field>` a column of `users`: email, legal_name or phone
 * - `mail_address:<uuid>` one of the person's addresses for employers' replies (T-1014); sealed
 * - `jobs_email:<uuid>`   the account's address with the tag of this profile (ADR-0005, T-1014)
 * - `file:<uuid>`     a clean `files` row of purpose resume (uploaded by bytes, never in the plan)
 */
import { jobsAddress } from '@autopilot/core';
import type { FieldRef } from '@autopilot/crypto';
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { mailAddressRef } from './mail-addresses.js';
import { answers } from './schema/answers.js';
import { questionIntents } from './schema/catalog.js';
import { savedLinks } from './schema/company-pages.js';
import { users } from './schema/identity.js';
import { mailAddresses } from './schema/mail-addresses.js';
import { profileAnswerOverrides, profiles } from './schema/profiles.js';
import { files } from './schema/storage.js';
import { FORM_USABLE_J } from './crawl-detail.js';
import type { Tx } from './tx.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const ACCOUNT_FIELDS = ['email', 'legal_name', 'phone'] as const;
export type AccountField = (typeof ACCOUNT_FIELDS)[number];

const ROW_KINDS = ['answer', 'override', 'file', 'mail_address', 'jobs_email'] as const;
type RowKind = (typeof ROW_KINDS)[number];

export type ParsedRef =
  | { readonly kind: RowKind; readonly id: string }
  | { readonly kind: 'account'; readonly field: AccountField };

/** Parses a stored answer reference; null for anything not in the forms above. */
export function parseAnswerRef(ref: string): ParsedRef | null {
  const i = ref.indexOf(':');
  if (i < 0) return null;
  const kind = ref.slice(0, i);
  const rest = ref.slice(i + 1);
  if (kind === 'account') {
    const field = ACCOUNT_FIELDS.find((f) => f === rest);
    return field === undefined ? null : { kind, field };
  }
  const row = ROW_KINDS.find((k) => k === kind);
  return row === undefined || !UUID.test(rest) ? null : { kind: row, id: rest.toLowerCase() };
}

export type Sensitivity = 'S0' | 'S1' | 'S2' | 'S3';
const sensitivityOf = (s: string | null): Sensitivity =>
  s === 'S0' || s === 'S1' || s === 'S2' ? s : 'S3'; // unknown fails closed to S3

export interface RefRow {
  readonly ref: string;
  readonly intentKey: string;
  readonly sensitivity: Sensitivity;
  /** Plain value (S0-S2), or null when the value is encrypted. */
  readonly value: string | null;
  /** Ciphertext and the place it is bound to: an `answers` row (S3) or a `mail_addresses` row (S2). */
  readonly enc: { readonly at: FieldRef; readonly ciphertext: Uint8Array } | null;
}

export interface FileRow {
  readonly ref: string;
  readonly fileId: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
}

async function answerRefRows(tx: Tx, userId: string, ids: string[]): Promise<RefRow[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      id: answers.id,
      key: questionIntents.key,
      sensitivity: questionIntents.sensitivity,
      value: answers.value,
      enc: answers.encValue,
    })
    .from(answers)
    .innerJoin(questionIntents, eq(answers.intentId, questionIntents.id))
    .where(and(eq(answers.userId, userId), inArray(answers.id, ids)));
  return rows.map((r) => ({
    ref: `answer:${r.id}`,
    intentKey: r.key,
    sensitivity: sensitivityOf(r.sensitivity),
    value: r.enc === null ? r.value : null,
    enc:
      r.enc === null
        ? null
        : {
            at: { userId, table: 'answers', column: 'enc_value', rowId: r.id },
            ciphertext: r.enc,
          },
  }));
}

async function overrideRefRows(tx: Tx, userId: string, ids: string[]): Promise<RefRow[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      id: profileAnswerOverrides.id,
      key: questionIntents.key,
      sensitivity: questionIntents.sensitivity,
      value: profileAnswerOverrides.value,
    })
    .from(profileAnswerOverrides)
    .innerJoin(questionIntents, eq(profileAnswerOverrides.intentId, questionIntents.id))
    .where(and(eq(profileAnswerOverrides.userId, userId), inArray(profileAnswerOverrides.id, ids)));
  // An override never carries S3 (T-202); if the intent says S3, leave it out (fail closed).
  return rows.flatMap((r) =>
    sensitivityOf(r.sensitivity) === 'S3' || r.value === null
      ? []
      : [
          {
            ref: `override:${r.id}`,
            intentKey: r.key,
            sensitivity: sensitivityOf(r.sensitivity),
            value: r.value,
            enc: null,
          },
        ],
  );
}

async function accountRefRows(
  tx: Tx,
  userId: string,
  wanted: { ref: string; field: AccountField }[],
): Promise<RefRow[]> {
  if (wanted.length === 0) return [];
  const [u] = await tx
    .select({ email: users.email, legal_name: users.legalName, phone: users.phone })
    .from(users)
    .where(eq(users.id, userId));
  if (u === undefined) return [];
  return wanted.flatMap(({ ref, field }) => {
    const value = u[field];
    return value === null || value === ''
      ? []
      : [{ ref, intentKey: field, sensitivity: 'S2' as const, value, enc: null }];
  });
}

const EMAIL = { intentKey: 'email', sensitivity: 'S2' } as const;

/** The addresses for employers' replies. One that was closed takes no mail, so it fills nothing. */
async function mailAddressRows(tx: Tx, userId: string, ids: string[]): Promise<RefRow[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ id: mailAddresses.id, enc: mailAddresses.encAddress })
    .from(mailAddresses)
    .where(
      and(
        eq(mailAddresses.userId, userId),
        inArray(mailAddresses.id, ids),
        eq(mailAddresses.way, 'application'),
        ne(mailAddresses.state, 'closed'),
      ),
    );
  return rows.map((r) => ({
    ref: `mail_address:${r.id}`,
    ...EMAIL,
    value: null,
    enc: { at: mailAddressRef(userId, r.id), ciphertext: r.enc },
  }));
}

/** The account's address with each profile's own tag, or `+jobs` when the profile has none. */
async function jobsEmailRows(tx: Tx, userId: string, ids: string[]): Promise<RefRow[]> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select({ id: profiles.id, email: users.email, tagged: profiles.contactEmailOverride })
    .from(profiles)
    .innerJoin(users, eq(users.id, profiles.userId))
    .where(and(eq(profiles.userId, userId), inArray(profiles.id, ids)));
  return rows.map((r) => ({
    ref: `jobs_email:${r.id}`,
    ...EMAIL,
    value: r.tagged ?? jobsAddress(r.email),
    enc: null,
  }));
}

/** Loads the rows behind value references. Unknown, foreign or malformed refs are left out. */
export async function loadRefRows(
  tx: Tx,
  userId: string,
  refs: readonly string[],
): Promise<RefRow[]> {
  const parsed = [...new Set(refs)].flatMap((ref) => {
    const p = parseAnswerRef(ref);
    return p === null ? [] : [{ ref, p }];
  });
  const ids = (k: RowKind) => parsed.flatMap((x) => (x.p.kind === k ? [x.p.id] : []));
  const account = parsed.flatMap((x) =>
    x.p.kind === 'account' ? [{ ref: x.ref, field: x.p.field }] : [],
  );
  return [
    ...(await answerRefRows(tx, userId, ids('answer'))),
    ...(await overrideRefRows(tx, userId, ids('override'))),
    ...(await accountRefRows(tx, userId, account)),
    ...(await mailAddressRows(tx, userId, ids('mail_address'))),
    ...(await jobsEmailRows(tx, userId, ids('jobs_email'))),
  ];
}

/** Clean resume files behind `file:` refs, as handles (no bytes, no object key). */
export async function loadFileRows(
  tx: Tx,
  userId: string,
  refs: readonly string[],
): Promise<FileRow[]> {
  const ids = [...new Set(refs)].flatMap((r) => {
    const p = parseAnswerRef(r);
    return p?.kind === 'file' ? [p.id] : [];
  });
  if (ids.length === 0) return [];
  const rows = await tx
    .select({
      id: files.id,
      name: files.originalFilename,
      mime: files.mimeSniffed,
      size: files.sizeBytes,
    })
    .from(files)
    .where(
      and(
        eq(files.userId, userId),
        inArray(files.id, ids),
        eq(files.purpose, 'resume'),
        eq(files.scanStatus, 'clean'),
      ),
    );
  return rows.flatMap((r) =>
    r.mime === null || r.size === null
      ? []
      : [
          {
            ref: `file:${r.id}`,
            fileId: r.id,
            name: (r.name ?? 'resume').slice(0, 255),
            mimeType: r.mime,
            size: r.size,
          },
        ],
  );
}

export interface PostingKey {
  readonly ats: string;
  readonly board: string;
  readonly jobId: string;
}

export interface FillApplication {
  readonly id: string;
  readonly state: string;
  readonly lane: string | null;
  readonly profileId: string | null;
  readonly formSchemaId: string | null;
  /** The stored FormSchema JSON (unparsed), or null when none was recorded. */
  readonly schema: unknown;
}

/**
 * The user's newest application for a posting, matched by ATS, board slug and the job's external
 * id. RLS and the explicit user filter both scope it; another user's application is never found.
 */
export async function findApplicationForPosting(
  tx: Tx,
  userId: string,
  posting: PostingKey,
): Promise<FillApplication | null> {
  const res = await tx.execute<{
    id: string;
    state: string;
    lane: string | null;
    profile_id: string | null;
    form_schema_id: string | null;
    schema: unknown;
  }>(sql`
    SELECT a.id, a.state, a.lane, a.profile_id, fs.id AS form_schema_id, fs.schema
      FROM applications a
      JOIN jobs j ON j.id = a.job_id
      JOIN company_boards b ON b.id = j.board_id
      -- T-821 D8: a form the crawl has not read for the listing now stored is not used; the
      -- extension then reads the form from the page itself.
      LEFT JOIN form_schemas fs ON fs.id = j.form_schema_id AND ${FORM_USABLE_J}
     WHERE a.user_id = ${userId}
       AND a.ats = ${posting.ats}
       AND b.ats = ${posting.ats}
       AND lower(b.slug) = lower(${posting.board})
       AND j.external_id = ${posting.jobId}
     ORDER BY a.created_at DESC, a.id DESC
     LIMIT 1`);
  const r = res.rows[0];
  if (r === undefined) return null;
  return {
    id: r.id,
    state: r.state,
    lane: r.lane,
    profileId: r.profile_id,
    formSchemaId: r.form_schema_id,
    schema: r.schema,
  };
}

/** Saves a link (URL and title only, AB-09). The same URL saved again returns the first row. */
export async function saveLink(
  tx: Tx,
  userId: string,
  url: string,
  title: string,
): Promise<{ id: string; created: boolean }> {
  const [existing] = await tx
    .select({ id: savedLinks.id })
    .from(savedLinks)
    .where(and(eq(savedLinks.userId, userId), eq(savedLinks.url, url)))
    .orderBy(desc(savedLinks.createdAt))
    .limit(1);
  if (existing) return { id: existing.id, created: false };
  const [row] = await tx
    .insert(savedLinks)
    .values({ userId, url, title })
    .returning({ id: savedLinks.id });
  if (row === undefined) throw new Error('saved_links insert returned no row');
  return { id: row.id, created: true };
}

/**
 * Records a FormSchema in the global `form_schemas` table (worker role; the API may only read it)
 * and points the job at it. Idempotent on (ats, signature, version). The schema holds field
 * labels and options only, never values (TM-EXT-05).
 */
export async function recordFormSchema(
  tx: Tx,
  input: {
    readonly jobId: string;
    readonly ats: string;
    readonly signature: string;
    readonly source: 'api' | 'dom';
    readonly schema: unknown;
  },
): Promise<string> {
  const res = await tx.execute<{ id: string }>(sql`
    WITH ins AS (
      INSERT INTO form_schemas (ats, signature, schema, source, version)
      VALUES (${input.ats}, ${input.signature}, ${JSON.stringify(input.schema)}::jsonb, ${input.source}, 1)
      ON CONFLICT (ats, signature, version) DO NOTHING
      RETURNING id)
    SELECT id FROM ins
    UNION ALL
    SELECT id FROM form_schemas WHERE ats = ${input.ats} AND signature = ${input.signature} AND version = 1
    LIMIT 1`);
  // Another writer's row, committed while the insert above waited for it, is invisible to that
  // statement: its snapshot is older. A second statement sees it (found by the T-832 rehearsal).
  const id =
    res.rows[0]?.id ??
    (
      await tx.execute<{ id: string }>(
        sql`SELECT id FROM form_schemas WHERE ats = ${input.ats} AND signature = ${input.signature} AND version = 1`,
      )
    ).rows[0]?.id;
  if (id === undefined) throw new Error('form_schemas upsert returned no row');
  await tx.execute(
    sql`UPDATE jobs SET form_schema_id = ${id} WHERE id = ${input.jobId} AND form_schema_id IS DISTINCT FROM ${id}`,
  );
  return id;
}

/**
 * Discovery's write (T-408 §5, found missing by T-728): the form schema a board listing carried,
 * stored with `recordFormSchema` against the job that listing produced. Worker role, inside the
 * listing's own transaction. Returns false when the board has no such job.
 */
export async function recordPostingFormSchema(
  tx: Tx,
  input: {
    readonly boardId: string;
    readonly externalId: string;
    readonly ats: string;
    readonly signature: string;
    readonly schema: unknown;
  },
): Promise<boolean> {
  const res = await tx.execute<{ id: string }>(
    sql`SELECT id FROM jobs WHERE board_id = ${input.boardId} AND external_id = ${input.externalId}`,
  );
  const jobId = res.rows[0]?.id;
  if (jobId === undefined) return false;
  await recordFormSchema(tx, {
    jobId,
    ats: input.ats,
    signature: input.signature,
    source: 'api',
    schema: input.schema,
  });
  return true;
}
