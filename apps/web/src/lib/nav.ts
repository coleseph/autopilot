/**
 * Left navigation (docs/plan/07_UX_SPEC.md section 2). One entry per section; the shell, the
 * section pages and the tests all read this list, so the navigation cannot drift from the spec.
 */
export interface NavSection {
  readonly slug: string;
  readonly label: string;
  readonly href: string;
  /** What the section owns, from the UX spec. */
  readonly summary: string;
  readonly emptyTitle: string;
  readonly emptyDescription: string;
}

function section(
  slug: string,
  label: string,
  summary: string,
  emptyTitle: string,
  emptyDescription: string,
): NavSection {
  return {
    slug,
    label,
    href: slug === 'today' ? '/' : `/${slug}`,
    summary,
    emptyTitle,
    emptyDescription,
  };
}

export const NAV_SECTIONS: readonly NavSection[] = [
  section(
    'today',
    'Today',
    'Your action queue.',
    'Nothing needs you right now',
    'Items that need an answer, applications ready to review, interviews to schedule and follow-ups due will show up here.',
  ),
  section(
    'jobs',
    'Jobs',
    'Matched jobs in three lanes: Auto, One-tap and Manual.',
    'No jobs yet',
    'Once a profile has targets, matched jobs appear here sorted into Auto, One-tap and Manual.',
  ),
  section(
    'applications',
    'Applications',
    'Your pipeline from queued to offer.',
    'No applications yet',
    'Applications you queue or submit are tracked here with their timeline and submitted files.',
  ),
  section(
    'interviews',
    'Interviews',
    'Scheduling, prep packs and practice.',
    'No interviews yet',
    'When an employer asks to talk, scheduling and prep show up here, along with the Coach.',
  ),
  section(
    'profiles',
    'Profiles',
    'Job-search profiles with their own titles, resumes and targets.',
    'No profiles yet',
    'A profile holds the titles, resume variants and targets for one kind of search.',
  ),
  section(
    'experience',
    'Experience',
    'Your roles, facts, projects and skills.',
    'Your experience bank is empty',
    'Everything the app writes about you comes from facts you add here.',
  ),
  section(
    'answers',
    'Answers',
    'Reusable answers to application questions.',
    'No saved answers yet',
    'Answer a question once and reuse it. Questions seen on real forms are collected here.',
  ),
  section(
    'inbox',
    'Inbox',
    'Job email triage: rules, recent messages and undo.',
    'Inbox is not set up',
    'Connect your email to sort job-search messages. Nothing is deleted; messages are only labelled or archived, and every change can be undone.',
  ),
  section(
    'insights',
    'Insights',
    'What is working, with the evidence.',
    'Not enough data yet',
    'Insights appear after you have applications to compare.',
  ),
  section(
    'agents',
    'Agents',
    'Follow-ups, outreach and content drafts waiting for your approval.',
    'No agent drafts yet',
    'Agents only draft. Anything they prepare waits here for your approval.',
  ),
  section(
    'settings',
    'Settings',
    'Account, security, billing, data and integrations.',
    'Settings',
    'Account, security, billing, data export and integrations will be managed here.',
  ),
];

export function findSection(slug: string): NavSection | undefined {
  return NAV_SECTIONS.find((s) => s.slug === slug && s.slug !== 'today');
}

export function isActive(href: string, pathname: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}
