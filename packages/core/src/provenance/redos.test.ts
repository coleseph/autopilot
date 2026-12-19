/**
 * Adversarial inputs for the provenance checks (CodeQL js/polynomial-redos): fact text is user
 * data with no length cap here, so every scan must stay fast on 60k-character runs.
 */
import { describe, expect, it } from 'vitest';
import { checkClaim } from './claims.js';
import type { CitableFact } from './types.js';

const N = 60_000;
const RUNS = ["'", '.', '-', "a'", 'a.', ' ', 'A', 'one ', '1,', 'led '];

describe('linear-time provenance checks', () => {
  it.each(RUNS)('fact made of a run of %j', (unit) => {
    const evil = unit.repeat(Math.ceil(N / unit.length)).slice(0, N);
    for (const tail of ['', 'x', '!', '\n']) {
      const fact: CitableFact = { id: 'f', itemId: 'r', text: evil + tail, tools: [evil] };
      const start = performance.now();
      checkClaim(
        { text: `Built ${unit.repeat(40)} Thing`.slice(0, 400), factIds: ['f'] },
        new Map([['f', fact]]),
        {
          path: 'x',
          postingTerms: ['Kafka', evil.slice(0, 80)],
          bannedPhrases: ['synergy'],
        },
      );
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });
});
