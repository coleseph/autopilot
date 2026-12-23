/**
 * Production ports of the resume import (docs/design/T-203.md section 4.1): the stored file is read
 * from the clean documents bucket, and its text is extracted by the no-egress sandbox Lambda. The
 * general worker never parses the file itself.
 */
import { isOwnObjectKey } from '@autopilot/crypto';
import { InvokeCommand, type LambdaClient } from '@aws-sdk/client-lambda';
import { GetObjectCommand, type S3Client } from '@aws-sdk/client-s3';
import type { ResumeImportDeps } from './workflow.js';
import { EXTRACT_LIMITS, ExtractResult, type FileKind } from './sandbox/result.js';

/** A read the import must not retry: the file is not the user's resume as the worker can read it. */
export class ResumeFileRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ResumeFileRefused';
  }
}

/**
 * Reads a resume from the clean bucket. Refuses another user's key and DEK-encrypted objects (the
 * general role holds no user DEK, ADR-0026), and stops at one byte past the sandbox's input cap so
 * an oversized object is never buffered whole.
 */
export function createS3ResumeReader(
  s3: Pick<S3Client, 'send'>,
  bucket: string,
): ResumeImportDeps['readFile'] {
  return async (file) => {
    if (!isOwnObjectKey(file.userId, file.objectKey))
      throw new ResumeFileRefused('object key belongs to another user');
    if (file.dekEncrypted) throw new ResumeFileRefused('object is DEK-encrypted');
    const out = await s3.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: file.objectKey,
        Range: `bytes=0-${String(EXTRACT_LIMITS.maxInputBytes)}`,
      }),
    );
    if (out.Body === undefined) throw new Error('empty object body');
    return out.Body.transformToByteArray();
  };
}

/** Lambda reports a timeout as a function error whose message says so. */
const TIMED_OUT = /timed out/i;

/**
 * Invokes the sandbox Lambda with `{ kind, bytes }` (base64) and Zod-validates what comes back.
 * Anything the function returns that is not an ExtractResult, and any function error, is a failed
 * extraction; a Lambda timeout is `extraction_timeout`. Throttling and transport errors throw, so
 * the step retries them.
 */
export function createLambdaExtractor(
  lambda: Pick<LambdaClient, 'send'>,
  functionName: string,
): ResumeImportDeps['extract'] {
  return async (bytes: Uint8Array, kind: FileKind): Promise<ExtractResult> => {
    if (bytes.byteLength > EXTRACT_LIMITS.maxInputBytes)
      return { ok: false, error: 'extraction_failed' };
    const out = await lambda.send(
      new InvokeCommand({
        FunctionName: functionName,
        InvocationType: 'RequestResponse',
        Payload: new TextEncoder().encode(
          JSON.stringify({ kind, bytes: Buffer.from(bytes).toString('base64') }),
        ),
      }),
    );
    const body = parseJson(out.Payload);
    if (out.FunctionError !== undefined) {
      const message = (body as { errorMessage?: unknown } | undefined)?.errorMessage;
      return {
        ok: false,
        error:
          typeof message === 'string' && TIMED_OUT.test(message)
            ? 'extraction_timeout'
            : 'extraction_failed',
      };
    }
    const parsed = ExtractResult.safeParse(body);
    return parsed.success ? parsed.data : { ok: false, error: 'extraction_failed' };
  };
}

function parseJson(payload: Uint8Array | undefined): unknown {
  if (payload === undefined) return undefined;
  try {
    return JSON.parse(new TextDecoder().decode(payload)) as unknown;
  } catch {
    return undefined;
  }
}
