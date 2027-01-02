/**
 * What each site's terms allow for "we fill, you send" (T-754 D15, docs/design/T-754.md section 5,
 * ADR-0040). This is a verdict of its own: the register of T-953 (submission-terms.ts) is about
 * sending, and nothing in it is ever read as permission to fill. The register that holds these
 * entries and the one function that decides are in packages/core/src/policy/fill-terms.ts.
 *
 * The reading is ours and is not legal advice. No entry means unread, and unread means not allowed.
 */
import { z } from 'zod';
import { PERSON_SENDS_SYSTEMS, type PersonSendsSystem } from './person-sends';
import { REREAD_MAX_DAYS, daysBetween, hostIsUnder, isBannedTermsHost } from './submission-terms';

export const PersonSendsSystemSchema = z.enum(PERSON_SENDS_SYSTEMS);

/** The registrable domains a system's terms page may be on. A terms URL elsewhere is refused. */
export const FILL_TERMS_HOSTS: Readonly<Record<PersonSendsSystem, readonly string[]>> = {
  smartrecruiters: ['smartrecruiters.com'],
  workable: ['workable.com'],
  paylocity: ['paylocity.com'],
  workday: ['workday.com'],
  taleo: ['taleo.net', 'oracle.com'],
  oracle_recruiting: ['oracle.com'],
  icims: ['icims.com'],
};

/**
 * Systems where only a lawyer's confirmation counts, for any audience (ADR-0040). For the others the
 * owner's confirmation is enough for the owner's own applications, and never for everyone.
 */
export const FILL_COUNSEL_ALWAYS: readonly PersonSendsSystem[] = [
  'workday',
  'taleo',
  'oracle_recruiting',
  'icims',
];

export const FILL_VERDICTS = ['fill_allowed', 'fill_barred'] as const;
export type FillVerdict = (typeof FILL_VERDICTS)[number];

export const FILL_CAPACITIES = ['owner', 'counsel'] as const;
export type FillCapacity = (typeof FILL_CAPACITIES)[number];

/** Who a switch lets fill. `nobody` is the default and the answer to anything unreadable. */
export const FILL_AUDIENCES = ['nobody', 'owner', 'everyone'] as const;
export type FillAudience = (typeof FILL_AUDIENCES)[number];
export const FillAudienceSchema = z.enum(FILL_AUDIENCES);

/** Why filling is or is not allowed by the terms. One sentence each; none quotes a site's terms. */
export const FILL_TERMS_REASON_TEXT = {
  fill_terms_allow: 'This site’s terms allow us to fill the form for you to send.',
  fill_terms_unread: 'We haven’t read this site’s terms for filling yet, so here is a copy sheet.',
  fill_terms_barred: 'This site’s terms don’t allow us to fill its forms, so here is a copy sheet.',
  fill_terms_expired: 'It’s time to re-read this site’s terms, so here is a copy sheet.',
  fill_terms_unconfirmed:
    'Our reading of this site’s terms hasn’t been confirmed yet, so here is a copy sheet.',
  fill_terms_need_counsel:
    'This site’s terms need a lawyer’s reading before we fill its forms, so here is a copy sheet.',
} as const;
export type FillTermsReason = keyof typeof FILL_TERMS_REASON_TEXT;
export const FILL_TERMS_REASONS = Object.keys(FILL_TERMS_REASON_TEXT) as readonly FillTermsReason[];

const IsoDate = z.iso.date();

function httpsHost(url: string): string | null {
  const m = /^https:\/\/([^/?#:@\s]+)(?::\d+)?(?:[/?#]|$)/iu.exec(url);
  return m?.[1] === undefined ? null : m[1].toLowerCase();
}

export const FillTermsEntrySchema = z
  .strictObject({
    system: PersonSendsSystemSchema,
    verdict: z.enum(FILL_VERDICTS),
    termsUrl: z.url({ protocol: /^https$/u }).max(300),
    readOn: IsoDate,
    /** `session` means a build session read page extracts; it can never confirm. */
    readBy: z.enum(['session', 'cole', 'counsel']),
    rereadBy: IsoDate,
    /** The least capacity whose confirmation counts for this entry. */
    needs: z.enum(FILL_CAPACITIES),
    /** For reviewers only; never shown to a user and left out of the content hash. */
    notes: z.string().max(500).optional(),
  })
  .superRefine((e, ctx) => {
    const host = httpsHost(e.termsUrl);
    if (host === null) {
      ctx.addIssue({ code: 'custom', path: ['termsUrl'], message: 'must be an https URL' });
    } else if (isBannedTermsHost(host)) {
      ctx.addIssue({ code: 'custom', path: ['termsUrl'], message: 'site is never automated' });
    } else if (!FILL_TERMS_HOSTS[e.system].some((d) => hostIsUnder(host, d))) {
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
        message: `must be 1 to ${String(REREAD_MAX_DAYS)} days after readOn`,
      });
    }
    if (FILL_COUNSEL_ALWAYS.includes(e.system) && e.needs !== 'counsel') {
      ctx.addIssue({ code: 'custom', path: ['needs'], message: `${e.system} needs counsel` });
    }
  });
export type FillTermsEntry = z.infer<typeof FillTermsEntrySchema>;

/**
 * A person's confirmation of one fill entry's exact content. It is a row of the T-953 table whose
 * `subject` is `fill`; a confirmation about sending has subject `send` and never counts here.
 */
export const FillTermsConfirmationSchema = z.strictObject({
  subject: z.literal('fill'),
  system: PersonSendsSystemSchema,
  entryHash: z.string().regex(/^[0-9a-f]{64}$/u),
  capacity: z.enum(FILL_CAPACITIES),
  confirmedBy: z.string().min(1).max(64),
  withdrawnAt: z.iso.datetime().nullable(),
});
export type FillTermsConfirmation = z.infer<typeof FillTermsConfirmationSchema>;

export const FillTermsResolveInputSchema = z.strictObject({
  system: PersonSendsSystemSchema,
  /** Who would be filled for: the owner's own applications, or everyone's. */
  audience: z.enum(['owner', 'everyone']),
  /** Today, as an ISO date; the caller reads the clock, so the function stays pure. */
  today: IsoDate,
  register: z.strictObject({
    version: z.string().regex(/^fill-terms-v[0-9]+$/u),
    entries: z.array(z.unknown()).max(100),
  }),
  /** Rows as stored. One that does not parse as a fill confirmation is ignored. */
  confirmations: z.array(z.unknown()).max(500),
});
export type FillTermsResolveInput = z.infer<typeof FillTermsResolveInputSchema>;

export interface FillTermsResolution {
  readonly allowed: boolean;
  readonly reason: FillTermsReason;
  /** The content hash of the entry that decided, when one did. */
  readonly entryHash?: string;
  readonly registerVersion: string;
}
