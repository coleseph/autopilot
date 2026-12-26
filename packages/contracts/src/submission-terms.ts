/**
 * What each application site's terms allow (T-953 part 1, docs/design/T-953.md, ADR-0033, D-25).
 * The shapes and the words live here so web, mobile and core share them. The register that fills
 * them and the one function that decides are in packages/core/src/policy/submission-terms.ts.
 *
 * The reading is ours and is not legal advice. Anything unread, unconfirmed or past its re-read
 * date is one click, never zero (ADR-0033). The enum of systems is closed on purpose: LinkedIn,
 * Indeed and Glassdoor are not in it and can not be added (CLAUDE.md, D7).
 */
import { z } from 'zod';

export const HIRING_SYSTEMS = [
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'workable',
  'workday',
  'icims',
  'taleo',
  'jobvite',
  'bamboohr',
  'recruitee',
  'teamtailor',
  'personio',
  'jazzhr',
  'breezy',
] as const;
export const HiringSystemSchema = z.enum(HIRING_SYSTEMS);
export type HiringSystem = z.infer<typeof HiringSystemSchema>;

/**
 * The registrable domains a system's terms page may be on (its own, plus its legal domains). A
 * terms URL on any other host is refused, so a reading can not point at a page that is not the
 * system's own.
 */
export const TERMS_HOSTS: Readonly<Record<HiringSystem, readonly string[]>> = {
  greenhouse: ['greenhouse.io'],
  lever: ['lever.co'],
  ashby: ['ashbyhq.com'],
  smartrecruiters: ['smartrecruiters.com'],
  workable: ['workable.com'],
  workday: ['workday.com'],
  icims: ['icims.com'],
  taleo: ['taleo.net', 'oracle.com'],
  jobvite: ['jobvite.com'],
  bamboohr: ['bamboohr.com'],
  recruitee: ['recruitee.com'],
  teamtailor: ['teamtailor.com'],
  personio: ['personio.com', 'personio.de'],
  jazzhr: ['jazzhr.com'],
  breezy: ['breezy.hr'],
};

/** Sites the product never automates (CLAUDE.md). No entry, host or name of theirs is accepted. */
const BANNED_NAMES = ['linkedin', 'indeed', 'glassdoor'] as const;

/** True when a host is, or is under, a banned site's domain (any `glassdoor.*` included). */
export function isBannedTermsHost(host: string): boolean {
  const labels = host.toLowerCase().split('.');
  return BANNED_NAMES.some((name) => labels.includes(name));
}

export const TERMS_VERDICTS = ['auto_allowed', 'one_click', 'manual'] as const;
export type TermsVerdict = (typeof TERMS_VERDICTS)[number];
export const TermsVerdictSchema = z.enum(TERMS_VERDICTS);

/**
 * Why a send needs a person, or is allowed. Each key maps to the one sentence the user sees; no
 * free text reaches the user, and no sentence quotes a site's terms or gives legal advice.
 */
export const TERMS_REASON_TEXT = {
  terms_allow: 'This site’s terms allow us to send for you.',
  terms_unread: 'We haven’t read this site’s terms yet, so you’ll send this one with a click.',
  terms_expired: 'It’s time to re-read this site’s terms, so you’ll send this one with a click.',
  terms_unconfirmed:
    'Our reading of this site’s terms hasn’t been confirmed yet, so you’ll send this one with a click.',
  terms_condition_failed:
    'This site’s terms allow sending for you only without signing in, so you’ll send this one with a click.',
  terms_need_counsel:
    'This site’s terms need a lawyer’s reading before we send for you, so you’ll send this one with a click.',
  terms_bar_automation:
    'This site’s terms don’t allow automated sending, so you’ll send this one with a click.',
  // Not in the design's table (D4 section 4): a manual verdict needs its own sentence, because
  // every sentence above promises a click.
  terms_manual_only:
    'This site’s terms don’t allow us to send for you, so you’ll send this one yourself.',
} as const;
export type TermsReasonCode = keyof typeof TERMS_REASON_TEXT;
export const TERMS_REASON_CODES = Object.keys(TERMS_REASON_TEXT) as readonly TermsReasonCode[];
export const TermsReasonCodeSchema = z.enum(
  Object.keys(TERMS_REASON_TEXT) as [TermsReasonCode, ...TermsReasonCode[]],
);

/** The reasons an entry may carry, by verdict. The rest are only ever produced by the resolver. */
export const ENTRY_REASONS: Readonly<Record<TermsVerdict, readonly TermsReasonCode[]>> = {
  auto_allowed: ['terms_allow'],
  one_click: ['terms_need_counsel', 'terms_bar_automation'],
  manual: ['terms_manual_only'],
};

