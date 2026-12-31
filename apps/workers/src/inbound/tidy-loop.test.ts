/** T-1014 part 4: the hourly clean-up goes on after a pass that failed, and ends with the service. */
import { CopyObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { describe, expect, it, vi } from 'vitest';
import { s3JobMailStore } from './store.js';
import { tidyHourly } from './tidy-loop.js';

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };

describe('T-1014: the clean-up loop', () => {
  it('names only the class of an error, tries again, and stops at once', async () => {
    const abort = new AbortController();
    let passes = 0;
    const running = tidyHourly(
      () => {
        passes += 1;
        if (passes === 1) return Promise.reject(new TypeError('planted@replies.example'));
        abort.abort();
        return Promise.resolve();
      },
      log as never,
      abort.signal,
      1,
    );
    await running;
    expect(passes).toBe(2);
    expect(log.error).toHaveBeenCalledExactlyOnceWith('job mail clean-up failed', {
      outcome: 'failed',
      errorCode: 'TypeError',
    });
    const waiting = new AbortController();
    const one = tidyHourly(() => Promise.resolve(), log as never, waiting.signal);
    waiting.abort();
    await one;
  });
});

describe('T-1014: the bucket as the clean-up sees it', () => {
  it('lists every page, and writes a message onto itself', async () => {
    const sent: unknown[] = [];
    const at = new Date();
    const store = s3JobMailStore(
      {
        send: ((cmd: unknown) => {
          sent.push(cmd);
          if (!(cmd instanceof ListObjectsV2Command)) return Promise.resolve({});
          const first = cmd.input.ContinuationToken === undefined;
          return Promise.resolve({
            Contents: [
              { Key: first ? 'application/a' : 'application/b', LastModified: at, Size: 5 },
            ],
            ...(first ? { NextContinuationToken: 'n' } : {}),
          });
        }) as never,
      },
      'job-mail',
    );
    const keys: string[] = [];
    for await (const page of store.list('application/')) keys.push(...page.map((o) => o.key));
    expect(keys).toEqual(['application/a', 'application/b']);
    await store.renew('application/a b');
    const copy = sent.at(-1);
    expect(copy instanceof CopyObjectCommand && copy.input).toEqual({
      Bucket: 'job-mail',
      Key: 'application/a b',
      CopySource: 'job-mail/application/a%20b',
      MetadataDirective: 'REPLACE',
    });
  });

  it('a message that went in the meantime is no error; anything else is', async () => {
    const failing = (name: string) =>
      s3JobMailStore(
        { send: (() => Promise.reject(Object.assign(new Error('x'), { name }))) as never },
        'job-mail',
      );
    await expect(failing('NoSuchKey').renew('application/a')).resolves.toBeUndefined();
    await expect(failing('AccessDenied').renew('application/a')).rejects.toThrow();
  });
});
