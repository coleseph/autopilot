/** T-957: the API with the real browser-send service, and callers named by test headers. */
import { greenhouse } from '@autopilot/ats-adapters';
import type { Deployment } from '@autopilot/ats-core';
import type { UserKey } from '@autopilot/crypto';
import { testTraceOrigin } from '@autopilot/contracts/testing';
import { saveApplicationAnswer, sendRouteAllows, type Tx } from '@autopilot/db';
import { MemoryKv } from '@autopilot/kv';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app';
import type { Database } from '../src/deps';
import { createExtensionSendService } from '../src/extension-send/service';
import { testDeps } from './helpers';

export const PROD: Deployment = { env: 'prod', isProd: true, reasons: [] };
export const STAGING: Deployment = { env: 'staging', isProd: false, reasons: ['staging'] };

/** What a test changes between calls. */
export interface SendWorld {
  /** Where the server runs, as SubmitGate sees it. */
  deployment: Deployment;
  killed: boolean;
  /** The rate limit's clock: each test has its own minute. */
  minute: number;
}

export function browserApp(db: Database, key: UserKey, world: SendWorld): Promise<FastifyInstance> {
  const send = () =>
    createExtensionSendService({
      db,
      keys: { get: () => Promise.resolve(key) },
      adapters: [greenhouse],
      readFile: () => Promise.resolve(null),
      autoAvailable: () => Promise.reject(new Error('a live target never reads auto_runner')),
      sendRouteAllows: (tx, ats) => sendRouteAllows(tx as Tx, ats, 'extension'),
      autoKilled: () => Promise.resolve(world.killed),
      guardLogger: { info: () => undefined, warn: () => undefined },
      deployment: world.deployment,
    });
  return buildApp(
    testDeps({
      db,
      auth: { ...testDeps().auth, kv: new MemoryKv(() => world.minute) },
      extensionSend: {
        next: (...a) => send().next(...a),
        permit: (...a) => send().permit(...a),
        redeem: (...a) => send().redeem(...a),
        result: (...a) => send().result(...a),
      },
      principals: {
        resolve: (h) =>
          Promise.resolve({
            userId: String(h['x-test-user']),
            audience: 'extension' as const,
            authTime: Math.floor(Date.now() / 1000),
            ...(h['x-test-pid'] === 'none' ? {} : { pairingId: String(h['x-test-pid']) }),
          }),
      },
    }),
  );
}

/** The one answer `EMAIL_ONLY_FORM` needs. */
export function saveEmailAnswer(tx: Tx, userId: string, applicationId: string): Promise<unknown> {
  return saveApplicationAnswer(tx, {
    trace: testTraceOrigin(),
    userId,
    applicationId,
    fieldSignature: 'gh:email',
    intentKey: 'email',
    decision: 'stored',
    status: 'ready',
    answerRef: 'account:email',
    value: null,
    factIds: [],
    validatorReport: { source: 'account' },
    promptVersion: null,
  });
}
