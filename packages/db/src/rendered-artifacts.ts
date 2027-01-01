/**
 * Rendered resume files (T-704 part 2, docs/design/T-704.md section 7). The API renders the stored
 * draft with the owner's header on first download, seals the file under the user's DEK and records
 * one `artifacts` row per distinct file. Call inside `withUserTx` (RLS), so another user's
 * application reads as absent.
 *
 * Equal input renders equal bytes, so the content hash is the identity: a later download of the
 * same draft and header finds the stored row, while a changed draft or header renders a new file
 * and a new row and the old ones stay for the audit (artifacts are never edited, migration 0026).
 */
import { sql } from 'drizzle-orm';
import { files } from './schema/storage.js';
import type { Tx } from './tx.js';

/** The answer-bank intents the resume header is built from, in display order after the name. */
export const HEADER_INTENTS = ['email', 'phone', 'linkedin_url'] as const;

export interface ResumeRenderInputs extends ResumeHeaderInputs {
  readonly resume: unknown;
  readonly draftVersion: number;
  readonly citedFactIds: readonly string[];
  readonly promptVersion: string | null;
}

export interface ResumeHeaderInputs {
  /** The account's legal name, then the answer bank's `legal_name`; null when neither is set. */
  readonly name: string | null;
  /** Answer-bank values for HEADER_INTENTS that are set, in that order. */
  readonly contact: readonly string[];
  /** The same bank values by name, for the copy an employer receives (T-969). */
  readonly email: string | null;
  readonly phone: string | null;
}

/**
 * The resume header for a person: the account name and the answer bank's contact lines (T-741 D9
 * takes it out of loadResumeRenderInputs so the first resume uses the same header). Call inside
 * `withUserTx`.
 */
export async function loadResumeHeader(tx: Tx, userId: string): Promise<ResumeHeaderInputs> {
  const user = await tx.execute<{ legal_name: string | null }>(sql`
    SELECT legal_name FROM users WHERE id = ${userId}`);
  const bank = await tx.execute<{ key: string; value: string }>(sql`
    SELECT q.key, s.value FROM answers s JOIN question_intents q ON q.id = s.intent_id
     WHERE s.user_id = ${userId} AND s.value IS NOT NULL
       AND q.key IN ('legal_name', ${sql.join(
         HEADER_INTENTS.map((k) => sql`${k}`),
         sql`, `,
       )})`);
  const byKey = new Map(bank.rows.map((r) => [r.key, r.value.trim()]));
  return {
    name: user.rows[0]?.legal_name?.trim() || byKey.get('legal_name') || null,
    contact: HEADER_INTENTS.map((k) => byKey.get(k) ?? '').filter((v) => v !== ''),
    email: byKey.get('email') || null,
    phone: byKey.get('phone') || null,
  };
}

/** Null when the application is not the caller's (RLS) or has no draft yet. */
export async function loadResumeRenderInputs(
  tx: Tx,
  applicationId: string,
): Promise<ResumeRenderInputs | null> {
  const res = await tx.execute<{
    resume: unknown;
    version: number;
    cited: string[] | null;
    prompt_version: string | null;
    user_id: string;
  }>(sql`
    SELECT d.resume, d.version, d.cited_fact_ids AS cited, d.prompt_version, a.user_id
      FROM applications a
      JOIN application_drafts d ON d.application_id = a.id
     WHERE a.id = ${applicationId}`);
  const row = res.rows[0];
  if (row === undefined) return null;
  const header = await loadResumeHeader(tx, row.user_id);
  return {
    resume: row.resume,
    draftVersion: row.version,
    citedFactIds: row.cited ?? [],
    promptVersion: row.prompt_version,
    ...header,
  };
}

export interface StoredArtifact {
  readonly artifactId: string;
  readonly fileId: string;
}

/** The stored file for this exact content, if one was recorded before. */
export async function findRenderedArtifact(
  tx: Tx,
  applicationId: string,
  contentSha256: string,
): Promise<StoredArtifact | null> {
  const res = await tx.execute<{ id: string; file_id: string | null }>(sql`
    SELECT id, file_id FROM artifacts
     WHERE application_id = ${applicationId} AND kind = 'resume'
       AND content_sha256 = ${contentSha256}`);
  const r = res.rows[0];
  return r?.file_id == null ? null : { artifactId: r.id, fileId: r.file_id };
}

export interface RenderedArtifactInput {
  readonly userId: string;
  readonly applicationId: string;
  readonly fileId: string;
  readonly objectKey: string;
  readonly filename: string;
  readonly mime: string;
  readonly sizeBytes: number;
  readonly contentSha256: string;
  readonly factIds: readonly string[];
  readonly promptVersion: string | null;
}

/**
 * Records the sealed object as a files row and its artifacts row, unless another request recorded
 * the same content first (watchdog condition 2). Then this call writes nothing and answers the
 * winner, and the caller deletes the object it uploaded, so no orphan is left.
 */
export async function recordRenderedArtifact(
  tx: Tx,
  input: RenderedArtifactInput,
): Promise<StoredArtifact & { readonly created: boolean }> {
  const won = await tx.execute<{ id: string }>(sql`
    WITH f AS (
      INSERT INTO files (id, user_id, purpose, object_key, original_filename, mime_sniffed,
                         size_bytes, sha256, scan_status, scan_engine_version, dek_encrypted)
      VALUES (${input.fileId}, ${input.userId}, 'artifact', ${input.objectKey}, ${input.filename},
              ${input.mime}, ${input.sizeBytes}, ${input.contentSha256}, 'clean',
              'server-generated', true)
      RETURNING id
    )
    INSERT INTO artifacts (user_id, application_id, kind, file_id, content_sha256, fact_ids,
                           prompt_version)
    SELECT ${input.userId}, ${input.applicationId}, 'resume', f.id, ${input.contentSha256},
           ${`{${[...new Set(input.factIds)].sort().join(',')}}`}::uuid[], ${input.promptVersion}
      FROM f
    ON CONFLICT (application_id, kind, content_sha256) DO NOTHING
    RETURNING id`);
  const id = won.rows[0]?.id;
  if (id !== undefined) return { artifactId: id, fileId: input.fileId, created: true };
  // Lost the race: drop this call's files row (the CTE inserted it) and answer the winner.
  await tx.delete(files).where(sql`${files.id} = ${input.fileId}`);
  const winner = await findRenderedArtifact(tx, input.applicationId, input.contentSha256);
  if (winner === null) throw new Error('rendered artifact conflict without a winner');
  return { ...winner, created: false };
}

/**
 * A rendered resume of this application by its files row (T-704 §8), or null. RLS scopes it to the
 * caller, so another user's file, or another application's, reads as absent.
 */
export async function findResumeArtifactFile(
  tx: Tx,
  applicationId: string,
  fileId: string,
): Promise<{ readonly mime: string; readonly contentSha256: string } | null> {
  const res = await tx.execute<{ mime: string | null; sha: string }>(sql`
    SELECT f.mime_sniffed AS mime, a.content_sha256 AS sha
      FROM artifacts a JOIN files f ON f.id = a.file_id
     WHERE a.application_id = ${applicationId} AND a.kind = 'resume' AND a.file_id = ${fileId}`);
  const r = res.rows[0];
  return r?.mime == null ? null : { mime: r.mime, contentSha256: r.sha };
}
