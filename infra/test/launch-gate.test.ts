/** T-991 AC 6: a deploy whose launch gate is not go, or cannot be read, keeps sign-up closed. */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { publicSignup } from '../src/launch-gate.js';

const dir = mkdtempSync(join(tmpdir(), 'gate-'));
afterAll(() => {
  rmSync(dir, { recursive: true });
});
const file = (text: string): string => {
  const path = join(dir, `${String(text.length)}.json`);
  writeFileSync(path, text);
  return path;
};

describe('the sign-up setting from the launch gate (T-991)', () => {
  it('T-991 AC 6: opens only on go: true', () => {
    expect(publicSignup(file('{"go": true}'))).toBe('true');
    for (const text of ['{"go": false}', '{"go": "true"}', '{}', 'null', 'not json'])
      expect(publicSignup(file(text))).toBe('false');
    expect(publicSignup(join(dir, 'missing.json'))).toBe('false');
    // With no argument it reads the committed gate.
    expect(['true', 'false']).toContain(publicSignup());
  });
});