export const TERMS_CONDITIONS = ['no_candidate_login'] as const;
export const TermsConditionSchema = z.enum(TERMS_CONDITIONS);
export type TermsCondition = z.infer<typeof TermsConditionSchema>;

export const REREAD_MAX_DAYS = 180;
const DAY_MS = 86_400_000;

const IsoDate = z.iso.date();
const dayNumber = (d: string): number => Date.parse(`${d}T00:00:00Z`) / DAY_MS;

/** Whole days from one ISO date to a later one. */
export const daysBetween = (from: string, to: string): number => dayNumber(to) - dayNumber(from);

/** The host of an https URL, lowercase; null when it is not one. */
function httpsHost(url: string): string | null {
  const m = /^https:\/\/([^/?#:@\s]+)(?::\d+)?(?:[/?#]|$)/iu.exec(url);
  return m?.[1] === undefined ? null : m[1].toLowerCase();
}

export const hostIsUnder = (host: string, domain: string): boolean =>
  host === domain || host.endsWith(`.${domain}`);

export const TermsEntrySchema = z
  .strictObject({
    system: HiringSystemSchema,
    /** A per-employer entry for one board on that system (the board token in the apply URL). */
    employer: z
      .string()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
      .optional(),
    verdict: TermsVerdictSchema,
    reason: TermsReasonCodeSchema,
    termsUrl: z.url({ protocol: /^https$/u }).max(300),
    readOn: IsoDate,
    /** `session` means a build session read page extracts; it can never confirm (D1). */
    readBy: z.enum(['session', 'cole', 'counsel']),
    rereadBy: IsoDate,
    conditions: z.array(TermsConditionSchema).max(1).default([]),
    /** For reviewers only; never shown to a user and left out of the content hash. */
    notes: z.string().max(500).optional(),
  })
  .superRefine((e, ctx) => {
    const host = httpsHost(e.termsUrl);
    if (host === null) {
      ctx.addIssue({ code: 'custom', path: ['termsUrl'], message: 'must be an https URL' });
    } else if (isBannedTermsHost(host)) {
      ctx.addIssue({ code: 'custom', path: ['termsUrl'], message: 'site is never automated' });
    } else if (!TERMS_HOSTS[e.system].some((d) => hostIsUnder(host, d))) {
      ctx.addIssue({
        code: 'custom',
        path: ['termsUrl'],
        message: `host is not one of ${e.system}'s own domains`,
      });
    }
    const gap = daysBetween(e.readOn, e.rereadBy);
    if (gap <= 0 || gap > REREAD_MAX_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['rereadBy'],
        message: `must be 1 to ${REREAD_MAX_DAYS} days after readOn`,
      });
    }
    if (!ENTRY_REASONS[e.verdict].includes(e.reason)) {
      ctx.addIssue({ code: 'custom', path: ['reason'], message: `not a ${e.verdict} reason` });
    }
    if (e.verdict !== 'auto_allowed' && e.conditions.length > 0) {
      ctx.addIssue({ code: 'custom', path: ['conditions'], message: 'only auto_allowed has any' });
    }
  });
export type TermsEntry = z.infer<typeof TermsEntrySchema>;

/** A person's confirmation of one entry's exact content (stored by part 2; read here). */
export const TermsConfirmationSchema = z.strictObject({
  system: HiringSystemSchema,
  employer: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
    .nullable(),
  entryHash: z.string().regex(/^[0-9a-f]{64}$/u),
  /** Who confirmed it: the owner or a lawyer, never a build session (D1, T-953 AC 2). */
  capacity: z.enum(['owner', 'counsel']),
  /** The staff account that confirmed it, as part 2 stores it. */
  confirmedBy: z.string().min(1).max(64),
  withdrawnAt: z.iso.datetime().nullable(),
});
export type TermsConfirmation = z.infer<typeof TermsConfirmationSchema>;

export const TERMS_MODES = ['auto_allowed', 'one_click', 'manual'] as const;
export type TermsMode = (typeof TERMS_MODES)[number];

export const TermsResolveInputSchema = z.strictObject({
  system: HiringSystemSchema,
  employer: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,63}$/u)
    .nullable(),
  /** True when the run reached the form through a sign-in page (design D6). */
  candidateLogin: z.boolean(),
  /** Today, as an ISO date; the caller reads the clock, so the function stays pure. */
  today: IsoDate,
  register: z.strictObject({
    version: z.string().regex(/^terms-v[0-9]+$/u),
    entries: z.array(z.unknown()).max(500),
  }),
  confirmations: z.array(TermsConfirmationSchema).max(500),
});
export type TermsResolveInput = z.infer<typeof TermsResolveInputSchema>;

export interface TermsResolution {
  readonly mode: TermsMode;
  readonly reason: TermsReasonCode;
  /** The content hash of the entry that decided, when one did. */
  readonly entryHash?: string;
  readonly registerVersion: string;
}
