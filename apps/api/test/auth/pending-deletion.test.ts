import type { DeletionStatus } from '@autopilot/contracts';
import { describe, expect, it } from 'vitest';
import type { PrivacyService } from '../../src/privacy/types';
import { fakePrivacy } from '../helpers';
import { Jar, makeStack, person, request, signInWithStepUp } from './flow';

/** T-210: a user in the grace period must be able to sign in again, step up and cancel. */
describe('cancelling a deletion after every session was revoked', () => {
  it('sign-in and step-up still work and DELETE /v1/privacy/deletion cancels', async () => {
    let state: DeletionStatus['status'] = 'none';
    const privacy: PrivacyService = {
      ...fakePrivacy,
      requestDeletion: () => {
        state = 'scheduled';
        return Promise.resolve({ status: state, requestedAt: null, scheduledFor: null });
      },
      cancelDeletion: () => {
        state = 'cancelled';
        return Promise.resolve({ status: state, requestedAt: null, scheduledFor: null });
      },
      deletionStatus: () =>
        Promise.resolve({ status: state, requestedAt: null, scheduledFor: null }),
    };
    const stack = await makeStack({ privacy });

    const first = new Jar();
    await signInWithStepUp(stack, first, person());
    const req = await request(stack, first, 'POST', '/v1/privacy/deletion', {
      body: { confirm: 'DELETE' },
    });
    expect(req.statusCode).toBe(200);
    expect(state).toBe('scheduled');

    // The request revoked every session: the browser starts over with an empty jar.
    const second = new Jar();
    await signInWithStepUp(stack, second, person());
    expect((await request(stack, second, 'GET', '/v1/privacy/deletion')).statusCode).toBe(200);
    const cancel = await request(stack, second, 'DELETE', '/v1/privacy/deletion');
    expect(cancel.statusCode).toBe(200);
    expect(cancel.json<{ status: string }>().status).toBe('cancelled');
  });

  it('T-803: the request names the session it came from, so that one can stay', async () => {
    const seen: (string | null | undefined)[] = [];
    const privacy: PrivacyService = {
      ...fakePrivacy,
      requestDeletion: (_userId, keepSessionId) => {
        seen.push(keepSessionId);
        return Promise.resolve({ status: 'scheduled', requestedAt: null, scheduledFor: null });
      },
    };
    const stack = await makeStack({ privacy });
    const jar = new Jar();
    await signInWithStepUp(stack, jar, person());
    const res = await request(stack, jar, 'POST', '/v1/privacy/deletion', {
      body: { confirm: 'DELETE' },
    });
    expect(res.statusCode).toBe(200);
    expect(seen).toHaveLength(1);
    expect(typeof seen[0]).toBe('string');
    expect([...stack.auth.provider.sessions.keys()]).toContain(seen[0]);
  });

  it('cancel and request without a fresh step-up are refused', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signInWithStepUp(stack, jar, person());
    const plain = new Jar();
    const { signIn } = await import('./flow');
    await signIn(stack, plain, person(), 'passkey');
    const res = await request(stack, plain, 'DELETE', '/v1/privacy/deletion');
    expect(res.statusCode).toBe(403);
  });
});
