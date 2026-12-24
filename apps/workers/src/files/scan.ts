/**
 * Upload scan (T-716 design section 4). Runs off the request path from the `files.scan` outbox row
 * `complete` writes. Every read, copy and delete names the S3 VersionId pinned at `complete`.
 *
 * Fail closed: any scanner, S3 or verification error throws, the file stays `pending`, and DBOS
 * retries. Past `MAX_SCAN_ATTEMPTS` the file is never promoted; the 24 h sweep removes it. A file is
 * `clean` only when the pinned version streamed in full (the byte count equals what `head` said, so
 * a stream that ended early can never pass as scanned) and the status update still matches the
 * pinned version (compare-and-set), so a rescan or a second worker never promotes bytes it did not
 * scan. Steps are idempotent and return ids, enums and counts only.
 */
import {
  extensionOf,
  UPLOAD_POLICY,
  UploadRejected,
  verifyContent,
  type ClientPurpose,
  type Scanner,
} from '@autopilot/files';
import { files, MAX_SCAN_ATTEMPTS, type DataAccess } from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import { and, eq, sql } from 'drizzle-orm';
import { createHash } from 'node:crypto';
import { fileScans } from './metrics.js';
import type { ScanStore } from './scan-store.js';

export interface FilesScanRequest {
  readonly fileId: string;
  readonly userId: string;
}

export interface FilesScanDeps {
  readonly data: DataAccess;
  readonly store: ScanStore;
  readonly scanner: Scanner;
  /** Bounds how many objects are held or streamed at once (design: 4 per task). */
  readonly limit?: Limiter;
}

export type Limiter = <T>(fn: () => Promise<T>) => Promise<T>;

/** A counting semaphore: at most `max` calls run at once, the rest wait in order. */
export function createLimiter(max: number): Limiter {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (fn) => {
    if (active >= max) await new Promise<void>((go) => waiting.push(go));
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      waiting.shift()?.();
    }
  };
}

/** How a step runs: `step` from the workflow, or a direct call in tests. */
export type RunStep = <T>(name: string, fn: () => Promise<T>) => Promise<T>;
export const directStep: RunStep = (_name, fn) => fn();

export type FilesScanOutcome =
  | { readonly kind: 'skipped' }
  | { readonly kind: 'gave_up' }
  | { readonly kind: 'rejected'; readonly reason: UploadRejected['reason'] }
  | { readonly kind: 'quarantined' }
  | { readonly kind: 'clean'; readonly sizeBytes: number }
  /** The version changed or vanished, or the row moved on: nothing was promoted. */
  | { readonly kind: 'stale' };

const MIME_BY_KIND = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  text: 'text/plain',
  webm: 'audio/webm',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp3: 'audio/mpeg',
  mp4: 'audio/mp4',
} as const;
const SNIFF_BYTES = 64 * 1024;

/** Purpose tags the promoted object carries (audio is deleted 24 h after upload, CO-14). */
export const tagsFor = (purpose: string): Readonly<Record<string, string>> =>
  purpose === 'audio' ? { retention: '24h' } : {};

interface Loaded {
  readonly purpose: ClientPurpose;
  readonly objectKey: string;
  readonly versionId: string;
  /** Lower-case extension of the original file name (a short token, never the name itself). */
  readonly ext: string;
}

/** CAS on the pinned version, so only a row still pending on this exact version changes. */
const pendingOn = (fileId: string, userId: string, versionId: string) =>
  and(
    eq(files.id, fileId),
    eq(files.userId, userId),
    eq(files.scanStatus, 'pending'),
    eq(files.scanVersionId, versionId),
  );

async function* counted(
  chunks: AsyncIterable<Uint8Array>,
  hash: ReturnType<typeof createHash>,
  tally: { bytes: number },
): AsyncGenerator<Uint8Array> {
  for await (const c of chunks) {
    tally.bytes += c.length;
    hash.update(c);
    yield c;
  }
}

const OUTCOME_OF = {
  gave_up: 'gave_up',
  rejected: 'rejected',
  quarantined: 'infected',
  clean: 'clean',
  stale: 'stale',
} as const;

/**
 * Runs the scan and counts it (T-718): one `files.scans` count per finished scan, and one `error`
 * for every step attempt that throws, so a clamd or S3 outage shows within a minute and not after
 * the workflow's retries are spent. A recovered workflow counts again, as `workflow.runs` does.
 */
export async function runFilesScan(
  deps: FilesScanDeps,
  input: FilesScanRequest,
  run: RunStep = directStep,
): Promise<FilesScanOutcome> {
  const tracked: RunStep = (name, fn) =>
    run(name, async () => {
      try {
        return await fn();
      } catch (err) {
        fileScans.add(1, { outcome: 'error' });
        throw err;
      }
    });
  const outcome = await scanOnce(deps, input, tracked);
  if (outcome.kind !== 'skipped') fileScans.add(1, { outcome: OUTCOME_OF[outcome.kind] });
  return outcome;
}

