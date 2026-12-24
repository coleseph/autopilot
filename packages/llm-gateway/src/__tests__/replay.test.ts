/** Golden replay test (AC 3): replay serves committed fixtures deterministically, offline. */
import { allowAllConsent } from '../testing.js';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it as vitestIt } from 'vitest';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { createRecordTransport, createReplayTransport } from '../replay-transport.js';
import { extractRequirements } from '../routes/extract-requirements.js';
import { GOLDEN_INPUT, GOLDEN_OUTPUT } from './golden.js';
import { fakeTransport, reply } from './support.js';

import { originIt } from '@autopilot/observability/testing';

const it = originIt(vitestIt);
const FIXTURES = fileURLToPath(new URL('../../fixtures', import.meta.url));

describe('replay mode', () => {
  it('serves the golden fixture for extractRequirements, identically on every run', async () => {
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: createReplayTransport(FIXTURES),
      ledger: createMemoryLedger(),
    });
    const first = await gateway.run(extractRequirements, { userId: null }, GOLDEN_INPUT);
    const second = await gateway.run(extractRequirements, { userId: null }, GOLDEN_INPUT);
    expect(first.output).toEqual(GOLDEN_OUTPUT);
    expect(second).toEqual(first);
    expect(first.costUsdMicros).toBe(612 * 2 + 241 * 10);
  });

  it('a missing fixture is a typed replay_miss, never a network call', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: createReplayTransport(FIXTURES),
      ledger,
    });
    const input = { ...GOLDEN_INPUT, title: 'Something not recorded' };
    await expect(gateway.run(extractRequirements, { userId: null }, input)).rejects.toMatchObject({
      code: 'replay_miss',
    });
    expect(ledger.rows[0]?.outcome).toBe('replay_miss');
  });

  it('record mode writes a fixture that replay then serves', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'llm-fixtures-'));
    const live = fakeTransport(() => reply(GOLDEN_OUTPUT));
    const recorder = createGateway({
      consent: allowAllConsent(),
      transport: createRecordTransport(dir, live),
      ledger: createMemoryLedger(),
    });
    const recorded = await recorder.run(extractRequirements, { userId: null }, GOLDEN_INPUT);
    const replayer = createGateway({
      consent: allowAllConsent(),
      transport: createReplayTransport(dir),
      ledger: createMemoryLedger(),
    });
    const replayed = await replayer.run(extractRequirements, { userId: null }, GOLDEN_INPUT);
    expect(replayed.output).toEqual(recorded.output);
    expect(live.requests).toHaveLength(1);
  });
});
