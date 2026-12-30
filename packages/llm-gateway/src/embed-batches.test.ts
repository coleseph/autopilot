import { describe, expect, it } from 'vitest';
import { EMBED_BATCH_SIZE, EMBED_BATCH_TOKENS, embedBatches } from './embed.js';

const ofLength = (count: number, chars: number) =>
  Array.from({ length: count }, (_, id) => ({ id, chars }));

describe('T-824 embedBatches', () => {
  it('fills a call with short texts up to the text limit, in order', () => {
    const items = ofLength(EMBED_BATCH_SIZE + 3, 300);
    const batches = embedBatches(items, (i) => i.chars);
    expect(batches.map((b) => b.length)).toEqual([EMBED_BATCH_SIZE, 3]);
    expect(batches.flat()).toEqual(items);
  });

  it('cuts long texts by tokens before the text limit is reached', () => {
    const batches = embedBatches(ofLength(60, 16_000), (i) => i.chars);
    const perCall = Math.floor(EMBED_BATCH_TOKENS / Math.ceil(16_000 / 3));
    expect(batches[0]).toHaveLength(perCall);
    expect(perCall).toBeLessThan(EMBED_BATCH_SIZE);
  });

  it('counts a text longer than what is sent at the length that is sent', () => {
    const huge = embedBatches(ofLength(2, 5_000_000), (i) => i.chars);
    expect(huge).toHaveLength(1);
  });

  it('makes no call for no texts', () => {
    expect(embedBatches([], () => 1)).toEqual([]);
  });
});
