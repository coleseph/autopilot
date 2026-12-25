import { beforeAll, describe, expect, it } from 'vitest';
import { AuditSessionMissingError, PRE_SESSION_AUDIT_ACTIONS, auditOrigin } from './audit.js';
import {
  bindRequestPrincipal,
  NoActiveSpanError,
  startRequestTrace,
  withSystemTrace,
} from './origin.js';
import { installTestTracer } from './test-support.js';

const TRACE = 'b'.repeat(32);

function inRequest<T>(
  principal: { audience: 'web' | 'extension' | 'mobile'; sessionId: string | null } | null,
  fn: () => T,
): T {
  const req = startRequestTrace({ traceId: TRACE, name: 'request' });
  let out: T | undefined;
  let threw: Error | undefined;
  req.enter(() => {
    if (principal) bindRequestPrincipal(principal);
    try {
      out = fn();
    } catch (e) {
      threw = e as Error;
    }
  });
  req.end();
  if (threw !== undefined) throw threw;
  return out as T;
}

describe('audit origin (T-805)', () => {
  beforeAll(() => {
    installTestTracer();
  });

  it('throws NoActiveSpanError with no origin, before anything is written', () => {
    expect(() => auditOrigin('auto.enable')).toThrow(NoActiveSpanError);
  });

  it('a web request with a session records its trace and session', () => {
    expect(
      inRequest({ audience: 'web', sessionId: 'sess_1' }, () => auditOrigin('auto.enable')),
    ).toEqual({
      traceId: TRACE,
      sessionId: 'sess_1',
    });
  });

  it('a web request without a session cannot write a session action', () => {
    expect(() =>
      inRequest({ audience: 'web', sessionId: null }, () => auditOrigin('auto.enable')),
    ).toThrow(AuditSessionMissingError);
  });

  it.each(PRE_SESSION_AUDIT_ACTIONS)(
    '%s is allowed without a session and records session none',
    (action) => {
      expect(inRequest({ audience: 'web', sessionId: null }, () => auditOrigin(action))).toEqual({
        traceId: TRACE,
        sessionId: null,
      });
    },
  );

  it('a request before the principal resolves (audience null) is not a web session failure', () => {
    expect(inRequest(null, () => auditOrigin('auth.session.expired_idle')).sessionId).toBeNull();
  });

  it('an extension request records its pairing subject as the session', () => {
    expect(
      inRequest({ audience: 'extension', sessionId: 'pair:p1' }, () =>
        auditOrigin('extension.pair'),
      ),
    ).toMatchObject({
      sessionId: 'pair:p1',
    });
  });

  it('a system origin has its trace and no session', async () => {
    const r = await withSystemTrace('ops_script', () =>
      Promise.resolve(auditOrigin('data.delete')),
    );
    expect(r.sessionId).toBeNull();
    expect(r.traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('the pre-session list is closed', () => {
    expect([...PRE_SESSION_AUDIT_ACTIONS]).toEqual([
      'auth.sign_in.failure',
      'auth.lockout',
      'auth.device.new',
    ]);
  });
});
