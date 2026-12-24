import { describe, expect, it } from 'vitest';
import { TRAPPED } from '../test/hermes-trap.js';

describe('the Hermes trap', () => {
  it.each(TRAPPED)('makes %s throw when this package reads it', (name) => {
    const read = (): unknown => (globalThis as unknown as Record<string, unknown>)[name];
    expect(read).toThrow('not available on Hermes');
  });

  it('lets Node itself keep using them', () => {
    // Response reads Buffer inside Node; that must not trip the trap.
    expect(new Response('ok').ok).toBe(true);
  });
});
