/**
 * The register of what each site's terms allow for "we fill, you send", and the one function that
 * decides (T-754 D15, docs/design/T-754.md section 5, ADR-0040). It sits beside the T-953 register
 * and shares nothing with it but the hashing: a verdict about sending is never a verdict about
 * filling.
 *
 * The register is code, so a change is a reviewed PR. A confirmation is data bound to the entry's
 * content hash; editing an entry changes its hash, so filling stops until it is confirmed again. A
 * build session can edit this file and can not confirm anything.
 *
 * `resolveFillTerms` is pure. For the system's entry:
 *   1. no entry                                        -> not allowed / fill_terms_unread
 *   2. the verdict is fill_barred                      -> not allowed / fill_terms_barred (checked
 *                                                         first: nothing loosens a barred entry)
 *   3. today is past rereadBy                          -> not allowed / fill_terms_expired
 *   4. no live `fill` confirmation of the exact hash   -> not allowed / fill_terms_unconfirmed
 *   5. a live one, but not by the capacity needed      -> not allowed / fill_terms_need_counsel
 *   6. otherwise                                       -> allowed / fill_terms_allow
 * The capacity needed is counsel when the entry says so, when the system is one of
 * FILL_COUNSEL_ALWAYS, or when the audience is everyone; otherwise the owner's is enough. Input
 * that does not validate, or any thrown error, is not allowed; a barred entry for the system is
 * still reported as barred.
 *
 * The reading is ours and is not legal advice.
 */
import {
  FILL_COUNSEL_ALWAYS,
  FillTermsConfirmationSchema,
  FillTermsEntrySchema,
  FillTermsResolveInputSchema,
  type FillTermsEntry,
  type FillTermsReason,
  type FillTermsResolution,
  type FillTermsResolveInput,
} from '@autopilot/contracts';
import { sha256Hex } from './sha256.js';
import { canonicalTermsJson } from './submission-terms.js';

/** Bump with any change to an entry; the lint holds the hashes of every version. */
export const FILL_TERMS_REGISTER_VERSION = 'fill-terms-v1';

/**
 * Empty on purpose. An entry is added for a system only after its look step (design section 9):
 * its terms read for filling, with the URL and the date. Until then every system is unread, and
 * unread is not allowed.
 */
export const FILL_TERMS_REGISTER: readonly FillTermsEntry[] = [];

/**
 * Early saving: a site may store what we type with the employer before the person presses Submit
 * (design section 11, P2). cole answered the card on 2027-01-01 06:47Z: "Yes, but not the sensitive
 * answers". We warn once per site and fill the rest; questions on race, gender, disability, veteran
 * status, criminal record and birth date are never filled on these systems (`PERSON_SENDS_S3_KEYS`
 * stays empty) and are listed as the person's to answer. This is one of the conditions for a switch
 * to leave `nobody`; the terms, the confirmation and the own-account run are the others and stand.
 */
export const FILL_EARLY_SAVING_DECIDED: boolean = true;

/** The hash a confirmation binds to: the entry's canonical JSON, `notes` left out. */
export function fillEntryContentHash(entry: FillTermsEntry): string {
  const content: Record<string, unknown> = { ...entry };
  delete content['notes'];
  return sha256Hex(canonicalTermsJson({ subject: 'fill', ...content }));
}

interface Decision {
  allowed: boolean;
  reason: FillTermsReason;
  entryHash?: string;
}

const no = (reason: FillTermsReason, entryHash?: string): Decision => ({
  allowed: false,
  reason,
  ...(entryHash === undefined ? {} : { entryHash }),
});

const field = (row: unknown, key: string): unknown =>
  (row as Record<string, unknown> | null | undefined)?.[key];

/** For an entry that is not barred: `resolve` has answered for every barred one before this. */
function decide(entry: FillTermsEntry, input: FillTermsResolveInput): Decision {
  const entryHash = fillEntryContentHash(entry);
  if (input.today > entry.rereadBy) return no('fill_terms_expired', entryHash);
  // A confirmation that does not read as one counts for nothing.
  const live = input.confirmations
    .map((c) => FillTermsConfirmationSchema.safeParse(c))
    .filter(
      (p): p is typeof p & { success: true } =>
        p.success &&
        p.data.system === entry.system &&
        p.data.entryHash === entryHash &&
        p.data.withdrawnAt === null,
    );
  if (live.length === 0) return no('fill_terms_unconfirmed', entryHash);
  const counsel =
    entry.needs === 'counsel' ||
    FILL_COUNSEL_ALWAYS.includes(entry.system) ||
    input.audience === 'everyone';
  if (counsel && !live.some((p) => p.data.capacity === 'counsel'))
    return no('fill_terms_need_counsel', entryHash);
  return { allowed: true, reason: 'fill_terms_allow', entryHash };
}

function resolve(input: FillTermsResolveInput): Decision {
  const rows = input.register.entries.filter((r) => field(r, 'system') === input.system);
  // Barred first, also for a row that does not parse and when a system is listed twice.
  if (rows.some((r) => field(r, 'verdict') === 'fill_barred')) {
    const parsed = FillTermsEntrySchema.safeParse(
      rows.find((r) => field(r, 'verdict') === 'fill_barred'),
    );
    return no('fill_terms_barred', parsed.success ? fillEntryContentHash(parsed.data) : undefined);
  }
  // No row is unread, and so is a system listed twice.
  if (rows.length !== 1) return no('fill_terms_unread');
  const parsed = FillTermsEntrySchema.safeParse(rows[0]);
  return parsed.success ? decide(parsed.data, input) : no('fill_terms_unread');
}

/** A barred entry must hold even when the input as a whole is unusable. */
function barredFloor(raw: unknown): boolean {
  const rows = field(field(raw, 'register'), 'entries') as unknown[];
  const system = field(raw, 'system');
  return rows.some((r) => field(r, 'system') === system && field(r, 'verdict') === 'fill_barred');
}

export function resolveFillTerms(raw: unknown): FillTermsResolution {
  try {
    const input = FillTermsResolveInputSchema.parse(raw);
    return { ...resolve(input), registerVersion: input.register.version };
  } catch {
    let barred = false;
    try {
      barred = barredFloor(raw);
    } catch {
      // A value that throws when read has no barred entry we can find.
    }
    return {
      ...no(barred ? 'fill_terms_barred' : 'fill_terms_unread'),
      registerVersion: FILL_TERMS_REGISTER_VERSION,
    };
  }
}
