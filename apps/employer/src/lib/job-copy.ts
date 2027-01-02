/** The words of the job screens (T-968 part 5): statuses, refusals, holds and question types. */
import type {
  EmployerJob,
  EmployerFormDraft,
  FlagReason,
  HoldCode,
  JobIssue,
} from '@autopilot/contracts/employer';
import type { Issue } from './api.js';
import { refusalText } from './copy.js';

type Question = EmployerFormDraft['questions'][number];
export type CustomQuestion = Extract<Question, { kind: 'custom' }>;
export type CustomType = CustomQuestion['type'];
type Status = EmployerJob['status'];

export const JOB_STATUS_LABEL: Readonly<Record<Status, string>> = {
  draft: 'Draft',
  checking: 'Being checked',
  listed: 'Live',
  held: 'With our team',
  closed: 'Closed',
};
export const JOB_STATUS_TEXT: Readonly<Record<Status, string>> = {
  draft: 'Only your team can see this job.',
  checking:
    'We check every job before candidates see it. This usually takes a few minutes. If the job was live before, candidates see the earlier text until the new one passes.',
  listed: 'Candidates can find this job. A change is checked again before they see it.',
  held: 'Our team is looking at this job. Candidates cannot see it, and you cannot publish it until we have decided.',
  closed: 'Candidates cannot see this job.',
};
export const WORKPLACE_LABEL: Readonly<Record<EmployerJob['workplace'], string>> = {
  onsite: 'At your place',
  hybrid: 'Partly at your place, partly remote',
  remote: 'Remote',
};
export const PERIOD_LABEL = { hour: 'an hour', month: 'a month', year: 'a year' } as const;

const HOLD_TEXT: Readonly<Record<HoldCode, string>> = {
  blocked_question: 'The form asks something an application may not ask.',
  flag_without_reason: 'A question needs a reason and has none.',
  form_mismatch: 'We could not read the form. Publish it again.',
  near_blocked_question: 'A question looks close to one an application may not ask.',
  description_asks_blocked: 'The job text asks candidates for something it may not ask.',
  scam_score: 'Something in the job looks like a scam, such as a request for money.',
  company_name_in_use: 'Another company already uses this name, so we have to confirm yours.',
};
export const holdText = (code: string): string =>
  (HOLD_TEXT as Readonly<Record<string, string>>)[code] ?? 'Something in this job needs a look.';

/** One sentence per rule of the blocked-question register. */
const RULE_TEXT: Readonly<Record<string, string>> = {
  salary_history: 'You may not ask what a candidate earned before. Ask what they expect instead.',
  date_of_birth: 'You may not ask for age or date of birth. You may ask if they are 18 or over.',
  age_proxy: 'A graduation date can show someone’s age.',
  health_disability: 'You may not ask about health or disability before an offer.',
  criminal_history: 'You may not ask about arrests or convictions in an application.',
  background_check_timing: 'In some places a background check may only come up after an offer.',
  cannabis_history: 'In some places you may not ask about past cannabis use.',
  drug_test_timing: 'In some places a drug test may only come up after an offer.',
  government_id: 'You may not ask for an ID number in an application.',
  eeo_outside_block:
    'Race, sex, disability and veteran status belong in the voluntary questions, which your team never sees by person.',
};
export const ruleText = (code: string): string =>
  RULE_TEXT[code] ?? 'An application may not ask this.';

export const FLAG_REASON_LABEL: Readonly<Record<(typeof FlagReason)['_output'], string>> = {
  required_by_law: 'The law requires it for this job',
  role_requirement: 'The job cannot be done without it',
  client_requirement: 'A client requires it',
};

export const TYPE_LABEL: Readonly<Record<CustomType, string>> = {
  short_text: 'Short answer',
  long_text: 'Long answer',
  single: 'Choose one',
  multi: 'Choose any',
  number: 'Number',
  date: 'Date',
  file: 'File',
};

const ISSUE_TEXT: Readonly<Record<JobIssue, string>> = {
  pay_range_required: 'Add a pay range. Every job shows one.',
  description_required: 'Add a description.',
  place_required: 'Add at least one place, or make the job remote.',
  form_required: 'Add at least one question to the application form.',
  unknown_place: 'One of the places is not known any more. Remove it and add it again.',
  closing_date_past: 'Choose a closing date in the future, or none.',
  too_many_questions: 'There are too many questions.',
  invalid_question: 'This question is not complete.',
  blocked_question: 'An application may not ask this.',
  flag_reason_required: 'Say why you need this question.',
};

export interface PlainIssue {
  /** The question the problem is in, when it is in one. */
  readonly questionId?: string;
  readonly text: string;
}

/** The API's refusal in plain words, each at its question where it has one. */
export function issueTexts(issues: readonly Issue[]): PlainIssue[] {
  return issues.map(({ path, code }) => {
    const [head, questionId, rule] = path.split('.');
    const text =
      code === 'blocked_question' && rule !== undefined
        ? ruleText(rule)
        : ((ISSUE_TEXT as Readonly<Record<string, string>>)[code] ?? 'Check this.');
    return head === 'questions' && questionId !== undefined ? { questionId, text } : { text };
  });
}

/** A refused job action. A 403 is either the role or the verification, and the code says which. */
export function jobRefusalText(status: number, code?: string): string {
  if (code === 'org_unverified')
    return 'Verify your company first. An organisation that is not verified can write jobs but not publish them.';
  switch (status) {
    case 403:
      return 'Only an owner or a recruiter can do that.';
    case 409:
      return 'That cannot be done now. The job may have changed: load the page again.';
    default:
      return refusalText(status);
  }
}
