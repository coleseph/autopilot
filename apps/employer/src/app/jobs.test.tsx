import type { EmployerFormDraft } from '@autopilot/contracts/employer';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ORG = '00000000-0000-4000-8000-0000000000a1';
const JOB = '00000000-0000-4000-8000-0000000000b1';
const VERSION = '00000000-0000-4000-8000-0000000000d1';
interface State {
  role: 'owner' | 'recruiter' | 'viewer';
  verified: string;
  answers: Record<string, unknown>;
  calls: { id: string; input: unknown }[];
}
const state: State = vi.hoisted((): State => ({
  role: 'recruiter',
  verified: 'verified',
  answers: {},
  calls: [],
}));
class Redirect extends Error {}
class NotFound extends Error {}
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Redirect(to);
  },
  notFound: () => {
    throw new NotFound();
  },
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('@autopilot/ui/styles.css', () => ({}));
vi.mock('../lib/session.js', () => ({
  currentEmployer: () => Promise.resolve({ id: 'u1', email: 'pat@acme.example', displayName: '' }),
  orgOf: () =>
    Promise.resolve({
      id: ORG,
      name: 'Acme',
      role: state.role,
      verificationStatus: state.verified,
    }),
}));
vi.mock('../lib/server.js', () => ({
  employer: (contract: { id: string }, input: unknown) => {
    state.calls.push({ id: contract.id, input });
    return Promise.resolve(state.answers[contract.id] ?? { ok: false, status: 500 });
  },
}));

const actions = await import('./job-actions.js');
const { default: JobsPage } = await import('./orgs/[orgId]/jobs/page.js');
const { default: DetailsPage } = await import('./orgs/[orgId]/jobs/[jobId]/page.js');
const { default: FormPage } = await import('./orgs/[orgId]/jobs/[jobId]/form/page.js');
const { default: PublishPage } = await import('./orgs/[orgId]/jobs/[jobId]/publish/page.js');
const { default: VersionsPage } = await import('./orgs/[orgId]/jobs/[jobId]/versions/page.js');
const { default: VersionPage } =
  await import('./orgs/[orgId]/jobs/[jobId]/versions/[versionId]/page.js');

const params = { params: Promise.resolve({ orgId: ORG, jobId: JOB, versionId: VERSION }) };
const html = async (page: Promise<Parameters<typeof renderToStaticMarkup>[0]>) =>
  renderToStaticMarkup(await page);
const ok = (value: unknown) => ({ ok: true, value });
const draft: EmployerFormDraft = {
  libraryVersion: 1,
  voluntaryBlock: true,
  questions: [
    { kind: 'library', id: 'lib-1', intent: 'email', required: true },
    {
      kind: 'custom',
      id: 'own-1',
      type: 'short_text',
      label: 'When did you graduate?',
      required: false,
    },
  ],
};
const job = (over: Record<string, unknown> = {}) =>
  ok({
    id: JOB,
    title: 'Backend engineer',
    status: 'draft',
    closingAt: null,
    closedAt: null,
    liveVersion: null,
    updatedAt: '2026-12-31T00:00:00.000Z',
    description: 'Line one\n<b>two</b>',
    places: [{ id: VERSION, name: 'Austin', region: 'US-TX', country: 'US' }],
    workplace: 'onsite',
    remoteCountries: [],
    pay: null,
    holdCodes: [],
    form: draft,
    findings: [{ questionId: 'own-1', verdict: 'flag', codes: ['age_proxy'], useLibrary: null }],
    ...over,
  });
const library = ok({
  version: 1,
  questions: [
    { intent: 'email', wording: 'Email address', answerType: 'text', options: [] },
    { intent: 'phone', wording: 'Phone number', answerType: 'text', options: [] },
  ],
  voluntaryBlock: { intro: 'Answering is your choice.', questions: [] },
  caps: { library: 60, custom: 30, total: 80 },
});
const question = (over: Record<string, unknown>) => ({
  key: 'k',
  label: 'Email address',
  help: null,
  answerType: 'text',
  options: [],
  required: true,
  group: 'library',
  mark: 'from_profile',
  ...over,
});
const form = (fields: Record<string, string | string[]>) => {
  const f = new FormData();
  f.set('orgId', ORG);
  f.set('jobId', JOB);
  for (const [k, v] of Object.entries(fields)) for (const x of [v].flat()) f.append(k, x);
  return f;
};
const redirectOf = async (p: Promise<unknown>) => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  return err instanceof Redirect ? err.message : null;
};
const sent = (id: string) => state.calls.find((c) => c.id === id)?.input;

