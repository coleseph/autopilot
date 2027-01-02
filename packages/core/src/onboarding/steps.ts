/**
 * Onboarding stepper (T-208, docs/plan/07_UX_SPEC.md section 1). Pure: which steps exist, which can
 * be skipped, and where a returning user resumes. The server records each step's outcome and
 * derives the resume position from those records alone, so leaving and returning lands on the same
 * step (AC 2). Whether a step's real-world precondition holds (a profile exists, self-ID is
 * answered) is checked by the API service before it records `done`; this module only orders steps.
 *
 * T-853 (docs/design/T-853.md D1): titles and place come first, so the first jobs show before any
 * upload; the AI question still comes before the resume, because reading one needs a model. The
 * steps after the fact review are asked when they are needed (`when`), not before the first jobs.
 */
export const ONBOARDING_STEPS = [
  'titles',
  'profile',
  'targets',
  'ai_consent',
  'resume',
  'fact_review',
  'standard_questions',
  'title_pack',
  'autonomy',
  'send_approval',
  'inbox',
  'extension',
  'first_results',
] as const;
export type OnboardingStep = (typeof ONBOARDING_STEPS)[number];

export type StepOutcome = 'done' | 'skipped';

/**
 * Steps that signing up from the start page ticks by itself (T-869 D6), before the person has seen any
 * later step. So a record of one of these never says that the steps before it were passed.
 */
export const CLAIM_STEPS = [
  'titles',
  'profile',
  'targets',
] as const satisfies readonly OnboardingStep[];

/**
 * True when the account went past `step` one step at a time, so before that step existed. Those
 * accounts are asked elsewhere and are not pushed back in the line.
 */
export function wentPast(recorded: Iterable<OnboardingStep>, step: OnboardingStep): boolean {
  const claimed: readonly OnboardingStep[] = CLAIM_STEPS;
  const at = ONBOARDING_STEPS.indexOf(step);
  return [...recorded].some((k) => ONBOARDING_STEPS.indexOf(k) > at && !claimed.includes(k));
}

/**
 * When a step is asked (T-853 D1). `start` steps come before anything else and lead to the first
 * jobs; `shown` is ticked by the server when the jobs are there; the rest wait for their moment: an
 * application is prepared, one is about to be sent, or a site needs the person's own browser.
 */
export type StepWhen = 'start' | 'shown' | 'first_prepared' | 'first_sent' | 'own_browser';

export interface StepSpec {
  readonly id: OnboardingStep;
  readonly label: string;
  /** Spec number in docs/plan/07_UX_SPEC.md section 1 (fact review is part of step 3). */
  readonly specStep: number;
  /** A skippable step can be left for later without blocking the first results. */
  readonly skippable: boolean;
  readonly when: StepWhen;
  /** Why the step is asked, in one plain sentence shown with it. */
  readonly why: string;
  /** About how long the step takes, for "about N minutes left". Only start steps count. */
  readonly minutes: number;
}

export const STEP_SPECS: readonly StepSpec[] = [
  {
    id: 'titles',
    label: 'Pick your titles',
    specStep: 1,
    skippable: false,
    when: 'start',
    why: 'We look for jobs with these titles, so the first jobs you see are the kind you want.',
    minutes: 1,
  },
  {
    id: 'profile',
    label: 'Create your first profile',
    specStep: 2,
    skippable: false,
    when: 'start',
    why: 'A profile keeps one kind of search together. We make it for you from your titles.',
    minutes: 0,
  },
  {
    id: 'targets',
    label: 'Set your targets',
    specStep: 6,
    skippable: false,
    when: 'start',
    why: 'Where you can work decides which jobs fit, so we ask it before we show any.',
    minutes: 1,
  },
  // Never stored in onboarding_steps: the answer lives on users (T-924), and the API reports this
  // step as done once the user has answered, Allow or Not now alike (D5).
  {
    id: 'ai_consent',
    label: 'Choose how AI is used',
    specStep: 2,
    skippable: false,
    when: 'start',
    why: 'Reading a resume and writing applications use AI, so you choose before anything is read.',
    minutes: 0.5,
  },
  {
    id: 'resume',
    label: 'Upload your resume',
    specStep: 3,
    skippable: false,
    when: 'start',
    why: 'Every application is written only from what you have really done, so we need it first.',
    minutes: 2,
  },
  {
    id: 'fact_review',
    label: 'Review your experience',
    specStep: 3,
    skippable: false,
    when: 'start',
    why: 'Nothing goes on an application until you have checked it, so you see each fact once.',
    minutes: 2,
  },
  {
    id: 'standard_questions',
    label: 'Standard application questions',
    specStep: 4,
    skippable: false,
    when: 'first_prepared',
    why: 'Almost every form asks these, so we ask once, when your first application is being prepared.',
    minutes: 3,
  },
  {
    id: 'title_pack',
    label: 'Questions for your kind of role',
    specStep: 5,
    skippable: true,
    when: 'first_prepared',
    why: 'Forms for your kind of role ask these, so answers come from your own words, not ours.',
    minutes: 2,
  },
  {
    id: 'autonomy',
    label: 'Autonomy and pace',
    specStep: 7,
    skippable: false,
    when: 'first_prepared',
    why: 'Before we prepare more than one application, you choose how many and how fast.',
    minutes: 1,
  },
  // Either choice finishes the step (T-955 D14): "Show me each one first" is simply no approval,
  // so the outcome is recorded here and the approval itself lives in send_approvals.
  {
    id: 'send_approval',
    label: 'How should we send applications?',
    specStep: 7,
    skippable: false,
    when: 'first_sent',
    why: 'Nothing is sent without you, so you choose this when your first application is ready to go.',
    minutes: 1,
  },
  // Declining Gmail is allowed: the filter-file fallback applies (D-04).
  {
    id: 'inbox',
    label: 'Connect your inbox',
    specStep: 8,
    skippable: true,
    when: 'first_sent',
    why: 'Employers answer by email, so this matters once your first application has gone.',
    minutes: 1,
  },
  {
    id: 'extension',
    label: 'Install the extension',
    specStep: 9,
    skippable: true,
    when: 'own_browser',
    why: 'A few sites need your own browser, so this is asked only when a job is on one of them.',
    minutes: 2,
  },
  {
    id: 'first_results',
    label: 'Your first matches',
    specStep: 10,
    skippable: false,
    when: 'shown',
    why: 'The jobs that fit you appear as soon as you have given your titles and place.',
    minutes: 0,
  },
];

