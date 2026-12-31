import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const COMPANY = '00000000-0000-4000-8000-0000000000c1';
const PERM = '00000000-0000-4000-8000-0000000000d1';
const JOB = '00000000-0000-4000-8000-0000000000e1';
interface State {
  role: 'owner' | 'recruiter';
  answers: Record<string, unknown>;
  calls: { id: string; input: unknown }[];
}
const state: State = vi.hoisted((): State => ({ role: 'owner', answers: {}, calls: [] }));
class Redirect extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new Error('not found');
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('@autopilot/ui/styles.css', () => ({}));
vi.mock('../lib/session.js', () => ({
  currentEmployer: () =>
    Promise.resolve({ id: 'u1', email: 'pat@acme.example', displayName: 'Pat' }),
  orgOf: () =>
    Promise.resolve({ id: ORG, name: 'Acme', role: state.role, verificationStatus: 'verified' }),
}));
vi.mock('../lib/server.js', () => ({
  employer: (contract: { id: string }, input: unknown) => {
    state.calls.push({ id: contract.id, input });
    return Promise.resolve(state.answers[contract.id] ?? { ok: true, value: {} });
  },
}));

const actions = await import('./linked-actions.js');
const { default: LinkedJobsPage } = await import('./orgs/[orgId]/linked-jobs/page.js');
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
const page = async (searchParams: Record<string, string> = {}) =>
  renderToStaticMarkup(
    await LinkedJobsPage({
      params: Promise.resolve({ orgId: ORG }),
      searchParams: Promise.resolve(searchParams),
    }),
  );

beforeEach(() => {
  state.role = 'owner';
  state.calls = [];
  state.answers = {
    'employer.links.list': {
      ok: true,
      value: {
        items: [
          {
            id: PERM,
            url: 'https://acme.com/careers',
            status: 'listed',
            code: null,
            jobCount: 3,
            createdAt: '2026-12-31T00:00:00.000Z',
          },
        ],
      },
    },
    'employer.companies.list': {
      ok: true,
      value: { items: [{ companyId: COMPANY, name: 'Acme' }] },
    },
    'employer.permissions.list': { ok: true, value: { items: [] } },
    'employer.jobs.claimable': { ok: true, value: { items: [{ jobId: JOB, title: 'Engineer' }] } },
  };
});

describe('employer linked jobs page (T-967 part 4)', () => {
  it('T-967: an owner sees the link result, the exact permission words with the description choice, and the delivery question', async () => {
    const out = await page();
    expect(out).toContain('https://acme.com/careers');
    expect(out).toContain('3 jobs');
    expect(out).toContain('We give Autopilot permission to read the jobs');
    expect(out).toContain('This includes showing the full job description.');
    expect(out).toContain('Give permission for Acme');
    expect(out).toContain('Until you answer, nothing changes');
  });

  it('T-967: a recruiter cannot give or take back permission, and lists jobs to pick', async () => {
    state.role = 'recruiter';
    state.answers['employer.permissions.list'] = {
      ok: true,
      value: {
        items: [
          {
            id: PERM,
            companyId: COMPANY,
            textVersion: 'v1',
            showsDescription: false,
            grantedAt: '2026-12-31T00:00:00.000Z',
            withdrawnAt: null,
            claimedJobs: 0,
          },
        ],
      },
    };
    const out = await page({ permission: PERM });
    expect(out).not.toContain('Give permission for');
    expect(out).not.toContain('Take permission back');
    expect(out).toContain('Engineer');
  });
});

describe('employer linked jobs actions (T-967 part 4)', () => {
  it('T-967: actions send only what the contract allows and redirect with the refusal', async () => {
    expect(
      await redirectOf(
        actions.grantPermissionAction(
          form({ orgId: ORG, companyId: COMPANY, showsDescription: 'on' }),
        ),
      ),
    ).toBe(`/orgs/${ORG}/linked-jobs`);
    expect(state.calls.at(-1)).toEqual({
      id: 'employer.permissions.grant',
      input: { params: { orgId: ORG }, body: { companyId: COMPANY, showsDescription: true } },
    });
    state.answers['employer.permissions.withdraw'] = { ok: false, status: 403 };
    expect(
      await redirectOf(actions.withdrawPermissionAction(form({ orgId: ORG, permissionId: PERM }))),
    ).toBe(`/orgs/${ORG}/linked-jobs?refused=403`);
    expect(
      await redirectOf(actions.claimJobsAction(form({ orgId: ORG, permissionId: PERM }))),
    ).toBe(`/orgs/${ORG}/linked-jobs?refused=400`);
    expect(
      await redirectOf(actions.chooseDeliveryAction(form({ orgId: ORG, choice: 'sms' }))),
    ).toBe(`/orgs/${ORG}/linked-jobs?refused=400`);
    const made = await actions.createLinkAction({ ok: true }, form({ orgId: ORG, url: 'x' }));
    expect(made.ok).toBe(false);
  });
});
