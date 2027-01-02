import { describe, expect, it } from 'vitest';
import { MAX_STRING, scrubString } from './scrub.js';

describe('scrubString (shared by the server logger and the phone log, T-911 R12)', () => {
  it.each([
    ['email', 'reach me at a.b+c@example.co.uk now'],
    ['ssn', 'ssn 123-45-6789'],
    ['bearer', 'Authorization: Bearer abcdefgh12345678'],
    ['jwt', `token eyJ${'a'.repeat(10)}.${'b'.repeat(10)}.${'c'.repeat(10)}`],
    // Built at run time, so the secret scanner never sees a key-shaped literal in the source.
    ['aws-key', ['AKIA', 'ABCDEFGHIJKLMNOP'].join('')],
    ['phone', 'call (415) 555-0100'],
    ['dob', 'dob: 1990-01-02'],
    ['secret', `k ${'a1'.repeat(25)}`],
  ])('masks a %s', (kind, input) => {
    expect(scrubString(input)).toContain(`[SCRUBBED:${kind}]`);
  });

  it('keeps UUIDs and ISO timestamps', () => {
    const s = 'id 0b6c8a4e-2f0d-4b8e-9c1a-3d5e7f9a1b2c at 2026-12-25T03:00:00.000Z';
    expect(scrubString(s)).toBe(s);
  });

  it('drops every bound value of a failed query, over several lines and when escaped', () => {
    const sql = 'Failed query: select $1';
    expect(scrubString(`${sql}\nparams: Ann Lee,90000\nsecond line`)).toBe(
      `${sql}\nparams: [SCRUBBED:params]`,
    );
    expect(scrubString(JSON.stringify(`${sql}\nparams: Ann Lee`))).not.toContain('Ann');
    expect(scrubString('the params: a, b')).toBe('the params: a, b');
  });

  it('truncates past MAX_STRING', () => {
    const out = scrubString('x '.repeat(MAX_STRING));
    expect(out.endsWith('[truncated]')).toBe(true);
    expect(out.length).toBe(MAX_STRING + '[truncated]'.length);
  });
});