async function scanOnce(
  deps: FilesScanDeps,
  input: FilesScanRequest,
  run: RunStep,
): Promise<FilesScanOutcome> {
  const { data, store, scanner } = deps;
  const limit: Limiter = deps.limit ?? ((fn) => fn());
  const { fileId, userId } = input;

  const loaded = await run('load', () =>
    data.withUserTx(userId, async (tx): Promise<Loaded | 'skip' | 'give_up'> => {
      const [row] = await tx
        .select()
        .from(files)
        .where(and(eq(files.id, fileId), eq(files.userId, userId)));
      if (row?.scanStatus !== 'pending' || row.scanVersionId === null) return 'skip';
      if (row.scanAttempts >= MAX_SCAN_ATTEMPTS) return 'give_up';
      const purpose = row.purpose as ClientPurpose;
      if (!(purpose in UPLOAD_POLICY)) return 'skip';
      await tx
        .update(files)
        .set({ scanAttempts: sql`${files.scanAttempts} + 1` })
        .where(pendingOn(fileId, userId, row.scanVersionId));
      return {
        purpose,
        objectKey: row.objectKey,
        versionId: row.scanVersionId,
        ext: extensionOf(row.originalFilename ?? ''),
      };
    }),
  );
  if (loaded === 'skip') return { kind: 'skipped' };
  if (loaded === 'give_up') return { kind: 'gave_up' };
  const { purpose, objectKey, versionId } = loaded;
  const policy = UPLOAD_POLICY[purpose];

  /** Rejected: delete the version and the row, and audit the reason enum. */
  const reject = (reason: UploadRejected['reason']) =>
    run('reject', async (): Promise<FilesScanOutcome> => {
      await store.deleteVersion(objectKey, versionId);
      await data.withUserTx(userId, async (tx) => {
        const gone = await tx
          .delete(files)
          .where(pendingOn(fileId, userId, versionId))
          .returning({ id: files.id });
        if (gone.length > 0)
          await writeAudit(tx, {
            userId,
            actor: 'system:files_scan',
            action: 'file.rejected',
            target: { type: 'file', id: fileId },
          });
      });
      return { kind: 'rejected', reason };
    });

  // head + sniff. A missing version means the object was replaced or swept: nothing to promote.
  const inspected = await run('inspect', () =>
    limit(
      async (): Promise<
        | { kind: 'ok'; sizeBytes: number; mime: string }
        | { kind: 'rejected'; reason: UploadRejected['reason'] }
        | 'gone'
      > => {
        const head = await store.headVersion(objectKey, versionId);
        if (head === null) return 'gone';
        if (head.sizeBytes > policy.maxBytes) return { kind: 'rejected', reason: 'size' };
        const rule = policy.types.find((t) => t.extensions.includes(loaded.ext));
        try {
          if (!rule) throw new UploadRejected('type', 'File type not allowed for this purpose');
          // Documents and text are small (policy.maxBytes <= 4 MiB) and are checked whole, so the
          // zip directory and the UTF-8 rule see every byte. Audio is a header check on 64 KiB.
          const upto = purpose === 'audio' ? Math.min(head.sizeBytes, SNIFF_BYTES) : head.sizeBytes;
          const bytes =
            upto === 0
              ? new Uint8Array()
              : await store.readRange(objectKey, versionId, 0, upto - 1);
          verifyContent(bytes, rule, policy);
          return { kind: 'ok', sizeBytes: head.sizeBytes, mime: MIME_BY_KIND[rule.kind] };
        } catch (err) {
          if (err instanceof UploadRejected) return { kind: 'rejected', reason: err.reason };
          throw err;
        }
      },
    ),
  );
  if (inspected === 'gone') return { kind: 'stale' };
  if (inspected.kind === 'rejected') return reject(inspected.reason);

  // Stream the pinned version through the hash and the scanner; count what was read.
  const streamed = await run('stream', () =>
    limit(async () => {
      const hash = createHash('sha256');
      const tally = { bytes: 0 };
      const result = await scanner.scanStream(
        counted(store.stream(objectKey, versionId), hash, tally),
      );
      return { result, bytes: tally.bytes, sha256: hash.digest('hex') };
    }),
  );
  const common = {
    sha256: streamed.sha256,
    sizeBytes: inspected.sizeBytes,
    scanEngineVersion: streamed.result.engineVersion,
  };

  if (!streamed.result.clean) {
    return run('quarantine', async (): Promise<FilesScanOutcome> => {
      await store.copyToReview(objectKey, versionId);
      const moved = await data.withUserTx(userId, async (tx) => {
        const hit = await tx
          .update(files)
          .set({ ...common, scanStatus: 'quarantined' })
          .where(pendingOn(fileId, userId, versionId))
          .returning({ id: files.id });
        if (hit.length > 0)
          await writeAudit(tx, {
            userId,
            actor: 'system:files_scan',
            action: 'file.quarantined',
            target: { type: 'file', id: fileId },
          });
        return hit.length > 0;
      });
      if (moved) await store.deleteVersion(objectKey, versionId);
      return moved ? { kind: 'quarantined' } : { kind: 'stale' };
    });
  }

  // A stream shorter or longer than head said is a failed scan, never clean (watchdog condition).
  // An infected verdict is final whatever was read: a scanner may stop at the first hit.
  if (streamed.bytes !== inspected.sizeBytes)
    throw new Error('scanned byte count differs from the object size');

  return run('promote', async (): Promise<FilesScanOutcome> => {
    // Always copy the pinned version: CopyObject is idempotent for it, and a same-size object
    // already at the key may be another version's stale copy (a size check would trust it).
    await store.copyToClean(objectKey, versionId, tagsFor(purpose));
    const promoted = await data.withUserTx(userId, async (tx) => {
      const hit = await tx
        .update(files)
        .set({ ...common, scanStatus: 'clean', mimeSniffed: inspected.mime })
        .where(pendingOn(fileId, userId, versionId))
        .returning({ id: files.id });
      return hit.length > 0;
    });
    if (!promoted) return { kind: 'stale' };
    await store.deleteVersion(objectKey, versionId);
    return { kind: 'clean', sizeBytes: inspected.sizeBytes };
  });
}
