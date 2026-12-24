/**
 * CO-26: the SQL helper app_user_is_established holds the same two numbers as the intent
 * promotion rule in review.ts. They are literals in a migration, so this test parses the
 * migration and fails if either one differs from the exported constant.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ESTABLISHED_AFTER_DAYS, ESTABLISHED_MIN_OBSERVATIONS } from '../review.js';

const sql = readFileSync(
  new URL('../../../db/migrations/0080_co26_established_reporters.sql', import.meta.url),
  'utf8',
);

describe('CO-26 established account rule', () => {
  it('uses the same age as the exemplar promotion rule', () => {
    const m = /interval '(\d+) days'/.exec(sql);
    expect(Number(m?.[1])).toBe(ESTABLISHED_AFTER_DAYS);
  });

  it('uses the same observation floor as the exemplar promotion rule', () => {
    const m = /count\(\*\) >= (\d+)/.exec(sql);
    expect(Number(m?.[1])).toBe(ESTABLISHED_MIN_OBSERVATIONS);
  });
});
