/**
 * Onboarding stepper (T-208, docs/plan/07_UX_SPEC.md section 1). Pure: which steps exist, which can
 * be skipped, and where a returning user resumes. The server records each step's outcome and
 * derives the resume position from those records alone, so leaving and returning lands on the same
 * step (AC 2). Whether a step's real-world precondition holds (a profile exists, self-ID is
 * answered) is checked by the API service before it records `done`; this module only orders steps.
 */
export const ONBOARDING_STEPS = [
  'titles',
  'profile',
  'ai_consent',
  'resume',
  'fact_review',
  'standard_questions',
  'title_pack',
  'targets',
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

export interface StepSpec {
  readonly id: OnboardingStep;
  readonly label: string;
  /** Spec number in docs/plan/07_UX_SPEC.md section 1 (fact review is part of step 3). */
  readonly specStep: number;
  /** A skippable step can be left for later without blocking the first results. */
  readonly skippable: boolean;
}

export const STEP_SPECS: readonly StepSpec[] = [
  { id: 'titles', label: 'Pick your titles', specStep: 1, skippable: false },
  { id: 'profile', label: 'Create your first profile', specStep: 2, skippable: false },
  // Never stored in onboarding_steps: the answer lives on users (T-924), and the API reports this
  // step as done once the user has answered, Allow or Not now alike (D5).
  { id: 'ai_consent', label: 'Choose how AI is used', specStep: 2, skippable: false },
  { id: 'resume', label: 'Upload your resume', specStep: 3, skippable: false },
  { id: 'fact_review', label: 'Review your experience', specStep: 3, skippable: false },
  {
    id: 'standard_questions',
    label: 'Standard application questions',
    specStep: 4,
    skippable: false,
  },
  { id: 'title_pack', label: 'Questions for your kind of role', specStep: 5, skippable: true },
  { id: 'targets', label: 'Set your targets', specStep: 6, skippable: false },
  { id: 'autonomy', label: 'Autonomy and pace', specStep: 7, skippable: false },
  // Either choice finishes the step (T-955 D14): "Show me each one first" is simply no approval,
  // so the outcome is recorded here and the approval itself lives in send_approvals.
  { id: 'send_approval', label: 'How should we send applications?', specStep: 7, skippable: false },
  // Declining Gmail is allowed: the filter-file fallback applies (D-04).
  { id: 'inbox', label: 'Connect your inbox', specStep: 8, skippable: true },
  { id: 'extension', label: 'Install the extension', specStep: 9, skippable: true },
  { id: 'first_results', label: 'Your first matches', specStep: 10, skippable: false },
];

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
