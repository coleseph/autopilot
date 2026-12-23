/**
 * `files.scan` (T-716). Started from the outbox row `FilesService.complete` writes; ids only. The
 * outbox idempotency key is the workflow id, so a re-delivered row never scans twice. A step that
 * throws (clamd or S3 down) is retried with backoff; after the retries the workflow ends in error
 * and the file stays `pending`, which the hourly sweep re-enqueues up to the attempts cap.
 */
import { z } from 'zod';
import { defineWorkflow, type WorkflowDefinition } from '../workflows/define.js';
import { startsWorkflow } from '../workflows/dispatcher.js';
import { step } from '../workflows/steps.js';
import { runFilesScan, type FilesScanDeps, type FilesScanOutcome } from './scan.js';

export const FilesScanInput = z.object({ fileId: z.uuid(), userId: z.uuid() });
export type FilesScanInput = z.infer<typeof FilesScanInput>;

/** Steps retry 5 times, 30 s doubling to 8 min (design section 4). */
const SCAN_RETRY = { maxAttempts: 5, intervalSeconds: 30, backoffRate: 2, maxIntervalSeconds: 480 };

export function registerFilesScan(deps: FilesScanDeps) {
  return defineWorkflow('files.scan', FilesScanInput, (input): Promise<FilesScanOutcome> =>
    runFilesScan(deps, input, (name, fn) => step(name, fn, { retry: SCAN_RETRY })),
  );
}

/** Outbox handler for `files.scan`. */
export const filesScanHandler = (workflow: WorkflowDefinition<FilesScanInput>) =>
  startsWorkflow('files.scan', workflow, (p) => ({ fileId: p.fileId, userId: p.userId }));
