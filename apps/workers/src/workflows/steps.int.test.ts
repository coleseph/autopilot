/**
 * T-107: a step really is run again after a failure, as `StepOptions` says. DBOS retries nothing unless
 * it is asked to, whatever the other retry settings are.
 */
import { randomUUID } from 'node:crypto';
import { createTestDatabase, DATABASE_URL, type TestDatabase } from '@autopilot/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineWorkflow } from './define.js';
import { configureEngine, launchEngine, shutdownEngine } from './engine.js';
import { step, type StepOptions } from './steps.js';

const Input = z.object({ policy: z.enum(['defaults', 'two', 'off']), failures: z.int() });
const FAST = { intervalSeconds: 0.01, maxIntervalSeconds: 0.01 };
const POLICIES: Record<z.infer<typeof Input>['policy'], StepOptions> = {
  defaults: { retry: FAST },
  two: { retry: { ...FAST, maxAttempts: 2 } },
  off: { retry: false },
};

describe.skipIf(DATABASE_URL === undefined)('T-107 step retries', () => {
  let tdb: TestDatabase;
  let calls = 0;
  let workflow: ReturnType<typeof define>;
  const define = () =>
    defineWorkflow('test.step_retries', Input, ({ policy, failures }) =>
      step(
        'flaky',
        () => {
          calls += 1;
          return calls > failures
            ? Promise.resolve(calls)
            : Promise.reject(new Error(`failure ${String(calls)}`));
        },
        POLICIES[policy],
      ),
    );
  const run = (input: z.infer<typeof Input>) => {
    calls = 0;
    return workflow.run(input, { workflowId: randomUUID() });
  };

  beforeAll(async () => {
    tdb = await createTestDatabase();
    configureEngine({
      systemDatabaseUrl: new URL(`/${tdb.name}`, DATABASE_URL).href,
      logLevel: 'error',
    });
    workflow = define();
    await launchEngine();
  });
  afterAll(async () => {
    await shutdownEngine();
    await tdb.drop();
  });

  it('runs a failed step again, up to five times in all', async () => {
    await expect(run({ policy: 'defaults', failures: 4 })).resolves.toBe(5);
    await expect(run({ policy: 'defaults', failures: 5 })).rejects.toThrow();
    expect(calls).toBe(5);
  });

  it('keeps to the number of attempts a step asks for', async () => {
    await expect(run({ policy: 'two', failures: 1 })).resolves.toBe(2);
    await expect(run({ policy: 'two', failures: 2 })).rejects.toThrow();
    expect(calls).toBe(2);
  });

  it('runs a step once when retries are off', async () => {
    await expect(run({ policy: 'off', failures: 1 })).rejects.toThrow('failure 1');
    expect(calls).toBe(1);
  });
});
