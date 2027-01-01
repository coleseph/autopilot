import { SPEECH_MICROS_PER_MINUTE } from '@autopilot/core';
import { expect, it } from 'vitest';
import { TRANSCRIBE_USD_PER_MINUTE } from './cogs.js';

it('T-848 D8: the practice interview table uses the same speech price as the usage ledger', () => {
  expect(SPEECH_MICROS_PER_MINUTE).toBe(Math.round(TRANSCRIBE_USD_PER_MINUTE * 1_000_000));
});
