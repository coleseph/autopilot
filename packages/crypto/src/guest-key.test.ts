import { describe, expect, it } from 'vitest';
import { DecryptionError, UserKey } from './user-key';
import { GuestKey, newGuestKeyBytes } from './guest-key';

const GUEST = '0193d1c4-7a1e-4c2b-9d6a-6f1e2a3b4c5d';
const ref = { userId: GUEST, table: 'guest_starts', column: 'enc_state', rowId: GUEST };

describe('GuestKey (T-863 D1)', () => {
  it('opens what it sealed, for the same guest only', () => {
    const bytes = newGuestKeyBytes();
    const sealed = new GuestKey(GUEST, bytes).encrypt(ref, 'nurse, Denver');
    expect(new GuestKey(GUEST, bytes).decryptString(ref, sealed)).toBe('nurse, Denver');
    expect(() => new GuestKey(GUEST, newGuestKeyBytes()).decrypt(ref, sealed)).toThrow(
      DecryptionError,
    );
    const other = { ...ref, userId: '0193d1c4-7a1e-4c2b-9d6a-000000000000' };
    expect(() => new GuestKey(other.userId, bytes).decrypt(other, sealed)).toThrow(DecryptionError);
  });

  it('is another kind of key than a user key, even with the same bytes', () => {
    const bytes = newGuestKeyBytes();
    const [guest, user] = [new GuestKey(GUEST, bytes), new UserKey(GUEST, 1, bytes)];
    expect(() => user.decrypt(ref, guest.encrypt(ref, 'x'))).toThrow('another key kind');
    expect(() => guest.decrypt(ref, user.encrypt(ref, 'x'))).toThrow('another key kind');
  });
});
