/** T-991: with sign-up closed, only a live invitation makes an account; existing people sign in. */
import { describe, expect, it } from 'vitest';
import { COOKIE } from '../../src/auth/cookies';
import { inviteHash } from '../../src/auth/invites';
import { Jar, makeStack, person, request, signIn, type Stack } from './flow';

const closed = async (...codes: string[]): Promise<Stack> => {
  const stack = await makeStack();
  stack.auth.identities.publicSignup = false;
  for (const code of codes)
    stack.auth.identities.invites.add(
      inviteHash(stack.auth.services.secrets.inviteKey, code).toString('hex'),
    );
  return stack;
};
const enter = (stack: Stack, jar: Jar, code: string) =>
  request(stack, jar, 'POST', '/v1/auth/invite', { body: { code } });

describe('sign-up by invitation (T-991)', () => {
  it('T-991 AC 1: a new person without a live code gets no account, session or device', async () => {
    const stack = await closed('AAAA-BBBB-CCCC');
    for (const code of [undefined, 'GUESSED0000']) {
      const jar = new Jar();
      if (code !== undefined) await enter(stack, jar, code);
      const res = await signIn(stack, jar, person(), 'passkey');
      expect(res.json()).toEqual({ status: 'invite_required' });
      expect(jar.get(COOKIE.session)).toBeUndefined();
      expect(jar.get(COOKIE.device)).toBeUndefined();
    }
    expect(await stack.auth.identities.findUserId(person().idp)).toBeNull();
    expect(stack.auth.provider.revoked).toHaveLength(2);
  });

  it('T-991 AC 1: a code makes one account, however it is typed', async () => {
    const stack = await closed('AAAA-BBBB-CCCC');
    const jar = new Jar();
    await enter(stack, jar, 'aaaa bbbb cccc');
    expect((await signIn(stack, jar, person(), 'passkey')).json()).toEqual({ status: 'signed_in' });
    expect(jar.get(COOKIE.invite)).toBeUndefined();
    const second = new Jar();
    await enter(stack, second, 'AAAA-BBBB-CCCC');
    expect((await signIn(stack, second, person(2), 'passkey')).json()).toEqual({
      status: 'invite_required',
    });
  });

  it('T-991 AC 3: an existing person signs in while sign-up is closed, and spends nothing', async () => {
    const stack = await makeStack();
    await signIn(stack, new Jar(), person(), 'passkey');
    stack.auth.identities.publicSignup = false;
    stack.auth.identities.invites.add(
      inviteHash(stack.auth.services.secrets.inviteKey, 'AAAA').toString('hex'),
    );
    const jar = new Jar();
    await enter(stack, jar, 'AAAA');
    expect((await signIn(stack, jar, person(), 'passkey')).json()).toEqual({ status: 'signed_in' });
    expect(stack.auth.identities.invites.size).toBe(1);
  });

  it('T-991 AC 4: no code appears in a cookie or the audit log', async () => {
    const stack = await closed('SECRETCODE42');
    const jar = new Jar();
    await enter(stack, jar, 'SECRETCODE42');
    const held = Buffer.from(jar.get(COOKIE.invite)?.split('.')[0] ?? '', 'base64url').toString();
    expect(held).not.toContain('SECRETCODE42');
    await signIn(stack, jar, person(), 'passkey');
    expect(JSON.stringify(stack.auth.audit.events)).not.toContain('SECRETCODE42');
  });
});
