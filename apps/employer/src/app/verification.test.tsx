import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const CLAIM = '00000000-0000-4000-8000-0000000000c1';
interface State {
  role: 'owner' | 'recruiter';
  answer: unknown;
  calls: { id: string; input: unknown }[];
}
const state: State = vi.hoisted((): State => ({
  role: 'owner',
  answer: { ok: true, value: {} },
  calls: [],
}));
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
    Promise.resolve({ id: ORG, name: 'Acme', role: state.role, verificationStatus: 'pending' }),
}));
vi.mock('../lib/server.js', () => ({
  employer: (contract: { id: string }, input: unknown) => {
    state.calls.push({ id: contract.id, input });
    return Promise.resolve(state.answer);
  },
}));

const actions = await import('./actions.js');
const { default: VerificationPage } = await import('./orgs/[orgId]/verification/page.js');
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
    await VerificationPage({
      params: Promise.resolve({ orgId: ORG }),
      searchParams: Promise.resolve(searchParams),
    }),
  );

const item = (over: Record<string, unknown>) => ({
  id: CLAIM,
  domain: 'acme.com',
  method: 'dns',
  status: 'pending',
  flags: [],
  failCount: 0,
  lastCheckedAt: null,
  verifiedAt: null,
  expiresAt: '2027-01-14T00:00:00.000Z',
  createdAt: '2026-12-31T00:00:00.000Z',
  ...over,
});

beforeEach(() => {
  state.role = 'owner';
  state.calls = [];
  state.answer = { ok: true, value: {} };
});

describe('employer verification page (T-966 AC 5)', () => {
  it('T-966 AC 5: an owner sees each claim in plain words with check and withdraw, and the form for a new one', async () => {
    state.answer = { ok: true, value: { items: [item({ flags: ['new_domain'] })] } };
    const out = await page();
    expect(out).toContain('acme.com');
    expect(out).toContain('Waiting for us to find the record');
    expect(out).toContain('The domain is new.');
    expect(out).toContain('Check again');
    expect(out).toContain('Withdraw');
    expect(out).toContain('name="domain"');
    expect(out).toContain('Verification pending');
  });

  it('T-966 AC 5: a verified claim can be neither re-checked nor withdrawn from here, and a refusal is shown in claim words', async () => {
    state.answer = { ok: true, value: { items: [item({ method: 'file', status: 'verified' })] } };
    const out = await page({ refused: '429' });
    expect(out).toContain('Verified. Your organisation can publish jobs.');
    expect(out).not.toContain('Check again');
    expect(out).not.toContain('>Withdraw<');
    expect(out).toContain('Please wait a minute');
  });

  it('T-966 AC 5: a recruiter is told it is for owners and nothing is loaded', async () => {
    state.role = 'recruiter';
    const out = await page();
    expect(out).toContain('Only an owner can verify');
    expect(out).not.toContain('name="domain"');
    expect(state.calls).toEqual([]);
  });
});

describe('employer verification actions (T-966 AC 5)', () => {
  it('T-966 AC 5: the code is returned once in the result with where to publish it, from the contract body only', async () => {
    const token = 'A'.repeat(52);
    state.answer = {
      ok: true,
      value: {
        id: CLAIM,
        domain: 'acme.com',
        method: 'dns',
        token,
        instructions: {
          where: 'TXT record at _autopilot-verify.acme.com',
          value: `autopilot-verify=${token}`,
        },
        expiresAt: '2027-01-14T00:00:00.000Z',
      },
    };
    const res = await actions.createClaimAction(
      { ok: true },
      form({ orgId: ORG, domain: ' acme.com ', method: 'dns' }),
    );
    expect(res).toMatchObject({ ok: true, token: `autopilot-verify=${token}` });
    expect(res.message).toContain('_autopilot-verify.acme.com');
    expect(state.calls[0]).toEqual({
      id: 'employer.claims.create',
      input: { params: { orgId: ORG }, body: { domain: 'acme.com', method: 'dns' } },
    });
  });

  it('T-966 AC 5: a bad form makes no call, a refusal gets claim words, check and withdraw return to the page', async () => {
    expect(
      await actions.createClaimAction({ ok: true }, form({ orgId: ORG, domain: '', method: 'x' })),
    ).toMatchObject({ ok: false });
    expect(
      await redirectOf(actions.checkClaimAction(form({ orgId: '../x', claimId: CLAIM }))),
    ).toBe('/');
    expect(state.calls).toEqual([]);
    state.answer = { ok: false, status: 409 };
    const refused = await actions.createClaimAction(
      { ok: true },
      form({ orgId: ORG, domain: 'acme.com', method: 'file' }),
    );
    expect(refused.message).toContain('three open claims');
    expect(await redirectOf(actions.checkClaimAction(form({ orgId: ORG, claimId: CLAIM })))).toBe(
      `/orgs/${ORG}/verification?refused=409`,
    );
    state.answer = { ok: true, value: {} };
    expect(
      await redirectOf(actions.withdrawClaimAction(form({ orgId: ORG, claimId: CLAIM }))),
    ).toBe(`/orgs/${ORG}/verification`);
  });
});
