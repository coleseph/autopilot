/**
 * T-953: checks on the terms register that need node (packages/core has no node types): the plain
 * sha256 in core agrees with node:crypto, and the module that holds the register never names a site
 * that is never automated (AC 4).
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../../packages/core/src/policy/sha256.js';

const node = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

describe('terms register (T-953)', () => {
  it('sha256Hex agrees with node:crypto for any text, across the block edges', () => {
    for (const n of [0, 54, 55, 56, 57, 63, 64, 65, 119, 120, 128]) {
      expect(sha256Hex('a'.repeat(n))).toBe(node('a'.repeat(n)));
    }
    for (const text of [
      'é',
      'naïve café',
      '日本語のテキスト',
      '😀 emoji',
      'line\nbreak\r\n',
      'x'.repeat(1000),
    ]) {
      expect(sha256Hex(text)).toBe(node(text));
    }
  });

  it('T-953 AC 5: the register module and its resolver never name LinkedIn, Indeed or Glassdoor', () => {
    for (const f of ['submission-terms.ts', 'submission-terms-resolve.ts']) {
      const source = readFileSync(
        new URL(`../../packages/core/src/policy/${f}`, import.meta.url),
        'utf8',
      );
      expect(source).not.toMatch(/linkedin|indeed|glassdoor/iu);
    }
  });
});
