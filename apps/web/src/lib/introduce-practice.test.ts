import { INTRO_PRACTICE_KEY } from '@autopilot/app-client/introduce';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('practising an introduction with the existing rubric (T-846)', () => {
  it('points only at questions that are in the reviewed common pack', () => {
    const pack = readFileSync(
      new URL('../../../../packages/intents/interview-packs/_common.yaml', import.meta.url),
      'utf8',
    );
    const keys = Object.values(INTRO_PRACTICE_KEY);
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).toMatch(/^common:[A-Za-z0-9_-]{1,64}$/u);
      expect(pack).toContain(`id: ${key.slice('common:'.length)}`);
    }
  });
  it('leaves out the kinds that have no question there: the clock only', () => {
    for (const k of ['fair_table', 'gap', 'career_change'] as const)
      expect(INTRO_PRACTICE_KEY[k]).toBeUndefined();
  });
});
