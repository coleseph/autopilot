/**
 * An in-memory batch transport for tests and offline runs (T-713 part 3): no network, no SDK.
 * `create` records the items; `poll` answers `in_progress` until `finish` is called, then `ended`
 * with a result per item from the responder. The default responder replays the single-call
 * transport, so a replay or scripted `send` serves both paths.
 */
import { LlmGatewayError } from './errors.js';
import type {
  BatchItem,
  BatchItemResult,
  BatchStatus,
  BatchTransport,
  TransportRequest,
  TransportResponse,
} from './transport.js';

export interface FakeBatchTransport extends BatchTransport {
  /** Batches created so far, by provider id. */
  readonly created: ReadonlyMap<string, readonly BatchItem[]>;
  readonly cancelled: readonly string[];
  /** Ends a batch: the next poll returns its results. */
  finish(batchId: string): void;
}

export function createFakeBatchTransport(
  respond: (request: TransportRequest) => Promise<TransportResponse | 'errored' | 'expired'>,
): FakeBatchTransport {
  const created = new Map<string, readonly BatchItem[]>();
  const finished = new Set<string>();
  const cancelled: string[] = [];
  let n = 0;
  return {
    created,
    cancelled,
    create(items) {
      n += 1;
      const id = `msgbatch_fake_${String(n)}`;
      created.set(id, items);
      return Promise.resolve(id);
    },
    async poll(batchId): Promise<BatchStatus> {
      const items = created.get(batchId);
      if (items === undefined) throw new LlmGatewayError('permanent', 'unknown batch', 'batch');
      if (!finished.has(batchId)) return { state: 'in_progress' };
      const results: BatchItemResult[] = [];
      for (const item of items) {
        const r = await respond(item.request).catch((): 'errored' => 'errored');
        results.push(
          typeof r === 'string'
            ? { key: item.key, kind: r }
            : { key: item.key, kind: 'succeeded', response: r },
        );
      }
      return { state: 'ended', results };
    },
    cancel(batchId) {
      cancelled.push(batchId);
      finished.add(batchId);
      return Promise.resolve();
    },
    finish(batchId) {
      finished.add(batchId);
    },
  };
}
