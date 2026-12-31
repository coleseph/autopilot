/**
 * The loop of the mail service (T-1014 part 3): up to eight messages side by side, each taken off the
 * queue only when it is sorted. A message that fails stays there; the queue brings it again after two
 * minutes and hands it to the dead letters after five tries (infra: job-mail-store.ts).
 */
import {
  DeleteMessageCommand,
  ReceiveMessageCommand,
  type Message,
  type SQSClient,
} from '@aws-sdk/client-sqs';
import type { Logger } from '@autopilot/observability';

/** T-1013 section 3.3: one task runs up to eight messages side by side. */
export const SIDE_BY_SIDE = 8;
const AFTER_AN_ERROR_MS = 5_000;

export interface ConsumeDeps {
  readonly sqs: Pick<SQSClient, 'send'>;
  readonly queueUrl: string;
  readonly handle: (announcement: unknown) => Promise<unknown>;
  readonly log: Logger;
  readonly pauseMs?: number;
}

/** The class only: an error's text can quote the message or a query's values. */
const nameOf = (e: unknown): string => (e instanceof Error ? e.name : 'unknown');

async function one(deps: ConsumeDeps, m: Message): Promise<void> {
  if (m.Body === undefined || m.ReceiptHandle === undefined) return;
  try {
    await deps.handle(JSON.parse(m.Body));
    await deps.sqs.send(
      new DeleteMessageCommand({ QueueUrl: deps.queueUrl, ReceiptHandle: m.ReceiptHandle }),
    );
  } catch (e) {
    deps.log.error('job mail not sorted', { outcome: 'failed', errorCode: nameOf(e) });
  }
}

/** Waits, or ends at once when `signal` aborts. */
export const pause = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    if (signal.aborted) done();
  });

/** Runs until `signal` aborts, then lets the messages in hand finish. */
export async function consumeJobMail(deps: ConsumeDeps, signal: AbortSignal): Promise<void> {
  const running = new Set<Promise<void>>();
  const stopped = () => signal.aborted;
  while (!stopped()) {
    const free = SIDE_BY_SIDE - running.size;
    if (free === 0) {
      await Promise.race(running);
      continue;
    }
    try {
      const got = await deps.sqs.send(
        new ReceiveMessageCommand({
          QueueUrl: deps.queueUrl,
          MaxNumberOfMessages: free,
          WaitTimeSeconds: 20,
        }),
        { abortSignal: signal },
      );
      for (const m of got.Messages ?? []) {
        const work: Promise<void> = one(deps, m).finally(() => running.delete(work));
        running.add(work);
      }
    } catch (e) {
      if (stopped()) break;
      deps.log.warn('job mail queue not read', { outcome: 'failed', errorCode: nameOf(e) });
      await pause(deps.pauseMs ?? AFTER_AN_ERROR_MS, signal);
    }
  }
  await Promise.all(running);
}
