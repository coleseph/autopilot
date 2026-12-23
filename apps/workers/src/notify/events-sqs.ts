/** SQS adapter for the SES event loop (T-717 section 6): long poll, ten at a time. */
import { DeleteMessageCommand, ReceiveMessageCommand, type SQSClient } from '@aws-sdk/client-sqs';
import type { QueueLike } from './events.js';

export function createSqsQueue(client: Pick<SQSClient, 'send'>, queueUrl: string): QueueLike {
  const handles = new Map<string, string>();
  return {
    receive: async () => {
      const res = await client.send(
        new ReceiveMessageCommand({
          QueueUrl: queueUrl,
          MaxNumberOfMessages: 10,
          WaitTimeSeconds: 20,
          VisibilityTimeout: 60,
        }),
      );
      const out: { id: string; body: string }[] = [];
      for (const m of res.Messages ?? []) {
        if (m.MessageId === undefined || m.ReceiptHandle === undefined || m.Body === undefined)
          continue;
        handles.set(m.MessageId, m.ReceiptHandle);
        out.push({ id: m.MessageId, body: m.Body });
      }
      return out;
    },
    delete: async (id) => {
      const handle = handles.get(id);
      if (handle === undefined) return;
      await client.send(new DeleteMessageCommand({ QueueUrl: queueUrl, ReceiptHandle: handle }));
      handles.delete(id);
    },
  };
}
