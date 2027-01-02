'use server';

/**
 * Server actions of the job screens (T-968 part 5). Each validates with the contract's own body
 * schema, calls the employer API from the server, and answers in plain words: a refusal's codes are
 * turned into sentences here, and a question's own text is never sent back.
 */
import {
  employerJobsClose,
  employerJobsCreate,
  employerJobsForm,
  employerJobsPublish,
  employerJobsReopen,
  employerJobsUpdate,
  employerPlacesFind,
  type EmployerFormDraft,
  type EmployerPlace,
  type QuestionFinding,
} from '@autopilot/contracts/employer';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { issueTexts, jobRefusalText, type PlainIssue } from '../lib/job-copy.js';
import { employer } from '../lib/server.js';

export interface JobResult {
  readonly ok: boolean;
  readonly message?: string;
  readonly issues?: readonly PlainIssue[];
}
export interface FormSaveResult extends JobResult {
  readonly findings?: readonly QuestionFinding[];
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};
const texts = (form: FormData, name: string): string[] =>
  form.getAll(name).filter((v) => typeof v === 'string');

/** The ids come from the page itself; anything else goes home rather than into a path. */
function idsOf(orgId: string, jobId: string) {
  if (!ID.test(orgId) || !ID.test(jobId)) redirect('/');
  return { params: { orgId, jobId }, page: `/orgs/${orgId}/jobs/${jobId}` };
}
const formIds = (form: FormData) => idsOf(text(form, 'orgId'), text(form, 'jobId'));

function refused(res: {
  status: number;
  code?: string;
  issues?: Parameters<typeof issueTexts>[0];
}): JobResult {
  if (res.status === 401) redirect('/sign-in');
  if (res.issues !== undefined)
    return { ok: false, message: 'Not saved yet.', issues: issueTexts(res.issues) };
  return { ok: false, message: jobRefusalText(res.status, res.code) };
}

export async function createJobAction(_prev: JobResult, form: FormData): Promise<JobResult> {
  const orgId = text(form, 'orgId');
  if (!ID.test(orgId)) redirect('/');
  const body = employerJobsCreate.body.safeParse({ title: text(form, 'title') });
  if (!body.success) return { ok: false, message: 'Enter a title of up to 200 characters.' };
  const res = await employer(employerJobsCreate, { params: { orgId }, body: body.data });
  if (!res.ok)
    return res.status === 409
      ? { ok: false, message: 'You have 200 drafts already. Publish or reuse one of them.' }
      : refused(res);
  redirect(`/orgs/${orgId}/jobs/${res.value.id}`);
}

/** A whole number or a decimal, with or without thousands separators; null when it is neither. */
function money(value: string): number | null {
  const plain = value.replace(/[\s,]/g, '');
  return /^\d{1,10}(\.\d{1,2})?$/.test(plain) ? Number(plain) : null;
}

type Pay = { min: number; max: number; currency: string; period: string } | null;
/** The pay fields: all empty means no range yet; a half-filled one is an error. */
function payOf(form: FormData): { pay: Pay } | { error: string } {
  const [low, high] = [text(form, 'payMin').trim(), text(form, 'payMax').trim()];
  if (low === '' && high === '') return { pay: null };
  const [min, max] = [money(low), money(high)];
  if (min === null || max === null || min === 0)
    return { error: 'Enter both ends of the pay range as amounts, such as 90,000 and 120,000.' };
  if (min > max) return { error: 'The lower end of the pay range is above the upper end.' };
  return {
    pay: { min, max, currency: text(form, 'currency').toUpperCase(), period: text(form, 'period') },
  };
}

function countriesOf(form: FormData): string[] {
  const where = text(form, 'remoteWhere');
  if (where === 'us') return ['US'];
  if (where !== 'list') return [];
  return [
    ...new Set(
      text(form, 'countries')
        .toUpperCase()
        .split(/[\s,]+/)
        .filter((c) => c !== ''),
    ),
  ];
}

