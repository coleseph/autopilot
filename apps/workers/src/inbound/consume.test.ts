/** T-1014 part 3: what the loop of the mail service takes, keeps and gives back. */
import { DeleteMessageCommand, type ReceiveMessageCommand } from '@aws-sdk/client-sqs';
import { describe, expect, it, vi } from 'vitest';
import { consumeJobMail, SIDE_BY_SIDE } from './consume.js';

function rig(bodies: string[], handle: (a: unknown) => Promise<unknown>, broken = 0) {
  const deleted: string[] = [];
  const asked: number[] = [];
  const lines: string[] = [];
  const log = (...args: unknown[]) => void lines.push(JSON.stringify(args));
  const abort = new AbortController();
  let fails = broken;
  let n = 0;
  const send = (cmd: unknown, opts?: { abortSignal?: AbortSignal }) => {
    if (cmd instanceof DeleteMessageCommand) {
      deleted.push(cmd.input.ReceiptHandle ?? '');
      return Promise.resolve({});
    }
    const most = (cmd as ReceiveMessageCommand).input.MaxNumberOfMessages ?? 1;
    asked.push(most);
    if (fails-- > 0) return Promise.reject(new Error('planted queue text'));
    const got = bodies.splice(0, most).map((Body) => ({ Body, ReceiptHandle: `h${String(n++)}` }));
    if (got.length > 0) return Promise.resolve({ Messages: got });
    return new Promise((_, reject) => {
      const stop = () => {
        reject(new Error('aborted'));
      };
      if (opts?.abortSignal?.aborted) stop();
      else opts?.abortSignal?.addEventListener('abort', stop);
    });
  };
  const done = consumeJobMail(
    {
      sqs: { send } as never,
      queueUrl: 'https://q.example',
      handle,
      log: { info: log, warn: log, error: log } as never,
      pauseMs: 1,
    },
    abort.signal,
  );
  return { deleted, asked, lines, abort, done };
}

describe('the loop of the mail service', () => {
  it('sorts eight side by side and never more', async () => {
    let now = 0;
    let most = 0;
    const r = rig(
      Array.from({ length: 30 }, () => '{}'),
      async () => {
        most = Math.max(most, ++now);
        await new Promise((ok) => setImmediate(ok));
        now--;
      },
    );
    await vi.waitFor(() => {
      expect(r.deleted).toHaveLength(30);
    });
    r.abort.abort();
    await r.done;
    expect(most).toBe(SIDE_BY_SIDE);
    expect(Math.max(...r.asked)).toBe(SIDE_BY_SIDE);
  });

  it('leaves a message that failed in the queue, and says nothing of what was in it', async () => {
    const r = rig(['{"n":1}', 'planted, not JSON', '{"n":2}'], (a) =>
      (a as { n: number }).n === 1 ? Promise.reject(new Error('planted text')) : Promise.resolve(),
    );
    await vi.waitFor(() => {
      expect(r.lines).toHaveLength(2);
    });
    r.abort.abort();
    await r.done;
    expect(r.deleted).toEqual(['h2']);
    expect(r.lines.join()).not.toContain('planted');
  });

  it('goes on after the queue was away', async () => {
    const r = rig(['{}'], () => Promise.resolve(), 2);
    await vi.waitFor(() => {
      expect(r.deleted).toEqual(['h0']);
    });
    r.abort.abort();
    await r.done;
    expect(r.lines).toHaveLength(2);
    expect(r.lines.join()).not.toContain('planted');
  });

  it('finishes what it has in hand before it stops', async () => {
    let finish: () => void = () => undefined;
    const r = rig(['{}'], () => new Promise<void>((ok) => (finish = ok)));
    await vi.waitFor(() => {
      expect(r.asked.length).toBeGreaterThan(1);
    });
    r.abort.abort();
    let ended = false;
    void r.done.then(() => (ended = true));
    await new Promise((ok) => setImmediate(ok));
    expect(ended).toBe(false);
    finish();
    await r.done;
    expect(r.deleted).toEqual(['h0']);
  });
});
