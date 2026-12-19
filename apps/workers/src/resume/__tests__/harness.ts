/** Test wiring for the resume import workflow: fake file store, fake sandbox and a scripted model. */
import { UserKey } from '@autopilot/crypto';
import type { DataAccess } from '@autopilot/db';
import type { ParseResumeCase } from '@autopilot/evals';
import {
  createGateway,
  createMemoryLedger,
  type ModelTransport,
  type TransportRequest,
} from '@autopilot/llm-gateway';
import type { ResumeImportDeps } from '../workflow.js';
import type { ExtractResult } from '../sandbox/result.js';

/** A fixed DEK per user, so a recovering process can decrypt what a crashed one stored. */
export function testKeys(): ResumeImportDeps['keys'] {
  return {
    get: (userId) => Promise.resolve(new UserKey(userId, 1, Buffer.alloc(32, 7))),
  };
}

export interface Harness {
  deps: ResumeImportDeps;
  requests: TransportRequest[];
}

export function harness(
  data: DataAccess,
  c: ParseResumeCase,
  opts: { extract?: ExtractResult; model?: 'ok' | 'refuse' } = {},
): Harness {
  const requests: TransportRequest[] = [];
  const transport: ModelTransport = {
    kind: 'replay',
    send: (req) => {
      requests.push(req);
      return Promise.resolve(
        opts.model === 'refuse'
          ? {
              text: '',
              stopReason: 'refusal',
              refusalCategory: 'other',
              usage: { inputTokens: 1, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
            }
          : {
              text: JSON.stringify(c.expected),
              stopReason: 'end_turn',
              refusalCategory: null,
              usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
            },
      );
    },
  };
  return {
    requests,
    deps: {
      data,
      keys: testKeys(),
      readFile: () => Promise.resolve(Buffer.from('%PDF-1.4 stand-in bytes')),
      extract: () =>
        Promise.resolve(
          opts.extract ?? { ok: true, text: c.raw, pages: 1, extractorVersion: 'test-extractor' },
        ),
      gateway: createGateway({ transport, ledger: createMemoryLedger() }),
    },
  };
}