export async function saveDetailsAction(_prev: JobResult, form: FormData): Promise<JobResult> {
  const { params, page } = formIds(form);
  const pay = payOf(form);
  if ('error' in pay)
    return { ok: false, message: 'Not saved yet.', issues: [{ text: pay.error }] };
  const remote = text(form, 'workplace') === 'remote';
  const countries = countriesOf(form);
  if (remote && text(form, 'remoteWhere') === 'list' && countries.length === 0)
    return {
      ok: false,
      message: 'Not saved yet.',
      issues: [{ text: 'Name at least one country, or choose anywhere.' }],
    };
  const closingAt = text(form, 'closingAt');
  const body = employerJobsUpdate.body.safeParse({
    title: text(form, 'title'),
    // A browser sends CRLF; the text is stored and compared with plain line ends.
    description: text(form, 'description').replaceAll('\r\n', '\n'),
    workplace: text(form, 'workplace'),
    placeIds: texts(form, 'placeIds'),
    remoteCountries: remote ? countries : [],
    pay: pay.pay,
    closingAt: closingAt === '' ? null : closingAt,
  });
  if (!body.success)
    return {
      ok: false,
      message: 'Not saved yet.',
      issues: [{ text: 'Check the title, the country codes (such as US or CA) and the currency.' }],
    };
  const res = await employer(employerJobsUpdate, { params, body: body.data });
  if (!res.ok) return refused(res);
  revalidatePath(page);
  return { ok: true, message: 'Saved.' };
}

export async function findPlacesAction(
  query: string,
): Promise<{ items: readonly ReturnType<typeof EmployerPlace.parse>[]; failed: boolean }> {
  const body = employerPlacesFind.body.safeParse({ text: query });
  if (!body.success) return { items: [], failed: false };
  const res = await employer(employerPlacesFind, { body: body.data });
  return res.ok ? { items: res.value.items, failed: false } : { items: [], failed: true };
}

export async function saveFormAction(
  orgId: string,
  jobId: string,
  draft: EmployerFormDraft,
): Promise<FormSaveResult> {
  const { params, page } = idsOf(orgId, jobId);
  const body = employerJobsForm.body.safeParse(draft);
  if (!body.success) {
    const at = body.error.issues.map((i) => (i.path[0] === 'questions' ? i.path[1] : undefined));
    const ids = new Set(
      at.map((n) => (typeof n === 'number' ? draft.questions[n]?.id : undefined)),
    );
    return {
      ok: false,
      message: 'Not saved yet.',
      issues: [...ids].map((questionId) => ({
        ...(questionId === undefined ? {} : { questionId }),
        text: 'This question is not complete. It needs its wording, and a choice needs two options.',
      })),
    };
  }
  const res = await employer(employerJobsForm, { params, body: body.data });
  if (!res.ok) return refused(res);
  revalidatePath(page, 'layout');
  return { ok: true, message: 'Saved.', findings: res.value.findings };
}

export async function publishJobAction(_prev: JobResult, form: FormData): Promise<JobResult> {
  const { params, page } = formIds(form);
  const body = employerJobsPublish.body.safeParse({
    flagReasons: texts(form, 'flagged')
      .map((questionId) => ({ questionId, because: text(form, `because.${questionId}`) }))
      .filter((r) => r.because !== ''),
  });
  if (!body.success) return { ok: false, message: jobRefusalText(400) };
  const res = await employer(employerJobsPublish, { params, body: body.data });
  if (!res.ok) {
    const out = refused(res);
    return out.issues === undefined ? out : { ...out, message: 'Not published yet.' };
  }
  revalidatePath(page, 'layout');
  redirect(page);
}

export async function closeJobAction(_prev: JobResult, form: FormData): Promise<JobResult> {
  const { params, page } = formIds(form);
  const res = await employer(employerJobsClose, { params });
  if (!res.ok) return refused(res);
  revalidatePath(page, 'layout');
  return { ok: true, message: 'Closed. Candidates cannot see it any more.' };
}

export async function reopenJobAction(_prev: JobResult, form: FormData): Promise<JobResult> {
  const { params, page } = formIds(form);
  const closingAt = text(form, 'closingAt');
  const body = employerJobsReopen.body.safeParse({
    closingAt: closingAt === '' ? null : closingAt,
  });
  if (!body.success) return { ok: false, message: jobRefusalText(400) };
  const res = await employer(employerJobsReopen, { params, body: body.data });
  if (!res.ok) return refused(res);
  revalidatePath(page, 'layout');
  return { ok: true, message: 'Reopened. We check it again before candidates see it.' };
}
