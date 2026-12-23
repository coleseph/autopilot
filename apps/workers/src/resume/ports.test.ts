/**
 * T-203: the production ports of the resume import. The S3 reader reads only the owner's object,
 * never a DEK-encrypted one, and never past the sandbox cap; the Lambda extractor trusts nothing
 * the function returns until it parses as an ExtractResult.
 */
import { randomUUID } from 'node:crypto';
import { objectKeyFor } from '@autopilot/crypto';
import type { InvokeCommand } from '@aws-sdk/client-lambda';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createLambdaExtractor, createS3ResumeReader, ResumeFileRefused } from './ports.js';
import { EXTRACT_LIMITS } from './sandbox/result.js';

const user = randomUUID();
const fileId = randomUUID();
const objectKey = objectKeyFor(user, 'resume', fileId);
const file = { id: fileId, userId: user, objectKey, dekEncrypted: false };

function fakeS3(bytes = new Uint8Array([1, 2, 3])) {
  const sent: unknown[] = [];
  return {
    sent,
    client: {
      send: (cmd: unknown) => {
        sent.push(cmd);
        return Promise.resolve({ Body: { transformToByteArray: () => Promise.resolve(bytes) } });
      },
    } as never,
  };
}

describe('createS3ResumeReader', () => {
  it('reads the owner’s object from the clean bucket, capped one byte past the sandbox limit', async () => {
    const s3 = fakeS3();
    const bytes = await createS3ResumeReader(s3.client, 'clean-bucket')(file);
    expect([...bytes]).toEqual([1, 2, 3]);
    const cmd = s3.sent[0] as GetObjectCommand;
    expect(cmd).toBeInstanceOf(GetObjectCommand);
    expect(cmd.input).toEqual({
      Bucket: 'clean-bucket',
      Key: objectKey,
      Range: `bytes=0-${String(EXTRACT_LIMITS.maxInputBytes)}`,
    });
  });

  it('refuses another user’s key and a DEK-encrypted object without calling S3', async () => {
    const s3 = fakeS3();
    const read = createS3ResumeReader(s3.client, 'clean-bucket');
    await expect(read({ ...file, userId: randomUUID() })).rejects.toBeInstanceOf(ResumeFileRefused);
    await expect(read({ ...file, dekEncrypted: true })).rejects.toBeInstanceOf(ResumeFileRefused);
    expect(s3.sent).toHaveLength(0);
  });
});

function fakeLambda(reply: { Payload?: unknown; FunctionError?: string }) {
  const sent: InvokeCommand[] = [];
  const payload =
    reply.Payload === undefined
      ? undefined
      : new TextEncoder().encode(
          typeof reply.Payload === 'string' ? reply.Payload : JSON.stringify(reply.Payload),
        );
  return {
    sent,
    client: {
      send: (cmd: InvokeCommand) => {
        sent.push(cmd);
        return Promise.resolve({ Payload: payload, FunctionError: reply.FunctionError });
      },
    } as never,
  };
}

describe('createLambdaExtractor', () => {
  const ok = { ok: true, text: 'Jane Doe', pages: 1, extractorVersion: 'pdfjs/1' };

  it('sends kind and base64 bytes synchronously and returns a valid result', async () => {
    const lambda = fakeLambda({ Payload: ok });
    const result = await createLambdaExtractor(lambda.client, 'resume-extract')(
      new Uint8Array([104, 105]),
      'pdf',
    );
    expect(result).toEqual(ok);
    const input = lambda.sent[0]?.input;
    expect(input?.FunctionName).toBe('resume-extract');
    expect(input?.InvocationType).toBe('RequestResponse');
    expect(JSON.parse(new TextDecoder().decode(input?.Payload as Uint8Array))).toEqual({
      kind: 'pdf',
      bytes: 'aGk=',
    });
  });

  it('passes the sandbox’s own failure codes through', async () => {
    const lambda = fakeLambda({ Payload: { ok: false, error: 'encrypted_pdf' } });
    expect(await createLambdaExtractor(lambda.client, 'f')(new Uint8Array(1), 'pdf')).toEqual({
      ok: false,
      error: 'encrypted_pdf',
    });
  });

  it.each([
    ['extra fields', { ...ok, debug: 'x' }],
    ['not JSON', 'not json'],
    ['an unknown code', { ok: false, error: 'rm -rf' }],
    ['no payload', undefined],
  ])('treats a reply with %s as a failed extraction', async (_label, Payload) => {
    const lambda = fakeLambda({ Payload });
    expect(await createLambdaExtractor(lambda.client, 'f')(new Uint8Array(1), 'docx')).toEqual({
      ok: false,
      error: 'extraction_failed',
    });
  });

  it('maps a Lambda timeout to extraction_timeout and any other crash to extraction_failed', async () => {
    const timeout = fakeLambda({
      FunctionError: 'Unhandled',
      Payload: { errorMessage: 'Task timed out after 30.00 seconds' },
    });
    expect(await createLambdaExtractor(timeout.client, 'f')(new Uint8Array(1), 'pdf')).toEqual({
      ok: false,
      error: 'extraction_timeout',
    });
    const crash = fakeLambda({ FunctionError: 'Unhandled', Payload: { errorMessage: 'boom' } });
    expect(await createLambdaExtractor(crash.client, 'f')(new Uint8Array(1), 'pdf')).toEqual({
      ok: false,
      error: 'extraction_failed',
    });
  });

  it('never sends a file over the sandbox cap', async () => {
    const lambda = fakeLambda({ Payload: ok });
    const big = new Uint8Array(EXTRACT_LIMITS.maxInputBytes + 1);
    expect(await createLambdaExtractor(lambda.client, 'f')(big, 'pdf')).toEqual({
      ok: false,
      error: 'extraction_failed',
    });
    expect(lambda.sent).toHaveLength(0);
  });
});
