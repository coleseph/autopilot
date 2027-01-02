/** T-968 part 5: what each job action sends, and what it says when the API refuses. */
import type { EmployerFormDraft } from '@autopilot/contracts/employer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const JOB = '00000000-0000-4000-8000-0000000000b1';
interface State {
  answers: Record<string, unknown>;
  calls: { id: string; input: unknown }[];
}
const state: State = vi.hoisted((): State => ({ answers: {}, calls: [] }));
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
    return Promise.resolve(state.answers[contract.id] ?? { ok: false, status: 500 });
  },
}));
const actions = await import('./job-actions.js');

const before = { ok: true };
const form = (fields: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries({ orgId: ORG, jobId: JOB, ...fields })) f.set(k, v);
  return f;
};
const redirectOf = (p: Promise<unknown>): Promise<string | null> =>
  p.then(
    () => null,
    (e: unknown) => (e instanceof Redirect ? e.message : null),
  );
const details = {
  title: 'Backend engineer',
  description: 'One',
  workplace: 'onsite',
  payMin: '',
  payMax: '',
  currency: 'USD',
  period: 'year',
  closingAt: '2027-02-01T23:59:59.000Z',
};

beforeEach(() => {
  state.answers = {};
  state.calls = [];
});

describe('starting a job (T-968 part 5)', () => {
  it('opens the new draft, and a company id that is not one goes home without a call', async () => {
    state.answers['employer.jobs.create'] = { ok: true, value: { id: JOB } };
    const to = await redirectOf(actions.createJobAction(before, form({ title: 'Engineer' })));
    expect(to).toBe(`/orgs/${ORG}/jobs/${JOB}`);
    expect(state.calls).toEqual([
      {
        id: 'employer.jobs.create',
        input: { params: { orgId: ORG }, body: { title: 'Engineer' } },
      },
    ]);
    const bad = form({ orgId: '../admin', title: 'Engineer' });
    expect(await redirectOf(actions.createJobAction(before, bad))).toBe('/');
    expect(state.calls).toHaveLength(1);
  });
  it('asks for a title before any call, and says so when there are too many drafts', async () => {
    const empty = await actions.createJobAction(before, form({ title: '' }));
    expect(empty).toEqual({ ok: false, message: 'Enter a title of up to 200 characters.' });
    expect(state.calls).toEqual([]);
    state.answers['employer.jobs.create'] = { ok: false, status: 409 };
    const full = await actions.createJobAction(before, form({ title: 'Engineer' }));
    expect(full.message).toContain('200 drafts');
    state.answers['employer.jobs.create'] = { ok: false, status: 403 };
    const viewer = await actions.createJobAction(before, form({ title: 'Engineer' }));
    expect(viewer.message).toBe('Only an owner or a recruiter can do that.');
  });
});

describe('saving the details (T-968 part 5)', () => {
  it('a job without a pay range is saved as one, not as zero', async () => {
    state.answers['employer.jobs.update'] = { ok: true, value: {} };
    expect((await actions.saveDetailsAction(before, form(details))).ok).toBe(true);
    expect(state.calls[0]?.input).toMatchObject({
      body: { pay: null, closingAt: '2027-02-01T23:59:59.000Z' },
    });
  });
  it('what the schema refuses makes no call, and a refusal by the API keeps its words', async () => {
    const wrong = form({ ...details, workplace: 'moon' });
    const r = await actions.saveDetailsAction(before, wrong);
    expect(r.issues?.[0]?.text).toContain('country codes');
    expect(state.calls).toEqual([]);
    state.answers['employer.jobs.update'] = { ok: false, status: 409 };
    const moved = await actions.saveDetailsAction(before, form(details));
    expect(moved.ok).toBe(false);
    expect(moved.message).toContain('load the page again');
  });
  it('finds places, and tells an empty answer from a failed one', async () => {
    const place = { id: JOB, name: 'Austin', region: 'US-TX', country: 'US' };
    state.answers['employer.places.find'] = { ok: true, value: { items: [place] } };
    expect(await actions.findPlacesAction('Aus')).toEqual({ items: [place], failed: false });
    state.answers = {};
    expect(await actions.findPlacesAction('Aus')).toEqual({ items: [], failed: true });
    state.calls = [];
    expect(await actions.findPlacesAction('')).toEqual({ items: [], failed: false });
    expect(state.calls).toEqual([]);
  });
});

describe('the form, closing and reopening (T-968 part 5)', () => {
  const draft: EmployerFormDraft = {
    libraryVersion: 1,
    voluntaryBlock: false,
    questions: [{ kind: 'library', id: 'lib-1', intent: 'email', required: true }],
  };
  it('a saved form returns what our check found', async () => {
    const findings = [{ questionId: 'lib-1', verdict: 'flag', codes: [], useLibrary: null }];
    state.answers['employer.jobs.form'] = { ok: true, value: { findings } };
    const r = await actions.saveFormAction(ORG, JOB, draft);
    expect(r).toEqual({ ok: true, message: 'Saved.', findings });
  });
  it('a reason that is not on the list is not sent', async () => {
    const f = form({ flagged: 'own-1', 'because.own-1': 'because I want to' });
    expect((await actions.publishJobAction(before, f)).ok).toBe(false);
    expect(state.calls).toEqual([]);
  });
  it('closing says that candidates no longer see the job', async () => {
    state.answers['employer.jobs.close'] = { ok: true, value: {} };
    const r = await actions.closeJobAction(before, form({}));
    expect(r.message).toContain('Candidates cannot see it');
    expect(state.calls[0]?.input).toEqual({ params: { orgId: ORG, jobId: JOB } });
  });
  it('reopening sends the new closing date or none, and never a date that is not one', async () => {
    state.answers['employer.jobs.reopen'] = { ok: true, value: {} };
    for (const [closingAt, sent] of [
      ['', null],
      ['2027-03-01T23:59:59.000Z', '2027-03-01T23:59:59.000Z'],
    ] as const) {
      state.calls = [];
      const r = await actions.reopenJobAction(before, form({ closingAt }));
      expect(r.message).toContain('We check it again');
      expect(state.calls[0]?.input).toMatchObject({ body: { closingAt: sent } });
    }
    state.calls = [];
    expect((await actions.reopenJobAction(before, form({ closingAt: 'soon' }))).ok).toBe(false);
    expect(state.calls).toEqual([]);
    state.answers['employer.jobs.reopen'] = { ok: false, status: 409 };
    const moved = await actions.reopenJobAction(before, form({ closingAt: '' }));
    expect(moved.message).toContain('load the page again');
  });
});
