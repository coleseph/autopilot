/**
 * Resume import workflow (T-203, docs/design/T-203.md section 3.1). Started from outbox topic
 * `workflow.resume_import`; the workflow id is the outbox idempotency key.
 *
 * Steps (each idempotent: it reads the import's status first and returns early if it already ran):
 *
 * 1. `load`: the import and its file under the owner's RLS scope. The file must be a clean resume
 *    owned by the import's owner, else `failed/file_not_ready`.
 * 2. `extract_store`: file bytes (worker credentials) to the sandbox, then normalize, check length,
 *    run the local name check, encrypt and store the text. A text this user already imported ends
 *    the import as `done` with `duplicate_of`.
 * 3. `parse_merge`: decrypt, redact, `parseResume` through the gateway, validate every quote in
 *    code, plan the merge and apply it in one transaction, then audit `resume.import`.
 *
 * Keys (ADR-0026 amendment): the general worker never holds the user's DEK. Step 2 stages the text
 * under a fresh per-import key from the import CMK and stores only the wrapped key; step 3 unwraps
 * it the same way. The API only opens it to show sources during the 24-hour review, and the
 * `workflow.resume_import_purge` row queued with the staging drops the text after 24 hours.
 *
 * DBOS checkpoints each step's return value in its system tables, so steps return ids, codes and
 * counts only. Resume text and model output stay inside a step (TM-DB-06). That is why parsing and
 * merging share a step, unlike the design's separate `parse`/`validate`/`merge`: a crash between the
 * model call and the merge re-runs the call instead of checkpointing its output.
 */
import { createHash } from 'node:crypto';
import type { StagingKey } from '@autopilot/crypto';
import {
  checkResumeName,
  findResumeName,
  normalizeResumeText,
  planMerge,
  redactForModel,
  validateProposal,
  NORMALIZER_VERSION,
  normalizeFactText,
} from '@autopilot/core';
import {
  applyMerge,
  decryptField,
  encryptField,
  findDuplicateImport,
  finishImport,
  loadAccountNames,
  loadBank,
  loadImportSource,
  loadImportText,
  purgeStagedImportText,
  resumeTextRef,
  setImportStatus,
  storeImportText,
  type DataAccess,
  type MergeInput,
  type ResumeImportError,
  type Tx,
} from '@autopilot/db';
import { isLlmError, parseResume, type Gateway } from '@autopilot/llm-gateway';
import { currentOrigin, writeAudit } from '@autopilot/observability';
import { DBOS } from '@dbos-inc/dbos-sdk';
import { z } from 'zod';
import { defineWorkflow } from '../workflows/define.js';
import { step } from '../workflows/steps.js';
import { ResumeFileRefused } from './errors.js';
import type { ExtractResult, FileKind } from './sandbox/result.js';

/** Below this many characters a resume is empty; above, too long for one parse (section 3.1). */
export const MIN_TEXT = 200;
export const MAX_TEXT = 60_000;

export interface ResumeImportDeps {
  readonly data: DataAccess;
  /** Per-import staging keys under the import CMK (never the user's DEK). */
  readonly importKeys: {
    create(userId: string, importId: string): Promise<{ key: StagingKey; wrapped: Uint8Array }>;
    open(userId: string, importId: string, wrapped: Uint8Array): Promise<StagingKey>;
  };
  /** The stored object's bytes (clean bucket, decrypted if the file is DEK-encrypted). */
  readonly readFile: (file: {
    id: string;
    userId: string;
    objectKey: string;
    dekEncrypted: boolean;
  }) => Promise<Uint8Array>;
  /** The sandbox: the local child process in dev and tests, the no-egress Lambda in production. */
  readonly extract: (bytes: Uint8Array, kind: FileKind) => Promise<ExtractResult>;
  readonly gateway: Gateway;
}

export const ResumeImportInput = z.object({ importId: z.uuid(), userId: z.uuid() });
export type ResumeImportInput = z.infer<typeof ResumeImportInput>;

export type ResumeImportOutcome =
  | { status: 'review'; stats: Record<string, number> }
  | { status: 'done'; duplicateOf: string }
  | { status: 'failed'; error: ResumeImportError };

const TEXT_REF = resumeTextRef;

const MIME_KIND: Readonly<Record<string, FileKind>> = {
  'application/pdf': 'pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
};

class StepFailure extends Error {
  constructor(readonly code: ResumeImportError) {
    super(code);
  }
}

/** Expected failures become a code result (no retry); anything else throws and is retried. */
async function coded<T>(fn: () => Promise<T>): Promise<T | { error: ResumeImportError }> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof StepFailure) return { error: err.code };
    if (err instanceof ResumeFileRefused) return { error: 'file_not_ready' };
    throw err;
  }
}

