/**
 * The accepted risk of T-863, measured: how many self-descriptions that nobody tuned the screen on pass as
 * clean. It fails only when that gets worse. Do not add a pattern to make this number smaller.
 */
import { describe, expect, it } from 'vitest';
import fresh from './screen.fresh.fixtures.json';
import { screenStartText } from './screen.js';

/** At the merge of T-864. Lower it when the screen gets better by other means. */
const MISSED_AT_MOST = 12;

describe('T-863 section 3: what the S3 screen misses on words it has not seen', () => {
  it('reports the number of misses, and it does not grow', async ({ annotate }) => {
    const missed = fresh.sentences.filter((s) => screenStartText(s).result === 'clean').length;
    await annotate(`${String(missed)} of ${String(fresh.sentences.length)} not caught`);
    expect(missed).toBeLessThanOrEqual(MISSED_AT_MOST);
  });
});