beforeEach(() => {
  state.role = 'recruiter';
  state.verified = 'verified';
  state.calls = [];
  state.answers = { 'employer.jobs.get': job(), 'employer.question_library': library };
});

describe('employer job pages (T-968 part 5)', () => {
  it('lists the jobs with their state; a viewer cannot start one, an unverified company is told what is missing', async () => {
    state.answers['employer.jobs.list'] = ok({
      items: [{ id: JOB, title: 'Backend <engineer>', status: 'listed' }],
    });
    const out = await html(JobsPage(params));
    expect(out).toContain('Backend &lt;engineer&gt;');
    expect(out).toContain('Live');
    expect(out).toContain('Write a job');
    expect(out).not.toContain('verify your company');
    state.role = 'viewer';
    state.verified = 'pending';
    const viewer = await html(JobsPage(params));
    expect(viewer).not.toContain('Write a job');
    expect(viewer).toContain('verify your company');
  });

  it('a held job, and one we sent back, say why in plain words, once each', async () => {
    const holdCodes = ['scam_score', 'near_blocked_question', 'scam_score', 'made_up'];
    state.answers['employer.jobs.get'] = job({ status: 'held', holdCodes });
    const held = await html(DetailsPage(params));
    expect(held).toContain('What our team is looking at');
    expect(held.split('looks like a scam').length).toBe(2);
    expect(held).toContain('Something in this job needs a look.');
    expect(held).not.toContain('scam_score');
    state.answers['employer.jobs.get'] = job({ holdCodes: ['description_asks_blocked'] });
    const back = await html(DetailsPage(params));
    expect(back).toContain('We sent this job back');
    expect(back).toContain('may not ask');
  });

  it('a viewer reads the text and gets no control; an unknown job is a 404', async () => {
    state.role = 'viewer';
    const out = await html(DetailsPage(params));
    expect(out).toContain('&lt;b&gt;two&lt;/b&gt;');
    expect(out).not.toContain('Save');
    expect(await html(FormPage(params))).toContain('Only an owner or a recruiter');
    expect(await html(PublishPage(params))).not.toContain('Publish the job');
    state.answers['employer.jobs.get'] = { ok: false, status: 404 };
    await expect(DetailsPage(params)).rejects.toBeInstanceOf(NotFound);
  });

  it('T-968 AC 6: an unverified company sees no publish button', async () => {
    state.answers['employer.jobs.preview'] = ok({ questions: [question({})] });
    state.verified = 'lapsed';
    const out = await html(PublishPage(params));
    expect(out).toContain('Verify your company');
    expect(out).not.toContain('Publish the job');
  });
});

