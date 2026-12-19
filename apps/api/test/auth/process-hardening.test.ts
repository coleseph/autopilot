/** T-710 regression tests (written before the fixes): audit failures and audit trace ids. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_IDLE_S } from '@autopilot/contracts';
import { errors } from '../helpers';
import { Jar, makeStack, person, request, signIn } from './flow';

describe('session expiry audit (F-10 b, c)', () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason);
  };
  beforeEach(() => {
    unhandled.length = 0;
    errors.length = 0;
    process.on('unhandledRejection', onUnhandled);
  });
  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    vi.restoreAllMocks();
  });

  it('a rejected audit write does not crash the process and is logged with the request trace id (AC 1)', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'passkey');
    stack.auth.advance((SESSION_IDLE_S + 60) * 1000);
    vi.spyOn(stack.auth.audit, 'record').mockRejectedValue(new Error('database is down'));
    const res = await request(stack, jar, 'GET', '/v1/auth/me');
    // The request still gets its normal answer.
    expect(res.statusCode).toBe(401);
    // Let any floating rejection surface.
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(unhandled).toEqual([]);
    const logged = errors.find(
      (e) => (e as { traceId?: string }).traceId === res.headers['x-request-id'],
    );
    expect(logged).toBeDefined();
  });

  it('expired-session audit rows carry the server trace id; a client x-request-id is never stored (AC 2)', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(), 'passkey');
    stack.auth.advance((SESSION_IDLE_S + 60) * 1000);
    const res = await request(stack, jar, 'GET', '/v1/auth/me', {
      headers: { 'x-request-id': 'attacker-chosen-id' },
    });
    const row = stack.auth.audit.events.find((e) => e.name === 'auth.session.expired_idle');
    expect(row).toBeDefined();
    expect(row?.traceId).toBe(res.headers['x-request-id']);
    expect(row?.traceId).not.toBe('attacker-chosen-id');
    expect(JSON.stringify(stack.auth.audit.events)).not.toContain('attacker-chosen-id');
  });
});
