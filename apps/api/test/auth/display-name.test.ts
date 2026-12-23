import { describe, expect, it } from 'vitest';
import { displayNameOf } from '../../src/auth/workos';
import { Jar, makeStack, person, request, signIn } from './flow';

describe('displayNameOf', () => {
  it('trims, drops control characters and caps at 60', () => {
    expect(displayNameOf('  Ada  ')).toBe('Ada');
    expect(displayNameOf('Ad\u0000a\u001f\n')).toBe('Ada');
    expect(displayNameOf('x'.repeat(100))).toHaveLength(60);
  });

  it('is undefined for nothing, blank or control-only names', () => {
    expect(displayNameOf(undefined)).toBeUndefined();
    expect(displayNameOf(null)).toBeUndefined();
    expect(displayNameOf('   ')).toBeUndefined();
    expect(displayNameOf('\u0000\u0007')).toBeUndefined();
  });
});

describe('auth.me display name', () => {
  it("returns the provider's first name for the shell label", async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(1), 'passkey', { firstName: 'Ada' });
    const me = await request(stack, jar, 'GET', '/v1/auth/me');
    expect(me.statusCode).toBe(200);
    expect(me.json<{ displayName?: string }>().displayName).toBe('Ada');
  });

  it('omits it when the provider has no first name', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(2), 'passkey');
    const me = await request(stack, jar, 'GET', '/v1/auth/me');
    expect(me.json<Record<string, unknown>>()).not.toHaveProperty('displayName');
  });

  it('is never written to the audit trail', async () => {
    const stack = await makeStack();
    const jar = new Jar();
    await signIn(stack, jar, person(3), 'passkey', { firstName: 'Grace' });
    await request(stack, jar, 'GET', '/v1/auth/me');
    expect(JSON.stringify(stack.auth.audit.events)).not.toContain('Grace');
  });
});
