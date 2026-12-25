/**
 * T-910 section 5.3: a phone whose refresh response was lost presents its used token again after
 * the 10 s grace. With a fresh proof from the pairing's device key and no successor used, that is
 * a late retry, not a theft: the lost successor is revoked and a fresh one issued, at most three
 * times per family in 24 hours. Every other repeat is still a reuse that revokes the family.
 */
import { describe, expect, it } from 'vitest';
import { MOBILE_LATE_RETRY } from '../../src/auth/limits';
import { makeStack } from './flow';
import { audits, me, pairPhone, proof, refresh, refreshWith, type Tokens } from './mobile-flow';

const HOUR = 3_600_000;

describe('T-910 late retry of a mobile refresh', () => {
  it('a used token sent again after the grace, with a fresh proof and its successor unused, gets fresh tokens and is audited with the gap', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const lost = await refreshWith(stack, device, tokens.refreshToken);
    expect(lost.statusCode).toBe(200);
    // The phone never saw `lost`: it went offline, and comes back two hours later.
    stack.auth.advance(2 * HOUR);
    const retry = await refreshWith(stack, device, tokens.refreshToken);
    expect(retry.statusCode).toBe(200);
    const fresh = retry.json<Tokens>();
    expect(audits(stack, 'auth.mobile.refresh_retry')).toEqual([
      expect.objectContaining({ outcome: 'ok', detail: 'gap:7200s' }),
    ]);
    expect(audits(stack, 'auth.mobile.refresh_reuse')).toEqual([]);
    expect((await me(stack, fresh.accessToken)).statusCode).toBe(200);
    expect((await refreshWith(stack, device, fresh.refreshToken)).statusCode).toBe(200);
  });

  it('the successor a late retry replaced is a second holder: using it revokes the family', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const lost = (await refreshWith(stack, device, tokens.refreshToken)).json<Tokens>();
    stack.auth.advance(60_000);
    const fresh = (await refreshWith(stack, device, tokens.refreshToken)).json<Tokens>();
    const stolen = await refreshWith(stack, device, lost.refreshToken);
    expect(stolen.statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.refresh_reuse')).toHaveLength(1);
    expect((await refreshWith(stack, device, fresh.refreshToken)).statusCode).toBe(401);
  });

  it('a replayed proof from the original refresh cannot start a late retry, and the token survives', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const original = proof(stack, device, tokens.refreshToken);
    expect((await refresh(stack, tokens.refreshToken, original)).statusCode).toBe(200);
    // Past the grace but inside the proof's iat window: the jti was already spent.
    stack.auth.advance(20_000);
    expect((await refresh(stack, tokens.refreshToken, original)).statusCode).toBe(401);
    // Past the iat window: the proof is stale.
    stack.auth.advance(60_000);
    expect((await refresh(stack, tokens.refreshToken, original)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.proof_replay').map((e) => e.detail)).toEqual(['replay']);
    expect(audits(stack, 'auth.mobile.proof_invalid').map((e) => e.detail)).toEqual(['iat']);
    expect(audits(stack, 'auth.mobile.refresh_retry')).toEqual([]);
    // Nothing was rotated or revoked: a fresh proof still gets its late retry.
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(200);
  });

  it('at most three late retries per family in 24 hours; the fourth is a reuse', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    expect(MOBILE_LATE_RETRY.maxPerWindow).toBe(3);
    await refreshWith(stack, device, tokens.refreshToken);
    for (let i = 0; i < 3; i++) {
      stack.auth.advance(60_000);
      const r = await refreshWith(stack, device, tokens.refreshToken);
      expect(r.statusCode).toBe(200);
    }
    stack.auth.advance(60_000);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.refresh_retry')).toHaveLength(3);
    expect(audits(stack, 'auth.mobile.refresh_reuse')).toHaveLength(1);
  });

  it('more than 24 hours after first use, a repeat is a reuse', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    await refreshWith(stack, device, tokens.refreshToken);
    stack.auth.advance(MOBILE_LATE_RETRY.windowMs + 1000);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.refresh_reuse')).toHaveLength(1);
  });

  it('the audit carries the pairing and the gap, never a token', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const pairingId = audits(stack, 'auth.mobile.paired')[0]?.subjectId;
    expect(pairingId).toEqual(expect.any(String));
    const lost = (await refreshWith(stack, device, tokens.refreshToken)).json<Tokens>();
    stack.auth.advance(60_000);
    const fresh = (await refreshWith(stack, device, tokens.refreshToken)).json<Tokens>();
    const [event] = audits(stack, 'auth.mobile.refresh_retry');
    expect(event?.subjectId).toBe(pairingId);
    const all = JSON.stringify(stack.auth.audit.events);
    for (const t of [tokens, lost, fresh])
      for (const v of [t.refreshToken, t.accessToken]) expect(all).not.toContain(v);
  });

  it('T-910: a proof without ath, or with the ath of another token, is refused and the token survives', async () => {
    const stack = await makeStack();
    const { tokens, device } = await pairPhone(stack);
    const other = `${tokens.refreshToken}x`;
    for (const p of [
      proof(stack, device, tokens.refreshToken, { ath: undefined }),
      proof(stack, device, other),
    ])
      expect((await refresh(stack, tokens.refreshToken, p)).statusCode).toBe(401);
    expect(audits(stack, 'auth.mobile.proof_invalid').map((e) => e.detail)).toEqual(['ath', 'ath']);
    expect((await refreshWith(stack, device, tokens.refreshToken)).statusCode).toBe(200);
  });
});
