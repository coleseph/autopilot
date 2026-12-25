/** T-910: a lock conflict while rotating a refresh token is a transient 503, not a 500 or a sign-out. */
import { AppError } from '@autopilot/contracts';
import type { DataAccess } from '@autopilot/db';
import { describe, expect, it } from 'vitest';
import { createDbPairingStore, lockConflictIsTransient } from './db-stores.js';

const rotateWith = (err: Error) => {
  const access = { withUserTx: () => Promise.reject(err) } as unknown as DataAccess;
  return createDbPairingStore(access).rotate({
    audience: 'mobile',
    userId: '0190f000-0000-7000-8000-000000000001',
    presentedHash: new Uint8Array(32),
    nextHash: new Uint8Array(32),
  });
};

describe('T-910 refresh rotation lock conflicts', () => {
  it('T-910: a deadlock or serialisation failure while rotating answers unavailable', async () => {
    for (const err of [
      Object.assign(new Error('deadlock detected'), { code: '40P01' }),
      Object.assign(new Error('wrapped'), { cause: { code: '40001' } }),
    ]) {
      const out = await rotateWith(err).catch((e: unknown) => e);
      expect(out).toBeInstanceOf(AppError);
      expect((out as AppError).code).toBe('unavailable');
    }
  });

  it('any other database error passes through unchanged', async () => {
    const other = Object.assign(new Error('boom'), { code: '23505' });
    await expect(rotateWith(other)).rejects.toBe(other);
    expect(() => lockConflictIsTransient(new Error('plain'))).toThrow('plain');
  });
});
