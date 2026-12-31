/**
 * The one next step for an interview (T-847 AC 4). The list shows it on top of every item and the
 * page of one interview leads with it. Pure; offers and mock interviews (T-848 to T-850) add their
 * stages to this table.
 */

export const INTERVIEW_STAGES = [
  'unlinked',
  'to_schedule',
  'scheduled',
  'needs_thank_you',
  'waiting',
  'cancelled',
] as const;
export type InterviewStage = (typeof INTERVIEW_STAGES)[number];

export type NextStepTarget = 'link' | 'schedule' | 'prep' | 'thank_you' | 'practice' | 'none';

export interface NextStep {
  readonly label: string;
  readonly target: NextStepTarget;
}

export interface StageFacts {
  readonly linked: boolean;
  readonly cancelled: boolean;
  readonly scheduledAt: string | null;
  readonly interviewEnded: boolean;
  readonly thankYouSent: boolean;
}

export function stageOf(f: StageFacts): InterviewStage {
  if (f.cancelled) return 'cancelled';
  if (!f.linked) return 'unlinked';
  if (f.scheduledAt === null) return 'to_schedule';
  if (!f.interviewEnded) return 'scheduled';
  return f.thankYouSent ? 'waiting' : 'needs_thank_you';
}

const STEPS: Readonly<Record<InterviewStage, NextStep>> = {
  unlinked: { label: 'Say which application this is', target: 'link' },
  to_schedule: { label: 'Pick a time', target: 'schedule' },
  scheduled: { label: 'Prepare for the interview', target: 'prep' },
  needs_thank_you: { label: 'Send a thank-you note', target: 'thank_you' },
  waiting: { label: 'Practice while you wait to hear back', target: 'practice' },
  cancelled: { label: 'Check your email for a new time', target: 'none' },
};

export function nextStepOf(stage: InterviewStage): NextStep {
  return STEPS[stage];
}
