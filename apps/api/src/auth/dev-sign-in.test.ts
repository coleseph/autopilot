/**
 * The dev sign-in provider (T-701 AC 5) can complete a step-up locally: its one user has a TOTP
 * factor that accepts the fake provider's fixed code, and nothing else (T-728 step 6 pairs the
 * extension through the real step-up route).
 */
import { describe, expect, it } from 'vitest';
import { DevSignInProvider } from './fake-provider.js';

describe('DevSignInProvider step-up (T-728)', () => {
  it('gives the dev user one TOTP factor that verifies only the fixed code', async () => {
    const p = new DevSignInProvider('dev@example.test');
    const [user] = [...p.factors.keys()];
    if (user === undefined) throw new Error('no dev user');
    const factors = await p.listTotpFactors(user);
    expect(factors).toEqual([{ id: 'totp_dev' }]);
    const a = await p.challenge('totp_dev');
    expect(await p.verifyChallenge(a.challengeId, '000000')).toBe(false);
    expect(await p.verifyChallenge(a.challengeId, p.validTotpCode)).toBe(true);
    expect(await p.listTotpFactors('user_someone_else')).toEqual([]);
  });
});
