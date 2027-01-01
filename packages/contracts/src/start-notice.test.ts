import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { START_NOTICE } from './start-notice';

/** One digest per version that a visitor may have seen. Add a line; never change one. */
const DIGESTS: Readonly<Record<number, string>> = {
  1: '06d210eba77a9b8ad509fe6fc6c79aa1e7063f2e72d48e1cd90b0b11164e363f',
};

describe('START_NOTICE (T-863 D5)', () => {
  it('changes its version when a word changes', () => {
    const digest = createHash('sha256')
      .update(JSON.stringify([START_NOTICE.message, START_NOTICE.resume]))
      .digest('hex');
    expect(DIGESTS[START_NOTICE.version]).toBe(digest);
  });

  it('names the provider and says that it is software', () => {
    expect(START_NOTICE.message).toMatch(/Anthropic/u);
    expect(START_NOTICE.message).toMatch(/not a person/u);
    expect(START_NOTICE.resume).toMatch(/Anthropic.*24 hours/u);
  });
});
