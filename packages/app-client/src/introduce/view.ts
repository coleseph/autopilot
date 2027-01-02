/** Words for the introduction screens (T-846): one place, so web and phone say the same things. */
import type { IntroAnswerKind, IntroRequestView } from '@autopilot/contracts';

export const INTRO_KIND_LABEL: Readonly<Record<IntroAnswerKind, string>> = {
  intro_30: 'Tell me about yourself (30 seconds)',
  intro_90: 'Tell me about yourself (90 seconds)',
  fair_table: 'At a fair table (20 seconds)',
  why_company: 'Why this company',
  why_leaving: 'Why are you leaving',
  gap: 'A gap in my work history',
  career_change: 'A change of career',
};

/** The kinds that are only ever the person's own words: we ask, we never guess. */
export const INTRO_NEEDS_WORDS: readonly IntroAnswerKind[] = [
  'why_company',
  'why_leaving',
  'gap',
  'career_change',
];

export const INTRO_TARGET_SECONDS: Readonly<Record<IntroAnswerKind, number>> = {
  intro_30: 30,
  intro_90: 90,
  fair_table: 20,
  why_company: 45,
  why_leaving: 30,
  gap: 30,
  career_change: 45,
};

/**
 * The question in the reviewed common pack that the existing practice rubric scores an answer of
 * this kind against (packages/intents/interview-packs/_common.yaml). A fair-table answer, a gap and
 * a change of career have no question there, so they get the clock only.
 */
export const INTRO_PRACTICE_KEY: Readonly<Partial<Record<IntroAnswerKind, string>>> = {
  intro_30: 'common:common-iq-01',
  intro_90: 'common:common-iq-01',
  why_company: 'common:common-iq-02',
  why_leaving: 'common:common-iq-03',
};

/** What a finished request says. One fixed sentence for each reason; none names the person's words. */
export function introRequestText(r: IntroRequestView): string {
  if (r.status === 'queued') return 'Writing your answer…';
  if (r.status === 'failed') return 'We could not write this one. Nothing was changed. Try again.';
  if (r.status === 'ready') return 'Your answer is ready.';
  if (r.status === 'off_length')
    return 'Your answer is ready, but it runs off the time. Edit it to fit.';
  switch (r.refusal) {
    case 'needs_own_words':
      return 'For this one we need your own words. Tell us in the box, and we will use them as you wrote them.';
    case 'words_not_clean':
      return 'We could not use what you typed. Please say it another way.';
    case 'no_facts':
      return 'Add and confirm some of your experience first, then try again.';
    case 'over_budget':
      return 'Drafts are paused for today. Try again tomorrow.';
    case 'save_full':
      return 'This profile keeps 20 versions. Delete one first.';
    default:
      return 'We could not write this one. Nothing was changed. Try again.';
  }
}

/** How a spoken run compares with the target: within 15% is "on time". */
export function timerVerdict(
  seconds: number,
  target: number,
): 'on_time' | 'too_short' | 'too_long' {
  if (Math.abs(seconds - target) <= target * 0.15) return 'on_time';
  return seconds < target ? 'too_short' : 'too_long';
}
