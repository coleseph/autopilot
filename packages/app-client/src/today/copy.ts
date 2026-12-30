/**
 * The words on the Today screen that are not built from data (T-916), taken from the web page
 * (apps/web/src/app/(app)/page.tsx and today/sections.tsx) so the phone says the same things.
 */
export const TODAY_COPY = {
  title: 'Today',
  description: 'What needs you, what is ready, and what is waiting.',
  needsYou: {
    heading: 'Needs you',
    loading: 'Loading what needs you',
    failed: 'Could not load what needs you',
  },
  queuesLoading: 'Loading your queues',
  oneTap: {
    heading: 'Ready to review',
    action: 'Review',
    emptyTitle: 'Nothing to review',
    emptyDescription: 'One-tap applications that are ready for your approval appear here.',
  },
  interviews: {
    heading: 'Interviews to schedule',
    action: 'Open',
    emptyTitle: 'No interviews waiting',
    emptyDescription: 'When a company asks to interview you, it appears here.',
  },
  followUps: {
    heading: 'Follow-ups due',
    action: 'Open',
    emptyTitle: 'No follow-ups due',
    emptyDescription: 'Applications with no reply after a week appear here.',
  },
  queueUnavailable: {
    title: 'Could not load this list',
    description: 'Something went wrong on our side. Try again in a moment.',
  },
  insight: {
    heading: "This week's insight",
    loading: "Loading this week's insight",
    failedTitle: 'Could not load your insight',
    failedDescription: 'Something went wrong on our side. Try again in a moment.',
    emptyTitle: 'No insight yet',
    emptyDescription: 'Insights appear once you have some applications with replies.',
    detailsAction: 'See details and decide',
  },
  allApplications: 'All applications',
  seeAll: 'See all applications',
  suggestion: {
    summary: 'Suggested answer, from your experience',
    basedOn: 'Based on:',
  },
  answer: {
    label: 'Your answer',
    choose: 'Choose one',
    submit: 'Use this answer',
    saveLegend: 'Use this answer',
    save: 'Save to my answers for future applications',
    once: 'For this application only',
    /** T-956: where a saved long answer to a plain question is used. */
    reachLegend: 'Where to use a long answer (short answers are used everywhere)',
    reachHere: 'Only for this employer',
    reachEverywhere: 'For every employer',
    fieldFallback: 'A question on the form',
  },
  /** T-956 ask once: the person says what a question asks; we never pick for them. */
  mapping: {
    legend: 'Or tell us what this question is asking',
    help: 'We then use your saved answer to that question, here and on later forms. We never guess these.',
    submit: 'This is what it asks',
  },
  done: 'I have done it',
  withdraw: 'Withdraw this application',
  sensitive: {
    fallback: 'A voluntary self-identification question',
    body: 'This is a voluntary self-identification question. Set your answer, or choose not to say, on the self-ID screen, where it is stored encrypted. Then come back and mark this done.',
    open: 'Open the self-ID screen',
    submit: 'I have set it',
  },
} as const;

/** "and 3 more" under a queue that was cut at the cap. */
export const moreLine = (more: number): string => `and ${String(more)} more.`;
