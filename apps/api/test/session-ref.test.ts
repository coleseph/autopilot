import { describe, expect, it } from 'vitest';
import { approvalSessionKey } from '../src/agents/routes';
import { sessionRef } from '../src/auth/session-ref';
import { R1, USER_A } from './helpers';

describe('T-906 the sign-in a request came from', () => {
  it('is the web session, else pair:<id> for a paired device, else null', () => {
    expect(sessionRef({ sid: 'sess_1' })).toBe('sess_1');
    expect(sessionRef({ pairingId: R1 })).toBe(`pair:${R1}`);
    expect(sessionRef({})).toBeNull();
  });

  it('binds agent approval to the web session or the phone, never the extension', () => {
    expect(approvalSessionKey({ userId: USER_A, audience: 'web', sid: 'sess_1' })).toBe('sess_1');
    expect(approvalSessionKey({ userId: USER_A, audience: 'web' })).toBeNull();
    expect(approvalSessionKey({ userId: USER_A, audience: 'mobile', pairingId: R1 })).toBe(
      `pair:${R1}`,
    );
    expect(approvalSessionKey({ userId: USER_A, audience: 'mobile' })).toBeNull();
    expect(approvalSessionKey({ userId: USER_A, audience: 'extension', pairingId: R1 })).toBeNull();
  });
});
