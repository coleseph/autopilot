import { describe, expect, it } from 'vitest';
import {
  MAX_ANSWER_SECONDS,
  MIC_TEXT,
  formatClock,
  micProblem,
  pickMimeType,
  readLimited,
} from './voice-recorder.js';

describe('voice recorder rules (T-602)', () => {
  it('caps an answer at 180 seconds, matching the API', () => {
    expect(MAX_ANSWER_SECONDS).toBe(180);
  });

  it('picks the first type this browser supports, or none', () => {
    expect(pickMimeType(() => true)).toBe('audio/webm;codecs=opus');
    expect(pickMimeType((t) => t === 'audio/mp4')).toBe('audio/mp4');
    expect(pickMimeType(() => false)).toBeNull();
  });

  it('formats the clock and never goes negative', () => {
    expect(formatClock(0)).toBe('0:00');
    expect(formatClock(65_400)).toBe('1:05');
    expect(formatClock(180_000)).toBe('3:00');
    expect(formatClock(-5)).toBe('0:00');
  });

  it('names a mic problem and always points to typing', () => {
    const denied = new DOMException('no', 'NotAllowedError');
    expect(micProblem(denied)).toBe('denied');
    expect(micProblem(new DOMException('none', 'NotFoundError'))).toBe('no_device');
    expect(micProblem(new Error('boom'))).toBe('failed');
    expect(micProblem('x')).toBe('failed');
    for (const text of Object.values(MIC_TEXT)) expect(text).toMatch(/type/i);
  });

  it('reads a body up to the limit and refuses a chunked body past it without buffering it all', async () => {
    const chunked = (chunks: number[]) => {
      let pulled = 0;
      return {
        stream: new ReadableStream<Uint8Array>({
          pull(c) {
            const n = chunks[pulled++];
            if (n === undefined) c.close();
            else c.enqueue(new Uint8Array(n).fill(7));
          },
        }),
        pulled: () => pulled,
      };
    };
    const ok = chunked([4, 4]);
    expect((await readLimited(ok.stream, 8))?.byteLength).toBe(8);
    const big = chunked([6, 6, 6, 6, 6, 6]);
    expect(await readLimited(big.stream, 8)).toBeNull();
    expect(big.pulled()).toBeLessThan(6); // stopped reading once over the limit
    expect((await readLimited(null, 8))?.byteLength).toBe(0);
  });
});
