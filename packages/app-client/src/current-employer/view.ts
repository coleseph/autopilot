/**
 * Words and small rules for the current-employer question (T-998), shared by the website and the
 * phone. No name is built into any sentence here: the person's own typing is shown by the screen.
 */
import {
  EMPLOYER_ANSWERS_MAX,
  type CurrentEmployerBody,
  type CurrentEmployerView,
  type EmployerChoice,
} from '@autopilot/contracts';

export const EMPLOYER_QUESTION = 'Who do you work for now?';
export const EMPLOYER_HELP =
  'We ask once, before we apply for you. An application to the company you still work for can be seen by it. Whatever you answer, you can change it here later.';

export const ANSWER_LABEL: Record<EmployerChoice, string> = {
  never: 'Never apply there',
  usual: 'Apply there as usual',
  left: 'I have left',
};

/** Shown under an answer that was matched to a company we know, so the person sees what we will hold. */
export const matchedText = (company: string, answer: EmployerChoice): string =>
  answer === 'never'
    ? `We will hold jobs at ${company} too.`
    : `This is the company we know as ${company}.`;

export const NO_EMPLOYER_LABEL = 'I have no employer now';
export const NO_EMPLOYER_TEXT = 'You told us you have no employer now.';
export const NOT_ASKED_TEXT =
  'You have not answered yet. Automatic sending stays off until you do.';
export const STEP_UP_INTRO =
  'Allowing an employer you excluded needs a quick check that it is you.';

export const EMPLOYER_FAILURE_TEXT = {
  signed_out: 'Your session has ended. Sign in again.',
  invalid: 'That did not look right. Name each employer once, and pick an answer for each.',
  not_found: 'Something went wrong on our side. Try again in a moment.',
  limit_reached: 'Something went wrong on our side. Try again in a moment.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
  step_up_required: 'Confirm it is you, then try again.',
  enroll_factor: 'Something went wrong on our side. Try again in a moment.',
} as const;

/** One change a person can ask for; `index` is a position in the stored list, never a name. */
export type EmployerChange =
  | { readonly kind: 'add'; readonly name: string; readonly answer: EmployerChoice }
  | { readonly kind: 'answer'; readonly index: number; readonly answer: EmployerChoice }
  | { readonly kind: 'remove'; readonly index: number }
  | { readonly kind: 'none' };

/**
 * The body to save for a change, from the answers stored now. Undefined when the change names a row
 * that is not there, or would leave nothing (removing the last row is "no employer now", not empty).
 */
export function bodyFor(
  view: CurrentEmployerView,
  change: EmployerChange,
  client: CurrentEmployerBody['client'],
): CurrentEmployerBody | undefined {
  if (change.kind === 'none') return { none: true, employers: [], client };
  const rows = view.employers.map((e) => ({ name: e.name, answer: e.answer }));
  if (change.kind === 'add') {
    const name = change.name.trim();
    if (name === '' || rows.length >= EMPLOYER_ANSWERS_MAX) return undefined;
    rows.push({ name, answer: change.answer });
  } else {
    const row = rows[change.index];
    if (row === undefined) return undefined;
    if (change.kind === 'answer') rows[change.index] = { name: row.name, answer: change.answer };
    else rows.splice(change.index, 1);
  }
  return rows.length === 0 ? undefined : { none: false, employers: rows, client };
}
