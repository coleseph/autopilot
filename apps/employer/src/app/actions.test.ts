import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '00000000-0000-4000-8000-0000000000a1';
interface State {
  calls: { id: string; input: unknown }[];
  answer: unknown;
}
const state: State = vi.hoisted((): State => ({ calls: [], answer: { ok: true, value: {} } }));
class Redirect extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../lib/server.js', () => ({
  employer: (contract: { id: string }, input: unknown) => {
    state.calls.push({ id: contract.id, input });
    return Promise.resolve(state.answer);
  },
}));

const actions = await import('./actions.js');
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const redirectOf = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  return err instanceof Redirect ? err.message : null;
};

beforeEach(() => {
  state.calls = [];
  state.answer = { ok: true, value: {} };
});

describe('employer actions (T-965 part 3)', () => {
  it('refuses a bad form before any call', async () => {
    expect(await actions.createOrgAction({ ok: true }, form({ name: ' ' }))).toMatchObject({
      ok: false,
    });
    expect(
      await actions.createInvitationAction(
        { ok: true },
        form({ orgId: ORG, email: 'nope', role: 'owner' }),
      ),
    ).toMatchObject({ ok: false });
    expect(
      await redirectOf(actions.removeMemberAction(form({ orgId: '../x', memberId: ORG }))),
    ).toBe('/');
    expect(state.calls).toEqual([]);
  });

  it('shows an invitation code once, in the result only', async () => {
    const token = 'A'.repeat(43);
    state.answer = { ok: true, value: { id: ORG, token, expiresAt: '2027-01-01T00:00:00.000Z' } };
    const res = await actions.createInvitationAction(
      { ok: true },
      form({ orgId: ORG, email: ' Sam@Acme.example ', role: 'recruiter' }),
    );
    expect(res).toMatchObject({ ok: true, token });
    expect(state.calls[0]).toEqual({
      id: 'employer.invitations.create',
      input: { params: { orgId: ORG }, body: { email: 'Sam@Acme.example', role: 'recruiter' } },
    });
  });

  it('gives one answer for a malformed, unknown or used invitation code', async () => {
    const bad = await actions.acceptInvitationAction({ ok: true }, form({ token: 'short' }));
    state.answer = { ok: false, status: 404 };
    const unknown = await actions.acceptInvitationAction(
      { ok: true },
      form({ token: 'B'.repeat(43) }),
    );
    expect(bad).toEqual(unknown);
    expect(bad.message).toBe('That invitation code is not valid.');
  });

  it('sends a signed-out employer to sign in', async () => {
    state.answer = { ok: false, status: 401 };
    expect(await redirectOf(actions.createOrgAction({ ok: true }, form({ name: 'Acme' })))).toBe(
      '/sign-in',
    );
  });

  it('reports a refused role change on the members page as a status only', async () => {
    state.answer = { ok: false, status: 409 };
    expect(
      await redirectOf(
        actions.updateRoleAction(form({ orgId: ORG, memberId: ORG, role: 'viewer' })),
      ),
    ).toBe(`/orgs/${ORG}/members?refused=409`);
  });

  it('opens the new organisation after creating it', async () => {
    state.answer = { ok: true, value: { id: ORG } };
    expect(await redirectOf(actions.createOrgAction({ ok: true }, form({ name: 'Acme' })))).toBe(
      `/orgs/${ORG}/members`,
    );
  });
});
