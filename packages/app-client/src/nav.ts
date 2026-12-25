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

/**
 * The phone's tab bar (T-912 D1): four sections get a tab and the other seven sit under More, so
 * every section stays within two taps. A section missing from both lists fails nav.test.ts.
 */
export const MOBILE_TAB_SLUGS = ['today', 'jobs', 'applications', 'interviews'] as const;

export type MobileTabSlug = (typeof MOBILE_TAB_SLUGS)[number];

export function isMobileTab(slug: string): slug is MobileTabSlug {
  return (MOBILE_TAB_SLUGS as readonly string[]).includes(slug);
}

/** The More tab lists these, in the order of NAV_SECTIONS. */
export const MORE_SECTIONS: readonly NavSection[] = NAV_SECTIONS.filter(
  (s) => !isMobileTab(s.slug),
);

/** The route a section lives at on the phone. Today is `/today`; web's `/` is the sign-in gate here. */
export function mobileHref(slug: string): string {
  return isMobileTab(slug) ? `/${slug}` : `/more/${slug}`;
}

/** Taps from anywhere in the app to a section: one for a tab, two through More. */
export function tapsTo(slug: string): number {
  return isMobileTab(slug) ? 1 : 2;
}

export { SETTINGS_PAGES, type SettingsPage } from './settings-pages.js';