describe('previewing, publishing and versions (T-968 part 5)', () => {
  it('the preview marks what a profile answers, and publishing asks a reason for a flagged question', async () => {
    state.answers['employer.jobs.preview'] = ok({
      questions: [
        question({}),
        question({ key: 'c', label: 'Why us?', group: 'custom', mark: 'asked' }),
        question({ key: 'v', label: 'Gender', group: 'voluntary', mark: 'asked' }),
      ],
    });
    const out = await html(PublishPage(params));
    expect(out).toContain('A complete profile answers this');
    expect(out.split('Candidates are asked this.').length).toBe(2);
    expect(out).toContain('Your team never sees individual answers.');
    expect(out).toContain('When did you graduate?');
    expect(out).toContain('name="because.own-1"');
    expect(out).toContain('Publish the job');
  });

  it('T-968 AC 3: every version is listed and shows its own questions', async () => {
    const v = { id: VERSION, n: 1, live: false, createdAt: '2026-12-31T00:00:00.000Z' };
    state.answers['employer.jobs.versions'] = ok({ items: [{ ...v, n: 2, live: true }, v] });
    const list = await html(VersionsPage(params));
    expect(list).toContain('Version 2');
    expect(list).toContain(`/versions/${VERSION}`);
    state.answers['employer.jobs.version'] = ok({ ...v, questions: [question({})] });
    const one = await html(VersionPage(params));
    expect(one).toContain('Version 1');
    expect(one).toContain('Email address');
    expect(sent('employer.jobs.version')).toEqual({
      params: { orgId: ORG, jobId: JOB, versionId: VERSION },
    });
  });

  it('the form page offers only library questions that are not in the form yet', async () => {
    const out = await html(FormPage(params));
    expect(out).toContain('<option value="phone"');
    expect(out).not.toContain('<option value="email"');
    expect(out).toContain('can show someone');
  });
});

const details = {
  title: 'Backend engineer',
  description: 'One\r\nTwo',
  workplace: 'onsite',
  placeIds: [VERSION],
  remoteWhere: 'us',
  countries: '',
  payMin: '90,000',
  payMax: '120 000.50',
  currency: 'usd',
  period: 'year',
  closingAt: '',
};

describe('when the API does not answer (T-968 part 5)', () => {
  it('the list says so, and an empty list is not shown as a failure', async () => {
    expect(await html(JobsPage(params))).toContain('could not be loaded');
    state.answers['employer.jobs.list'] = ok({ items: [] });
    const empty = await html(JobsPage(params));
    expect(empty).toContain('No jobs yet.');
    expect(empty).not.toContain('could not be loaded');
  });

  it('a version that is not there is a 404, and any other failure is an error', async () => {
    state.answers['employer.jobs.version'] = { ok: false, status: 404 };
    await expect(VersionPage(params)).rejects.toBeInstanceOf(NotFound);
    state.answers['employer.jobs.version'] = { ok: false, status: 503 };
    await expect(VersionPage(params)).rejects.toThrow('employer API unavailable');
    state.answers['employer.jobs.get'] = { ok: false, status: 503 };
    await expect(DetailsPage(params)).rejects.toThrow('employer API unavailable');
  });

  it('a held job and a closed one have no publish button', async () => {
    state.answers['employer.jobs.preview'] = ok({ questions: [question({})] });
    state.answers['employer.jobs.get'] = job({ status: 'held' });
    expect(await html(PublishPage(params))).not.toContain('Publish the job');
    state.answers['employer.jobs.get'] = job({ status: 'closed' });
    const closed = await html(PublishPage(params));
    expect(closed).not.toContain('Publish the job');
    expect(closed).toContain('Reopen the job');
  });
});

describe('employer job actions (T-968 part 5)', () => {
  it('saves exactly what the form says: plain line ends, amounts with separators, no remote countries for an office job', async () => {
    state.answers['employer.jobs.update'] = ok({});
    expect(await actions.saveDetailsAction({ ok: true }, form(details))).toEqual({
      ok: true,
      message: 'Saved.',
    });
    expect(sent('employer.jobs.update')).toEqual({
      params: { orgId: ORG, jobId: JOB },
      body: {
        title: 'Backend engineer',
        description: 'One\nTwo',
        workplace: 'onsite',
        placeIds: [VERSION],
        remoteCountries: [],
        pay: { min: 90000, max: 120000.5, currency: 'USD', period: 'year' },
        closingAt: null,
      },
    });
  });

  it('remote work goes to the United States, anywhere, or the countries named', async () => {
    state.answers['employer.jobs.update'] = ok({});
    const remote = { ...details, workplace: 'remote' };
    for (const [remoteWhere, countries, expected] of [
      ['us', 'FR', ['US']],
      ['any', 'FR', []],
      ['list', 'us, ca  us', ['US', 'CA']],
    ] as const) {
      state.calls = [];
      await actions.saveDetailsAction({ ok: true }, form({ ...remote, remoteWhere, countries }));
      expect(sent('employer.jobs.update')).toMatchObject({ body: { remoteCountries: expected } });
    }
    state.calls = [];
    const none = await actions.saveDetailsAction(
      { ok: true },
      form({ ...remote, remoteWhere: 'list' }),
    );
    // Never saved as "anywhere" by accident.
    expect(none.ok).toBe(false);
    expect(state.calls).toEqual([]);
  });

  it('T-968 AC 4: a half-filled or upside-down pay range is refused before any call', async () => {
    for (const over of [
      { payMax: '' },
      { payMin: 'lots' },
      { payMin: '130,000' },
      { payMin: '0' },
      { payMin: '-5' },
    ]) {
      const r = await actions.saveDetailsAction({ ok: true }, form({ ...details, ...over }));
      expect(r.issues?.[0]?.text).toMatch(/pay range/);
    }
    expect(state.calls).toEqual([]);
  });
});

