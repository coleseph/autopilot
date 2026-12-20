import { describe, expect, it } from 'vitest';
import { createPairingMeta, pairingStateOf, uuidV4 } from './pairing-state.js';
import { fakeArea, testCrypto } from './test-helpers.js';

describe('pairing state (T-726 §3.2)', () => {
  it.each([
    [true, true, 'revoked', 'paired'],
    [false, false, null, 'never_paired'],
    [false, true, null, 'session_ended'],
    [false, true, 'revoked', 'revoked'],
    [false, true, 'disconnected', 'never_paired'],
  ] as const)('tokens=%s pairedBefore=%s reason=%s -> %s', (paired, before, reason, want) => {
    expect(pairingStateOf(paired, before, reason)).toBe(want);
  });

  it('makes RFC 4122 version 4 ids', () => {
    for (let i = 0; i < 20; i++) {
      expect(uuidV4(testCrypto)).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  it('keeps one install id, even for concurrent first calls, and ignores a corrupt stored one', async () => {
    const local = fakeArea();
    const meta = createPairingMeta(local, testCrypto);
    const [a, b] = await Promise.all([meta.installationId(), meta.installationId()]);
    expect(a).toBe(b);
    expect(await meta.installationId()).toBe(a);
    await local.set({ installationId: 'not-a-uuid', pairedBefore: 'yes', lastUnpairReason: 'x' });
    expect(await createPairingMeta(local, testCrypto).state(false)).toEqual({
      state: 'never_paired',
      deviceLabel: null,
    });
    expect(await createPairingMeta(local, testCrypto).installationId()).not.toBe('not-a-uuid');
  });

  it('a completed pairing clears the unpair reason and keeps a valid label only', async () => {
    const local = fakeArea();
    const meta = createPairingMeta(local, testCrypto);
    await meta.markUnpaired('revoked');
    expect((await meta.state(false)).state).toBe('revoked');
    await meta.markPaired('x'.repeat(200));
    expect(await meta.state(false)).toEqual({ state: 'session_ended', deviceLabel: null });
    await meta.markPaired('Work laptop');
    expect((await meta.state(false)).deviceLabel).toBe('Work laptop');
  });
});
