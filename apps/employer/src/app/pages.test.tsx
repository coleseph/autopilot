import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '00000000-0000-4000-8000-0000000000a1';
interface State {
  role: 'owner' | 'recruiter' | 'viewer';
  calls: string[];
  fail: boolean;
}
const state: State = vi.hoisted((): State => ({ role: 'owner', calls: [], fail: false }));

class Redirect extends Error {}
class NotFound extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new NotFound('not found');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('@autopilot/ui/styles.css', () => ({}));
vi.mock('../lib/session.js', () => ({
  currentEmployer: () =>
    Promise.resolve({ id: 'u1', email: 'pat@acme.example', displayName: 'Pat' }),
  myOrgs: () =>
    Promise.resolve([
      { id: ORG, name: 'Acme <b>Hiring</b>', role: state.role, verificationStatus: 'unverified' },
    ]),
  orgOf: (id: string) =>
    id === ORG
      ? Promise.resolve({
          id: ORG,
          name: 'Acme <b>Hiring</b>',
          role: state.role,
          verificationStatus: 'unverified',
        })
      : Promise.reject(new NotFound('not found')),
}));
vi.mock('../lib/server.js', () => ({
  employer: (contract: { id: string }) => {
    state.calls.push(contract.id);
    if (state.fail) return Promise.resolve({ ok: false, status: 503 });
    if (contract.id === 'employer.members.list')
      return Promise.resolve({
        ok: true,
        value: {
          items: [
            {
              employerUserId: '00000000-0000-4000-8000-0000000000b1',
              email: 'sam@acme.example',
              displayName: '<script>x</script>',
              role: 'recruiter',
            },
          ],
        },
      });
    if (contract.id === 'employer.invitations.list')
      return Promise.resolve({
        ok: true,
        value: {
          items: [
            {
              id: '00000000-0000-4000-8000-0000000000c1',
              email: 'new@acme.example',
              role: 'viewer',
              expiresAt: '2027-01-02T00:00:00.000Z',
              invitedBy: 'u1',
            },
          ],
        },
      });
    return Promise.resolve({ ok: false, status: 404 });
  },
}));

const { default: HomePage } = await import('./page.js');
const { default: SignInPage } = await import('./sign-in/page.js');
const { default: MembersPage } = await import('./orgs/[orgId]/members/page.js');
const { default: InvitationsPage } = await import('./orgs/[orgId]/invitations/page.js');
const { default: AcceptPage } = await import('./invitations/accept/page.js');
const { default: NewOrgPage } = await import('./orgs/new/page.js');

const html = async (el: Promise<React.ReactElement>) => renderToStaticMarkup(await el);
const orgPage = (refused?: string) => ({
  params: Promise.resolve({ orgId: ORG }),
  searchParams: Promise.resolve(refused === undefined ? {} : { refused }),
});

beforeEach(() => {
  state.role = 'owner';
  state.calls = [];
  state.fail = false;
});

describe('employer pages render (T-965 part 3)', () => {
  it('lists the organisations to pick from, as text', async () => {
    const out = await html(HomePage());
    expect(out).toContain(`href="/orgs/${ORG}/members"`);
    expect(out).toContain('Acme &lt;b&gt;Hiring&lt;/b&gt;');
    expect(out).toContain('Owner · Not verified');
    expect(out).toContain('href="/orgs/new"');
    expect(out).toContain('action="/auth/logout"');
  });

  it('shows a sign-in notice only for a known reason', async () => {
    expect(
      await html(SignInPage({ searchParams: Promise.resolve({ reason: 'failed' }) })),
    ).toContain('Sign-in did not finish');
    const odd = await html(SignInPage({ searchParams: Promise.resolve({ reason: '<x>' }) }));
    expect(odd).not.toContain('role="alert"');
    expect(odd).toContain('href="/auth/login"');
  });

  it('gives an owner the member controls and escapes member names', async () => {
    const out = await html(MembersPage(orgPage()));
    expect(out).toContain('&lt;script&gt;x&lt;/script&gt;');
    expect(out).not.toContain('<script>x</script>');
    expect(out).toContain('Change role');
    expect(out).toContain('Remove');
  });
});

describe('employer member pages render (T-965 part 3)', () => {
  it('shows a viewer or recruiter the members with no controls', async () => {
    for (const role of ['viewer', 'recruiter'] as const) {
      state.role = role;
      const out = await html(MembersPage(orgPage()));
      expect(out).toContain('sam@acme.example');
      expect(out).not.toContain('Change role');
      expect(out).not.toContain('Remove');
    }
  });

  it('turns a refused action into plain text and ignores other values', async () => {
    expect(await html(MembersPage(orgPage('409')))).toContain('must keep at least one owner');
    expect(await html(MembersPage(orgPage('<b>')))).not.toContain('role="alert"');
  });

  it('answers a malformed or foreign organisation id with not found, before any call', async () => {
    await expect(
      MembersPage({
        params: Promise.resolve({ orgId: 'nope' }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toBeInstanceOf(NotFound);
    await expect(
      MembersPage({
        params: Promise.resolve({ orgId: '00000000-0000-4000-8000-0000000000ff' }),
        searchParams: Promise.resolve({}),
      }),
    ).rejects.toBeInstanceOf(NotFound);
    expect(state.calls).toEqual([]);
  });
});

describe('employer organisation pages render (T-965 part 3)', () => {
  it('lets only an owner see and manage invitations', async () => {
    const owner = await html(InvitationsPage(orgPage()));
    expect(owner).toContain('new@acme.example');
    expect(owner).toContain('Revoke');
    expect(owner).toContain('name="email"');
    state.role = 'recruiter';
    state.calls = [];
    const other = await html(InvitationsPage(orgPage()));
    expect(other).toContain('Only an owner can invite');
    expect(other).not.toContain('name="email"');
    expect(state.calls).toEqual([]);
  });

  it('says so when a list cannot be loaded', async () => {
    state.fail = true;
    expect(await html(MembersPage(orgPage()))).toContain('Members could not be loaded');
  });

  it('takes an invitation code in a form field, never from the URL', async () => {
    const out = await html(AcceptPage());
    expect(out).toContain('name="token"');
    expect(out).toContain('pat@acme.example');
    expect(out).toContain('autoComplete="off"');
  });

  it('asks for an organisation name to create', async () => {
    const out = await html(NewOrgPage());
    expect(out).toContain('name="name"');
    expect(out).toContain('cannot reach candidates');
  });
});
