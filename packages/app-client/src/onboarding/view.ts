/**
 * Words and links for the first-login stepper (T-208, docs/plan/07_UX_SPEC.md section 1). The
 * server owns which step is current; this file only says what each step is and where its work is
 * done. Copy is plain language and never shows an API message or a trace id.
 */
import { OnboardingStepId, type OnboardingView } from '@autopilot/contracts';

export interface StepCopy {
  readonly what: string;
  /** Where the work of this step happens; the stepper links there and the user comes back to confirm. */
  readonly href: string;
  readonly linkLabel: string;
  /** Shown only for steps that can be skipped. */
  readonly skipNote?: string;
}

export const STEP_COPY: Record<OnboardingStepId, StepCopy> = {
  titles: {
    what: 'Search for the job titles you want and choose a seniority for each. We use them to find and rank roles.',
    href: '/profiles',
    linkLabel: 'Choose titles',
  },
  profile: {
    what: 'Make your first profile, named from your titles. You can make another later if you target a different kind of role.',
    href: '/profiles',
    linkLabel: 'Create your profile',
  },
  ai_consent: {
    what: 'Choose whether AI may use your profile text to draft and match. Allowing and not now are equal choices, and you can change it any time in Settings.',
    href: '/settings',
    linkLabel: 'Review the AI details',
  },
  resume: {
    what: 'Upload a PDF or DOCX resume. We turn it into roles and facts that every application draws from.',
    href: '/experience',
    linkLabel: 'Upload your resume',
  },
  fact_review: {
    what: 'Check the facts we found, fix any that are wrong, add what is missing, and mark any you never want used.',
    href: '/experience',
    linkLabel: 'Review your facts',
  },
  standard_questions: {
    what: 'Answer the questions every application asks once: contact, work authorization, location and start date. Voluntary self-identification is your choice and has no default.',
    href: '/answers',
    linkLabel: 'Answer standard questions',
  },
  title_pack: {
    what: 'A short set of questions for your kind of role, so screener questions can be answered from your own words.',
    href: '/answers',
    linkLabel: 'Answer role questions',
    skipNote: 'You can skip this and answer these when an application asks.',
  },
  targets: {
    what: 'Set your salary range, locations, remote preference and any companies to exclude.',
    href: '/profiles',
    linkLabel: 'Set your targets',
  },
  autonomy: {
    what: 'Choose how much we do for you. The default is one tap: we prepare each application and you approve it. Automatic mode stays off until you turn it on.',
    href: '/profiles',
    linkLabel: 'Choose your pace',
  },
  inbox: {
    what: 'Connect Gmail so we can label and archive job emails. We never delete email, never store its text, and you can undo anything.',
    href: '/inbox',
    linkLabel: 'Connect Gmail',
    skipNote: 'You can skip this. A filter file is available instead.',
  },
  extension: {
    what: 'Install the browser extension and pair it with a code so it can fill applications while you press Submit.',
    href: '/settings',
    linkLabel: 'Pair the extension',
    skipNote: 'You can skip this and pair it later from Settings.',
  },
  first_results: {
    what: 'Your first matches arrive within minutes, each with the reasons it fits.',
    href: '/jobs',
    linkLabel: 'See your first matches',
  },
};

export const STATUS_LABEL: Record<OnboardingView['steps'][number]['status'], string> = {
  done: 'Done',
  skipped: 'Skipped',
  current: 'Up next',
  upcoming: 'Later',
};

export const FAILURE_TEXT = {
  signed_out: 'Your session has ended. Sign in again.',
  invalid: 'That step cannot be completed yet. Finish the work for it first, then confirm.',
  not_found: 'That step could not be found.',
  limit_reached: 'That step was already recorded.',
  unavailable: 'Something went wrong on our side. Try again in a moment.',
  step_up_required: 'Something went wrong on our side. Try again in a moment.',
  enroll_factor: 'Something went wrong on our side. Try again in a moment.',
} as const;

export function progressText(view: OnboardingView): string {
  const finished = view.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  return `${String(finished)} of ${String(view.steps.length)} steps finished`;
}

/** A step id from a form field, or undefined when it is not one of the closed set. */
export function parseStep(value: unknown): OnboardingStepId | undefined {
  const r = OnboardingStepId.safeParse(value);
  return r.success ? r.data : undefined;
}