/** The steps asked before anything else, in order (T-853 D1). */
export const START_STEPS: readonly OnboardingStep[] = STEP_SPECS.filter(
  (s) => s.when === 'start',
).map((s) => s.id);

const BY_ID = new Map(STEP_SPECS.map((s) => [s.id, s]));

export function isOnboardingStep(value: string): value is OnboardingStep {
  return BY_ID.has(value as OnboardingStep);
}

export function stepSpec(id: OnboardingStep): StepSpec {
  const spec = BY_ID.get(id);
  if (spec === undefined) throw new Error(`unknown onboarding step ${id}`);
  return spec;
}

export type StepStatus = 'done' | 'skipped' | 'current' | 'upcoming';

export interface OnboardingView {
  steps: Array<{ id: OnboardingStep; label: string; skippable: boolean; status: StepStatus }>;
  /** The first step without an outcome; null once every step has one. */
  currentStep: OnboardingStep | null;
  /** True when every step has an outcome and every non-skippable step is `done`. */
  complete: boolean;
}

export type Outcomes =
  ReadonlyMap<OnboardingStep, StepOutcome> | Partial<Record<OnboardingStep, StepOutcome>>;

function toMap(outcomes: Outcomes): ReadonlyMap<string, StepOutcome> {
  if (outcomes instanceof Map) return outcomes as ReadonlyMap<string, StepOutcome>;
  return new Map(Object.entries(outcomes as Record<string, StepOutcome>));
}

export function buildView(outcomes: Outcomes): OnboardingView {
  const recorded = toMap(outcomes);
  let current: OnboardingStep | null = null;
  let complete = true;
  const steps = STEP_SPECS.map((spec) => {
    const outcome = recorded.get(spec.id);
    let status: StepStatus;
    if (outcome !== undefined) status = outcome;
    else if (current === null) {
      current = spec.id;
      status = 'current';
    } else status = 'upcoming';
    if (outcome === undefined || (outcome === 'skipped' && !spec.skippable)) complete = false;
    return { id: spec.id, label: spec.label, skippable: spec.skippable, status };
  });
  return { steps, currentStep: current, complete };
}

export class StepNotAllowedError extends Error {
  constructor(
    readonly step: OnboardingStep,
    readonly reason: 'not_skippable' | 'out_of_order',
  ) {
    super(`onboarding step ${step}: ${reason}`);
    this.name = 'StepNotAllowedError';
  }
}

/**
 * Validates recording `outcome` for `step` given what is recorded so far. A step can be recorded
 * when it is the current step or was already recorded (redo). Later steps cannot be jumped to, so
 * progress is a single resumable line. Throws StepNotAllowedError.
 */
export function assertCanRecord(
  outcomes: Outcomes,
  step: OnboardingStep,
  outcome: StepOutcome,
): void {
  if (outcome === 'skipped' && !stepSpec(step).skippable)
    throw new StepNotAllowedError(step, 'not_skippable');
  const view = buildView(outcomes);
  const entry = view.steps.find((s) => s.id === step);
  if (entry?.status === 'upcoming') throw new StepNotAllowedError(step, 'out_of_order');
}

export interface StartProgress {
  /** Every start step has an outcome: the first jobs and the rest of the app are open. */
  readonly done: boolean;
  /** The number of the current start step, from 1; `of` once the start is done. */
  readonly step: number;
  readonly of: number;
  /** Whole minutes, rounded up, for the start steps still without an outcome. */
  readonly minutesLeft: number;
}

/** Where the person stands in the start (T-853 D1, D5): "step 2 of 6, about 4 minutes left". */
export function startProgress(view: OnboardingView): StartProgress {
  const status = new Map(view.steps.map((s) => [s.id, s.status]));
  const open = START_STEPS.filter((id) => {
    const st = status.get(id);
    return st !== 'done' && st !== 'skipped';
  });
  const first = open[0];
  const minutes = open.reduce((sum, id) => sum + stepSpec(id).minutes, 0);
  return {
    done: first === undefined,
    step: first === undefined ? START_STEPS.length : START_STEPS.indexOf(first) + 1,
    of: START_STEPS.length,
    minutesLeft: Math.ceil(minutes),
  };
}

/**
 * The later steps whose moment has come and that still have no outcome (T-853 D4), in order: asked
 * again on Today until they are done. `reached` holds the moments the person's applications show.
 */
export function dueSteps(view: OnboardingView, reached: ReadonlySet<StepWhen>): OnboardingStep[] {
  return view.steps
    .filter(
      (s) =>
        (s.status === 'current' || s.status === 'upcoming') && reached.has(stepSpec(s.id).when),
    )
    .filter((s) => stepSpec(s.id).when !== 'start' && stepSpec(s.id).when !== 'shown')
    .map((s) => s.id);
}
