/**
 * Words and links for the first-login stepper (T-208, docs/plan/07_UX_SPEC.md section 1). The
 * server owns which step is current; this file only says what each step is and where its work is
 * done. Copy is plain language and never shows an API message or a trace id.
 */
import { OnboardingStepId, type OnboardingView } from '@autopilot/contracts';
import type { FailureReason } from '../outcome.js';

export interface StepCopy {
  readonly what: string;
  /** Where the work of this step happens; the stepper links there and the user comes back to confirm. */
  readonly href: string;
  readonly linkLabel: string;
  /** A second place the step's work happens, when one screen does not cover it. */
  readonly also?: { readonly href: string; readonly linkLabel: string };
  /** What is still missing when the API says the step's work is not finished. */
  readonly unmet?: string;
  /** Shown only for steps that can be skipped. */
  readonly skipNote?: string;
}

export const STEP_COPY: Record<OnboardingStepId, StepCopy> = {
  titles: {
    what: 'Search for the job titles you want and choose a seniority for each. We use them to find and rank roles.',
    href: '/profiles',
    linkLabel: 'Choose titles',
    unmet: 'Add at least one title to your profile first, then confirm.',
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
    also: { href: '/experience/start', linkLabel: "I don't have one" },
    unmet: 'We have not read a resume yet. Upload one, or start without one, then confirm.',
  },
  fact_review: {
    what: 'Check the facts we found, fix any that are wrong, add what is missing, and mark any you never want used.',
    href: '/experience',
    linkLabel: 'Review your facts',
    unmet:
      'Some facts still wait for you. Confirm each one or mark it never to use, then confirm this step.',
  },
  standard_questions: {
    what: 'Answer the questions every application asks once: your name, phone, location, work authorization and start date. Then choose an answer for each Self-ID question. Self-ID has no default, and you can always say you do not wish to answer.',
    href: '/answers',
    linkLabel: 'Answer standard questions',
    also: { href: '/answers/self-id', linkLabel: 'Answer the Self-ID questions' },
    unmet:
      'Some Self-ID questions still need an answer. Choose one for each, even if it is that you do not wish to answer, then confirm this step.',
  },
  title_pack: {
    what: 'A short set of questions for your kind of role, so screener questions can be answered from your own words.',
    href: '/answers',
    linkLabel: 'Answer role questions',
    unmet: 'There are no role questions for your titles yet, so skip this for now.',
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
    unmet: 'Choose a pace on your profile first, then confirm.',
  },
  send_approval: {
    what: 'Choose whether we may send applications for you, within limits you set, or show you each one first. Both are equal choices, and you can stop automatic sending at any time.',
    href: '/settings',
    linkLabel: 'Review sending options',
  },
  inbox: {
    what: 'Connect Gmail so we can label and archive job emails. We never delete email, never store its text, and you can undo anything.',
    href: '/inbox',
    linkLabel: 'Connect Gmail',
    unmet: 'Gmail is not connected yet. Connect it, or skip this step.',
    skipNote: 'You can skip this. A filter file is available instead.',
  },
  extension: {
    what: 'Install the browser extension and pair it with a code so it can fill applications while you press Submit.',
    href: '/settings',
    linkLabel: 'Pair the extension',
    unmet: 'No extension is paired yet. Pair it, or skip this step.',
    skipNote: 'You can skip this and pair it later from Settings.',
  },
  first_results: {
    what: 'Your first matches arrive within minutes, each with the reasons it fits.',
    href: '/jobs',
    linkLabel: 'See your first matches',
    unmet: 'Your first matches are still being found. Try again in a minute.',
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

/** Why recording a step failed; an unfinished step says what is missing when it can. */
export function stepFailureText(step: OnboardingStepId, reason: FailureReason): string {
  return (reason === 'invalid' ? STEP_COPY[step].unmet : undefined) ?? FAILURE_TEXT[reason];
}

export function progressText(view: OnboardingView): string {
  const finished = view.steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  return `${String(finished)} of ${String(view.steps.length)} steps finished`;
}

/** A step id from a form field, or undefined when it is not one of the closed set. */
export function parseStep(value: unknown): OnboardingStepId | undefined {
  const r = OnboardingStepId.safeParse(value);
  return r.success ? r.data : undefined;
}
