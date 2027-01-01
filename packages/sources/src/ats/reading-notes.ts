/**
 * T-973: what each further hiring system's terms and robots.txt say about reading its job
 * listings, written before any reader is built (ADR-0010). A reader for one of these systems may
 * exist only while its note says `read`; a system whose note says `not_read` has a note and no
 * code. `reading-notes.test.ts` holds both rules.
 *
 * A note records what a session read, with the address and the date. It is not legal advice: a
 * question the text leaves open is named in `openQuestion` and stays `not_read` until answered.
 */
export const T973_SYSTEMS = [
  'workday',
  'personio',
  'jazzhr',
  'bamboohr',
  'teamtailor',
  'icims',
] as const;
export type T973System = (typeof T973_SYSTEMS)[number];

export interface ReadingNote {
  readonly system: T973System;
  /** `read`: a listings reader may be built. `not_read`: no reader, and the note says why. */
  readonly verdict: 'read' | 'not_read';
  /** The terms that were read, and the day they were read (ISO date). */
  readonly termsUrl: string;
  readonly termsReadOn: string;
  /** The version the page itself states, where it states one. */
  readonly termsVersion: string | null;
  /** The robots.txt that was read: of the host a reader would ask. */
  readonly robotsUrl: string;
  readonly robotsReadOn: string;
  /** What the texts say, in our words, one finding a line. */
  readonly findings: readonly string[];
  /** Why the verdict follows from the findings. */
  readonly reason: string;
  /** What has to be answered, and by whom, before a `not_read` verdict can change. */
  readonly openQuestion: string | null;
}

export const READING_NOTES: readonly ReadingNote[] = [
  {
    system: 'workday',
    verdict: 'not_read',
    termsUrl: 'https://workday.com/en-us/legal/site-terms.html',
    termsReadOn: '2026-12-31',
    termsVersion: 'Workday Online Terms of Service, last updated 08/13/2026',
    robotsUrl: 'https://workday.wd5.myworkdayjobs.com/robots.txt',
    robotsReadOn: '2026-12-31',
    findings: [
      'The terms forbid using "any data mining, robots or similar data gathering or extraction methods" on Workday\'s sites.',
      'They forbid developing or using "any applications that interact with our Sites" without Workday\'s prior written consent, and forbid commercial use of the sites except where expressly permitted.',
      'They cover www.workday.com "and all associated web pages, websites". They do not say whether an employer\'s careers site on myworkdayjobs.com is one of those.',
      'The robots.txt of one careers host lists sitemaps, allows the careers site paths and disallows only /refreshFacet/. The copy read was stored on 2026-10-18; a live copy could not be fetched from the build sandbox.',
      "Workday documents no public listings API. The address other tools use (/wday/cxs/…/jobs) is the careers page's own internal call.",
    ],
    reason:
      'The only way to read listings is an undocumented internal call or the pages themselves, and the terms forbid robots and unapproved applications on sites that may include these hosts. The robots.txt alone does not settle it.',
    openQuestion:
      "For a lawyer: do Workday's Online Terms of Service reach employers' careers sites on myworkdayjobs.com, and if they do, may we read the pages a careers host lists in its sitemap? Until that is answered, or Workday consents in writing, no reader is built. People can still add a Workday job by its link, and applying there stays with the person (ADR-0003).",
  },
];

export function readingNoteOf(system: string): ReadingNote | undefined {
  return READING_NOTES.find((n) => n.system === system);
}
