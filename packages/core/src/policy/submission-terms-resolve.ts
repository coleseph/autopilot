/**
 * `resolveSubmissionTerms` (T-953 part 1, design D3): the one function that decides what a site's
 * terms allow. Pure: the register, the confirmations and today's date come in as input.
 *
 * Order, for the system's entry and then for the employer's, if there is one:
 *   1. no entry                                    -> one_click / terms_unread
 *   2. the verdict is manual                       -> manual (checked first: an expired or
 *                                                     unreadable entry never loosens a manual one)
 *   3. today is past rereadBy                      -> one_click / terms_expired
 *   4. the verdict is one_click                    -> one_click / the entry's reason
 *   5. auto_allowed, no live confirmation of the
 *      entry's exact hash                          -> one_click / terms_unconfirmed
 *   6. auto_allowed, a condition fails             -> one_click / terms_condition_failed
 *   7. otherwise                                   -> auto_allowed / terms_allow
 * The answer is the more restrictive of the two (manual < one_click < auto_allowed): an
 * employer's own terms can add a limit and never lift the system's. Input that does not validate,
 * or any thrown error, is one_click / terms_unread, except that a manual entry for the system or
 * employer still gives manual. `auto_allowed` decides nothing but the terms: the lane policy's
 * other rules (approval, bot checks, fit, limits) still apply.
 */
import {
  TermsEntrySchema,
  TermsResolveInputSchema,
  type TermsEntry,
  type TermsMode,
  type TermsResolution,
  type TermsResolveInput,
} from '@autopilot/contracts';
import { TERMS_REGISTER_VERSION, entryContentHash } from './submission-terms.js';

interface Decision {
  mode: TermsMode;
  reason: TermsResolution['reason'];
  entryHash?: string;
}

const UNREAD: Decision = { mode: 'one_click', reason: 'terms_unread' };
const MANUAL: Decision = { mode: 'manual', reason: 'terms_manual_only' };
const RANK: Record<TermsMode, number> = { manual: 0, one_click: 1, auto_allowed: 2 };

function decide(entry: TermsEntry, input: TermsResolveInput, employer: string | null): Decision {
  const entryHash = entryContentHash(entry);
  if (entry.verdict === 'manual') return { mode: 'manual', reason: entry.reason, entryHash };
  if (input.today > entry.rereadBy)
    return { mode: 'one_click', reason: 'terms_expired', entryHash };
  if (entry.verdict === 'one_click') return { mode: 'one_click', reason: entry.reason, entryHash };
  const confirmed = input.confirmations.some(
    (c) =>
      c.system === entry.system &&
      c.employer === employer &&
      c.entryHash === entryHash &&
      c.withdrawnAt === null,
  );
  if (!confirmed) return { mode: 'one_click', reason: 'terms_unconfirmed', entryHash };
  if (entry.conditions.includes('no_candidate_login') && input.candidateLogin) {
    return { mode: 'one_click', reason: 'terms_condition_failed', entryHash };
  }
  return { mode: 'auto_allowed', reason: 'terms_allow', entryHash };
}

/** One field of an untrusted row; null and undefined rows have none, and nothing here throws on them. */
const field = (row: unknown, key: string): unknown =>
  (row as Record<string, unknown> | null | undefined)?.[key];

/** Is this untrusted row the one for a system (and employer board, or none)? */
const isRowFor = (row: unknown, system: unknown, employer: string | null): boolean =>
  field(row, 'system') === system &&
  (employer === null ? field(row, 'employer') === undefined : field(row, 'employer') === employer);

/**
 * The decision for one system's, or one employer board's, entry; null when there is none (an employer
 * with no entry adds no limit). A row that does not parse is one click, or manual if it says so.
 */
function decideFor(
  rows: readonly unknown[],
  input: TermsResolveInput,
  employer: string | null,
): Decision | null {
  const hit = rows.find((r) => isRowFor(r, input.system, employer));
  if (hit === undefined) return null;
  const parsed = TermsEntrySchema.safeParse(hit);
  if (!parsed.success) return field(hit, 'verdict') === 'manual' ? MANUAL : UNREAD;
  return decide(parsed.data, input, employer);
}

const moreRestrictive = (a: Decision, b: Decision): Decision =>
  RANK[b.mode] < RANK[a.mode] ? b : a;

/**
 * When the input as a whole is unusable, a manual entry for the named system or employer must still
 * hold. Reads the raw value defensively; a value that throws on access counts as no manual entry.
 */
function manualFloor(raw: unknown): boolean {
  // A value that is not a list, or a system that is not a string, throws or matches nothing here.
  const rows = field(field(raw, 'register'), 'entries') as unknown[];
  const system = field(raw, 'system');
  const employer = field(raw, 'employer') as string | null;
  const isManual = (e: string | null): boolean =>
    rows.some((r) => isRowFor(r, system, e) && field(r, 'verdict') === 'manual');
  return isManual(null) || isManual(employer);
}

export function resolveSubmissionTerms(raw: unknown): TermsResolution {
  try {
    const input = TermsResolveInputSchema.parse(raw);
    const rows = input.register.entries;
    const system = decideFor(rows, input, null) ?? UNREAD;
    const result = moreRestrictive(system, decideFor(rows, input, input.employer) ?? system);
    return { ...result, registerVersion: input.register.version };
  } catch {
    return unusable(raw);
  }
}

function unusable(raw: unknown): TermsResolution {
  let manual = false;
  try {
    manual = manualFloor(raw);
  } catch {
    // A value that throws when read has no manual entry we can find.
  }
  return { ...(manual ? MANUAL : UNREAD), registerVersion: TERMS_REGISTER_VERSION };
}
