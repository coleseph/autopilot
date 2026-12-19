/** Pure helpers for the interview prep page (T-601 design §9). */
import type { PrepPack } from '@autopilot/contracts';

export const PREP_TABS = [
  { id: 'questions', label: 'Questions' },
  { id: 'stories', label: 'Stories' },
  { id: 'gaps', label: 'Gaps' },
  { id: 'ask', label: 'Ask them' },
  { id: 'company', label: 'Company' },
] as const;
export type PrepTab = (typeof PREP_TABS)[number]['id'];

export function tabOf(v: string | undefined): PrepTab {
  return PREP_TABS.find((t) => t.id === v)?.id ?? 'questions';
}

export const STAGE_LABEL: Readonly<Record<PrepPack['stage'], string>> = {
  unknown: 'Not sure yet (a mix)',
  recruiter_screen: 'Recruiter screen',
  hiring_manager: 'Hiring manager',
  technical: 'Technical',
  onsite: 'Onsite or final round',
};
export const STAGE_ORDER: readonly PrepPack['stage'][] = [
  'unknown',
  'recruiter_screen',
  'hiring_manager',
  'technical',
  'onsite',
];

export function isStage(v: string): v is PrepPack['stage'] {
  return (STAGE_ORDER as readonly string[]).includes(v);
}

/** What the page says about the pack's state. Null when the pack is ready to read. */
export function statusText(p: Pick<PrepPack, 'status' | 'storiesOutcome'>): string | null {
  switch (p.status) {
    case 'needs_link':
      return 'Link this interview to an application to get a prep pack.';
    case 'none':
      return 'Your prep pack is being put together. Check back in a minute.';
    case 'building':
      return 'Your prep pack is being rebuilt. Check back in a minute.';
    case 'failed':
      return 'We could not build this prep pack. Try rebuilding it.';
    case 'partial':
      return p.storiesOutcome === 'over_budget'
        ? 'You have used this month’s AI budget, so this pack has no new stories.'
        : 'Part of this pack could not be built. The rest is below.';
    case 'ready':
      return null;
  }
}

/** Plain-language text for a gap. `questionText` resolves question ids; `storyTitle` story ids. */
export function gapText(
  g: PrepPack['gaps'][number],
  questionText: (id: string) => string | undefined,
  storyTitle: (id: string) => string | undefined,
): string {
  switch (g.kind) {
    case 'requirement_unmet':
      return `The posting asks for ${g.term}. Prepare an honest answer about how you would close this gap.`;
    case 'question_unanswered':
      return `No story answers “${questionText(g.questionId) ?? 'a likely question'}” yet. Think of an example from your work.`;
    case 'no_result':
      return `“${storyTitle(g.storyId) ?? 'A story'}” has no outcome. Add the result if you know it.`;
    case 'no_citable_facts':
      return 'Your experience bank has no verified facts yet, so no stories could be written. Verify a few facts first.';
  }
}

export const BRIEF_TEXT: Readonly<Record<string, string>> = {
  thin: 'Not enough public information in the postings we have.',
  unavailable: 'The company brief could not be built this time.',
};

export const NOTICE: Readonly<Record<string, string>> = {
  rebuilding: 'Rebuilding your prep pack. Your edited stories are kept.',
  saved: 'Saved in your words.',
  hidden: 'Story hidden from your bank.',
};
export const ERROR: Readonly<Record<string, string>> = {
  invalid: 'That could not be saved. Check the text and try again.',
  limited: 'You can rebuild this prep pack 3 times a day. Try again tomorrow.',
  needs_link: 'Link this interview to an application first.',
  not_found: 'That could not be found.',
  unavailable: 'Interview prep is not available right now. Nothing was changed.',
};