function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/** Decrypts the stored resume text and destroys the key in every case. */
function decryptImportText(
  key: Parameters<typeof decryptField>[0],
  input: ResumeImportInput,
  enc: Parameters<typeof decryptField>[2],
): string {
  try {
    return decryptField<string>(key, TEXT_REF(input.userId, input.importId), enc);
  } finally {
    key.destroy();
  }
}

/** The counts an import records when it reaches review. */
function importStats(
  proposed: {
    roles: number;
    facts: number;
    factsDropped: number;
    factsRewritten: number;
  },
  merged: { itemsNew: number; itemsMatched: number; factsNew: number; factsMatched: number },
) {
  return {
    roles: proposed.roles,
    facts: proposed.facts,
    facts_dropped: proposed.factsDropped,
    facts_rewritten: proposed.factsRewritten,
    items_new: merged.itemsNew,
    items_matched: merged.itemsMatched,
    facts_new: merged.factsNew,
    facts_matched: merged.factsMatched,
  };
}

/** `variant` only lets tests register several copies with different deps in one process. */
export function registerResumeImport(deps: ResumeImportDeps, variant?: string) {
  const sys = <T>(input: ResumeImportInput, name: string, fn: (tx: Tx) => Promise<T>) =>
    deps.data.withSystemTx(
      {
        scope: 'workflow_step',
        userId: input.userId,
        reason: `workflow ${DBOS.workflowID ?? ''} resume_import.${name}`.trim(),
        trace: currentOrigin(),
      },
      fn,
    );

  const fail = (input: ResumeImportInput, code: ResumeImportError) =>
    step('fail', () =>
      sys(input, 'fail', (tx) => setImportStatus(tx, input.importId, 'failed', code)),
    );

  /** Step 1. Returns the file kind, or a failure code. */
  const load = (input: ResumeImportInput) =>
    step('load', () =>
      sys(input, 'load', async (tx) => {
        const src = await loadImportSource(tx, input.importId);
        if (src?.userId !== input.userId) return { skip: true as const };
        if (src.status !== 'queued' && src.status !== 'extracting') return { skip: true as const };
        const f = src.file;
        const kind = f ? MIME_KIND[f.mimeSniffed ?? ''] : undefined;
        // A DEK-encrypted object cannot be read here: the general role holds no user DEK.
        if (
          !f ||
          f.purpose !== 'resume' ||
          f.scanStatus !== 'clean' ||
          f.ownerId !== src.userId ||
          f.dekEncrypted
        )
          return { error: 'file_not_ready' as const };
        if (kind === undefined) return { error: 'unsupported_file' as const };
        await setImportStatus(tx, input.importId, 'extracting');
        return { kind };
      }),
    );

  /** Step 2. Returns the stored text's hash, or a duplicate's id. Never the text. */
  const extractStore = (input: ResumeImportInput, kind: FileKind) =>
    step(
      'extract_store',
      () =>
        coded(async () => {
          const file = await sys(input, 'extract_store.file', async (tx) => {
            const src = await loadImportSource(tx, input.importId);
            // Already stored by an attempt that crashed before the checkpoint.
            if (src?.status !== 'extracting') return null;
            return src.file;
          });
          if (file === null) return { already: true as const };
          const bytes = await deps.readFile({ ...file, userId: input.userId });
          const result = await deps.extract(bytes, kind);
          if (!result.ok) throw new StepFailure(result.error);
          const text = normalizeResumeText(result.text);
          if (text.length < MIN_TEXT) throw new StepFailure('empty_text');
          if (text.length > MAX_TEXT) throw new StepFailure('too_long');
          const { key, wrapped } = await deps.importKeys.create(input.userId, input.importId);
          const hash = sha256(text);
          return sys(input, 'extract_store', async (tx) => {
            const duplicateOf = await findDuplicateImport(tx, input.userId, hash, input.importId);
            const nameCheck = checkResumeName(
              findResumeName(text),
              await loadAccountNames(tx, input.userId),
            );
            await storeImportText(
              tx,
              input.importId,
              {
                encExtractedText: encryptField(key, TEXT_REF(input.userId, input.importId), text),
                wrappedKey: wrapped,
                textSha256: hash,
                textLength: text.length,
                nameCheck,
                extractorVersion: `${result.extractorVersion}/${NORMALIZER_VERSION}`,
              },
              currentOrigin(),
            );
            if (nameCheck === 'mismatch') {
              await writeAudit(tx, {
                userId: input.userId,
                actor: 'system:resume_import',
                action: 'resume.name_mismatch',
                target: { type: 'resume_import', id: input.importId },
              });
            }
            if (duplicateOf !== null) {
              await finishImport(tx, input.importId, 'done', { duplicate_of: duplicateOf }, null);
              return { duplicateOf };
            }
            return { stored: true as const };
          }).finally(() => {
            key.destroy();
          });
        }),
      { retry: { maxAttempts: 3 } },
    );

  /** Step 3. Returns counts only. */
  const parseMerge = (input: ResumeImportInput) =>
    step(
      'parse_merge',
      () =>
        coded(async () => {
          const loaded = await sys(input, 'parse_merge.load', async (tx) => {
            const src = await loadImportSource(tx, input.importId);
            if (src?.status !== 'parsing') return null;
            return loadImportText(tx, input.importId);
          });
          if (loaded === null) return { already: true as const };
          // Promoted or purged before parsing: the worker cannot read the user's DEK.
          if (loaded.wrappedKey === null) throw new StepFailure('extraction_failed');
          const key = await deps.importKeys.open(input.userId, input.importId, loaded.wrappedKey);
          const original = decryptImportText(key, input, loaded.enc);
          const redaction = redactForModel(original, findResumeName(original)?.span);
          const parsed = await deps.gateway
            .run(parseResume, { userId: input.userId }, { resume: redaction.text })
            .catch((err: unknown) => {
              throw new StepFailure(
                isLlmError(err) && err.code === 'over_budget' ? 'budget_exceeded' : 'parse_failed',
              );
            });
          const validated = validateProposal(parsed.output, redaction, original);
          if (validated.roles.length === 0 || validated.stats.facts === 0)
            throw new StepFailure('parse_unusable');
          return sys(input, 'parse_merge', async (tx) => {
            const bank = await loadBank(tx, input.userId);
            const plan = planMerge(validated, bank, sha256);
            const merge: MergeInput = {
              ...plan,
              insertProjects: plan.insertProjects.map((p) => ({
                ...p,
                facts: p.facts.map((f) => ({ ...f, textHash: sha256(normalizeFactText(f.text)) })),
              })),
            };
            await applyMerge(tx, input.userId, input.importId, merge);
            const stats = importStats(validated.stats, plan.stats);
            await finishImport(tx, input.importId, 'review', stats, parsed.promptVersion);
            await writeAudit(tx, {
              userId: input.userId,
              actor: 'system:resume_import',
              action: 'resume.import',
              target: { type: 'resume_import', id: input.importId },
            });
            return { stats };
          });
        }),
      { retry: { maxAttempts: 2 } },
    );

  return defineWorkflow(
    variant === undefined ? 'resume.import' : `resume.import.${variant}`,
    ResumeImportInput,
    async (input): Promise<ResumeImportOutcome | null> => {
      try {
        const loaded = await load(input);
        if ('skip' in loaded) return null;
        if ('error' in loaded) {
          await fail(input, loaded.error);
          return { status: 'failed', error: loaded.error };
        }
        const stored = await extractStore(input, loaded.kind);
        if ('error' in stored) {
          await fail(input, stored.error);
          return { status: 'failed', error: stored.error };
        }
        if ('duplicateOf' in stored) return { status: 'done', duplicateOf: stored.duplicateOf };
        const merged = await parseMerge(input);
        if ('error' in merged) {
          await fail(input, merged.error);
          return { status: 'failed', error: merged.error };
        }
        return 'stats' in merged ? { status: 'review', stats: merged.stats } : null;
      } catch {
        // Retries exhausted on an unexpected error: the import must not stay in a running state.
        await fail(input, 'extraction_failed');
        return { status: 'failed', error: 'extraction_failed' };
      }
    },
  );
}

