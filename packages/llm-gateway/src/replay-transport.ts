/**
 * Replay and record transports (doc 04 section 8, AC 3).
 *
 * Fixtures are JSON files at `<dir>/<route>/<fixtureKey>.json`. Replay serves them by key and
 * never touches the network; a missing fixture is a typed `replay_miss` error naming the file.
 * Record wraps a live transport and writes what it returns (response and token usage only;
 * no prompt text, so fixtures hold no user data beyond what the test input already contains).
 */
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import * as z from 'zod/v4';
import { LlmGatewayError } from './errors.js';
import { createFakeBatchTransport } from './fake-batch.js';
import type { ModelTransport, TransportRequest, TransportResponse } from './transport.js';

export const FixtureSchema = z.strictObject({
  fixtureKey: z.string().regex(/^[a-f0-9]{24}$/),
  route: z.string(),
  promptVersion: z.string(),
  model: z.string(),
  synthetic: z.boolean(),
  response: z.strictObject({
    text: z.string(),
    stopReason: z.enum([
      'end_turn',
      'max_tokens',
      'refusal',
      'stop_sequence',
      'model_context_window_exceeded',
      'other',
    ]),
    refusalCategory: z.string().nullable(),
    usage: z.strictObject({
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
      cacheReadTokens: z.number().int().nonnegative(),
      cacheWriteTokens: z.number().int().nonnegative(),
    }),
  }),
});
export type Fixture = z.infer<typeof FixtureSchema>;

export function fixturePath(dir: string, route: string, key: string): string {
  if (!/^[a-zA-Z]+$/.test(route) || !/^[a-f0-9]{24}$/.test(key)) {
    throw new LlmGatewayError('replay_miss', 'invalid fixture coordinates', route);
  }
  return join(dir, route, `${key}.json`);
}

export function createReplayTransport(dir: string): ModelTransport {
  const send = (request: TransportRequest): Promise<TransportResponse> => replaySend(dir, request);
  // Batches replay the same fixtures, ended at once: CI proves the wiring without a live batch.
  const batch = createFakeBatchTransport(send);
  const create = batch.create.bind(batch);
  batch.create = async (items) => {
    const id = await create(items);
    batch.finish(id);
    return id;
  };
  return { kind: 'replay', batch, send };
}

function replaySend(dir: string, request: TransportRequest): Promise<TransportResponse> {
  const path = fixturePath(dir, request.route, request.fixtureKey);
  if (!existsSync(path)) {
    return Promise.reject(
      new LlmGatewayError('replay_miss', `no replay fixture at ${path}`, request.route),
    );
  }
  const fixture = FixtureSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
  if (fixture.promptVersion !== request.promptVersion || fixture.model !== request.model) {
    return Promise.reject(
      new LlmGatewayError('replay_miss', `stale fixture at ${path}`, request.route),
    );
  }
  return Promise.resolve(fixture.response);
}

export function createRecordTransport(dir: string, live: ModelTransport): ModelTransport {
  return {
    kind: 'record',
    async send(request: TransportRequest): Promise<TransportResponse> {
      const response = await live.send(request);
      const fixture: Fixture = {
        fixtureKey: request.fixtureKey,
        route: request.route,
        promptVersion: request.promptVersion,
        model: request.model,
        synthetic: false,
        response,
      };
      const path = fixturePath(dir, request.route, request.fixtureKey);
      mkdirSync(join(dir, request.route), { recursive: true });
      writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`);
      return response;
    },
  };
}