describe('saving the form and publishing (T-968 part 5)', () => {
  it('T-968 AC 2: a refused question is explained at the question, and nothing is redirected', async () => {
    state.answers['employer.jobs.form'] = {
      ok: false,
      status: 400,
      issues: [{ path: 'questions.own-1.salary_history', code: 'blocked_question' }],
    };
    const r = await actions.saveFormAction(ORG, JOB, draft);
    expect(r.ok).toBe(false);
    expect(r.issues).toEqual([
      { questionId: 'own-1', text: expect.stringContaining('what a candidate earned') as string },
    ]);
  });

  it('an unfinished question is named before any call', async () => {
    const r = await actions.saveFormAction(ORG, JOB, {
      ...draft,
      questions: [{ kind: 'custom', id: 'own-2', type: 'single', label: ' ', required: true }],
    });
    expect(r.issues?.[0]?.questionId).toBe('own-2');
    expect(state.calls).toEqual([]);
  });
});

describe('publishing from the app (T-968 part 5)', () => {
  it('publishing sends only the reasons that were chosen, and goes back to the job', async () => {
    state.answers['employer.jobs.publish'] = ok({ status: 'checking', version: 1 });
    const f = form({
      flagged: ['own-1', 'own-2'],
      'because.own-1': 'required_by_law',
      'because.own-2': '',
    });
    expect(await redirectOf(actions.publishJobAction({ ok: true }, f))).toBe(
      `/orgs/${ORG}/jobs/${JOB}`,
    );
    expect(sent('employer.jobs.publish')).toMatchObject({
      body: { flagReasons: [{ questionId: 'own-1', because: 'required_by_law' }] },
    });
  });

  it('T-968 AC 6: the verification refusal says what to do, other refusals do not blame the wrong thing', async () => {
    state.answers['employer.jobs.publish'] = { ok: false, status: 403, code: 'org_unverified' };
    expect((await actions.publishJobAction({ ok: true }, form({}))).message).toContain('Verify');
    state.answers['employer.jobs.publish'] = { ok: false, status: 403, code: 'forbidden' };
    expect((await actions.publishJobAction({ ok: true }, form({}))).message).toContain('recruiter');
    state.answers['employer.jobs.publish'] = {
      ok: false,
      status: 400,
      issues: [{ path: 'pay', code: 'pay_range_required' }],
    };
    expect(await actions.publishJobAction({ ok: true }, form({}))).toEqual({
      ok: false,
      message: 'Not published yet.',
      issues: [{ text: 'Add a pay range. Every job shows one.' }],
    });
  });

  it('a made-up id never reaches a path, and an ended session goes to sign-in', async () => {
    const bad = form({});
    bad.set('jobId', '../../x');
    expect(await redirectOf(actions.closeJobAction({ ok: true }, bad))).toBe('/');
    expect(await redirectOf(actions.saveFormAction('x', JOB, draft))).toBe('/');
    expect(state.calls).toEqual([]);
    state.answers['employer.jobs.close'] = { ok: false, status: 401 };
    expect(await redirectOf(actions.closeJobAction({ ok: true }, form({})))).toBe('/sign-in');
  });
});