export const ResumeImportPurgeInput = z.object({
  importId: z.uuid(),
  userId: z.uuid(),
  purgeAfterMs: z.int().positive(),
});
export type ResumeImportPurgeInput = z.infer<typeof ResumeImportPurgeInput>;

/**
 * Drops an import's staged text and its wrapped key once its 24 hours have passed (ADR-0026
 * amendment). The facts keep their ids and provenance; their source then answers `expired`.
 */
export function registerResumeImportPurge(
  deps: { readonly data: DataAccess; readonly now?: () => Date },
  variant?: string,
) {
  return defineWorkflow(
    variant === undefined ? 'resume.import_purge' : `resume.import_purge.${variant}`,
    ResumeImportPurgeInput,
    async ({ importId, userId, purgeAfterMs }) => {
      const wait = purgeAfterMs - (deps.now?.() ?? new Date()).getTime();
      if (wait > 0) await DBOS.sleepms(wait);
      const purged = await step('purge', () =>
        deps.data.withSystemTx(
          {
            scope: 'workflow_step',
            userId,
            reason: `workflow ${DBOS.workflowID ?? ''} resume_import.purge`.trim(),
            trace: currentOrigin(),
          },
          (tx) => purgeStagedImportText(tx, importId),
        ),
      );
      return { importId, purged };
    },
  );
}
