import { describe, expect, it } from 'vitest';
import { fromBase64 } from './run.js';

describe('content fromBase64 (T-408 §18)', () => {
  it('decodes what the background encodes, byte for byte', () => {
    const bytes = new Uint8Array(70_000).map((_, i) => (i * 31) % 256);
    expect(fromBase64(Buffer.from(bytes).toString('base64'))).toEqual(bytes);
    expect(fromBase64('')).toEqual(new Uint8Array(0));
  });
});
