/**
 * The form half of an employer's job (T-968 part 3): the wire form to the draft the intent package
 * compiles, the register's findings for it, and what stops a publish. Pure: no database.
 *
 * Refusals carry question ids and codes only, never the question's text.
 */
import { AppError, type FieldIssue } from '@autopilot/contracts';
import type {
  EmployerFormDraft,
  JobIssue,
  PreviewQuestion as WirePreview,
  QuestionFinding as WireFinding,
} from '@autopilot/contracts/employer';
import type { EmployerJobRow, EmployerPlaceRow } from '@autopilot/db';
import {
  checkNativeForm,
  NativeFormDraftSchema,
  previewNativeForm,
  registerPlaces,
  type NativeFormDraft,
} from '@autopilot/intents';
import type { FormSchema } from '@autopilot/ats-core';
import type { z } from 'zod';

const issue = (path: string, code: JobIssue): FieldIssue => ({ path, code });
export const refuse = (issues: readonly FieldIssue[]) =>
  new AppError('invalid_request', 'The job cannot be saved or published like this', [...issues]);

/** The stored draft, or null when none was saved or an older library wrote it. */
export function storedDraft(value: unknown): NativeFormDraft | null {
  const r = NativeFormDraftSchema.safeParse(value);
  return r.success ? r.data : null;
}

export function toWire(draft: NativeFormDraft | null): EmployerFormDraft | null {
  if (draft === null) return null;
  const { selfId, ...rest } = draft;
  return { ...rest, voluntaryBlock: selfId };
}

/** The wire form as a draft, or a refusal: too many questions, or one that is not well formed. */
export function parseForm(body: EmployerFormDraft): NativeFormDraft {
  const { voluntaryBlock, ...rest } = body;
  const r = NativeFormDraftSchema.safeParse({ ...rest, selfId: voluntaryBlock });
  if (r.success) return r.data;
  throw refuse(
    r.error.issues.map((i) => {
      if (i.message.startsWith('too_many_questions'))
        return issue('questions', 'too_many_questions');
      const at = typeof i.path[1] === 'number' ? body.questions[i.path[1]]?.id : undefined;
      return issue(at === undefined ? 'questions' : `questions.${at}`, 'invalid_question');
    }),
  );
}

/** The job's places in the register's codes. */
export function codesOf(
  job: Pick<EmployerJobRow, 'remotePolicy' | 'remoteCountries'>,
  places: readonly EmployerPlaceRow[],
): string[] {
  return registerPlaces({
    places,
    remotePolicy: job.remotePolicy,
    remoteCountries: job.remoteCountries,
  });
}

export function findingsOf(
  draft: NativeFormDraft | null,
  places: readonly string[],
): z.input<typeof WireFinding>[] {
  if (draft === null) return [];
  return checkNativeForm(draft, places).map((f) => ({
    questionId: f.id,
    verdict: f.result.verdict,
    codes: f.result.verdict === 'allow' ? [] : [...f.result.codes],
    useLibrary: f.useLibrary ?? null,
  }));
}

/** One issue per blocked question and rule: `questions.<id>.<rule>`. */
export function blockedIssues(findings: readonly z.input<typeof WireFinding>[]): FieldIssue[] {
  return findings
    .filter((f) => f.verdict === 'block')
    .flatMap((f) =>
      f.codes.map((c) => issue(`questions.${f.questionId}.${c}`, 'blocked_question')),
    );
}

export function previewOf(schema: FormSchema): z.input<typeof WirePreview>[] {
  return previewNativeForm(schema).map(({ group, ...q }) => ({
    ...q,
    options: [...q.options],
    group: group === 'self_id' ? 'voluntary' : group,
  }));
}

/** What a job must say before anyone can find it: a pay range, a description and a place (D6). */
export function missingFields(
  job: Pick<EmployerJobRow, 'description' | 'placeIds' | 'remotePolicy'> & {
    readonly pay: object | null;
  },
  places: readonly EmployerPlaceRow[],
): FieldIssue[] {
  const out: FieldIssue[] = [];
  if (job.pay === null) out.push(issue('pay', 'pay_range_required'));
  if (job.description.trim() === '') out.push(issue('description', 'description_required'));
  if (places.length < job.placeIds.length || (job.remotePolicy !== 'remote' && places.length === 0))
    out.push(issue('placeIds', 'place_required'));
  return out;
}

/** Everything that stops this job from being published, all at once (D6, D9, section 4). */
export function publishIssues(input: {
  readonly job: EmployerJobRow;
  readonly places: readonly EmployerPlaceRow[];
  readonly draft: NativeFormDraft | null;
  readonly reasons: ReadonlySet<string>;
  readonly now: number;
}): FieldIssue[] {
  const { job, places, draft } = input;
  const out = missingFields(job, places);
  if (job.closingAt !== null && job.closingAt.getTime() <= input.now)
    out.push(issue('closingAt', 'closing_date_past'));
  if (draft === null || draft.questions.length === 0) {
    out.push(issue('form', 'form_required'));
    return out;
  }
  const findings = findingsOf(draft, codesOf(job, places));
  out.push(...blockedIssues(findings));
  for (const f of findings)
    if (f.verdict === 'flag' && !input.reasons.has(f.questionId))
      out.push(issue(`questions.${f.questionId}`, 'flag_reason_required'));
  return out;
}
