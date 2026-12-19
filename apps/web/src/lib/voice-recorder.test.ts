import { describe, expect, it } from 'vitest';
import {
  MAX_ANSWER_SECONDS,
  MIC_TEXT,
  formatClock,
  micProblem,
  pickMimeType,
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
});
