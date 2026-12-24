/**
 * Manual live smoke test. Skipped unless LLM_MODE=live and LLM_ALLOW_LIVE=1 (never allowed in
 * CI, see mode.ts). Spends a few cents on one real extractRequirements call.
 */
import { allowAllConsent } from '../testing.js';
import { describe, expect, it } from 'vitest';
import { createAnthropicTransport } from '../anthropic-transport.js';
import { createGateway } from '../gateway.js';
import { createMemoryLedger } from '../ledger.js';
import { resolveMode } from '../mode.js';
import { costMicros } from '../models.js';
import { extractRequirements } from '../routes/extract-requirements.js';
import { GOLDEN_INPUT } from './golden.js';

const live = process.env['LLM_MODE'] === 'live' && resolveMode(process.env) === 'live';

describe.skipIf(!live)('live smoke: extractRequirements', () => {
  it('returns schema-valid output and a costed ledger row', async () => {
    const ledger = createMemoryLedger();
    const gateway = createGateway({
      consent: allowAllConsent(),
      transport: createAnthropicTransport(),
      ledger,
    });
    const result = await gateway.run(extractRequirements, { userId: null }, GOLDEN_INPUT);
    expect(result.output.requirements.length).toBeGreaterThan(0);
    expect(result.usage.outputTokens).toBeGreaterThan(0);
    expect(ledger.rows[0]?.costUsdMicros).toBe(costMicros('claude-sonnet-5-5', result.usage));
  }, 120_000);
});
