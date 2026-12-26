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

/** The entry (if any) for a system, or for one employer's board on it, from untrusted rows. */
function lookup(
  rows: readonly unknown[],
  system: string,
  employer: string | null,
): { kind: 'none' } | { kind: 'entry'; entry: TermsEntry } | { kind: 'bad'; manual: boolean } {
  const match = (r: unknown): boolean => {
    if (r === null || typeof r !== 'object') return false;
    const o = r as Record<string, unknown>;
    return (
      o.system === system &&
      (employer === null ? o.employer === undefined : o.employer === employer)
    );
  };
  const hit = rows.find(match);
  if (hit === undefined) return { kind: 'none' };
  const parsed = TermsEntrySchema.safeParse(hit);
  if (parsed.success) return { kind: 'entry', entry: parsed.data };
  const verdict = (hit as Record<string, unknown>).verdict;
  return { kind: 'bad', manual: verdict === 'manual' };
}

/** The decision for one entry; null when there is no entry (an employer with none adds no limit). */
function decideFor(
  rows: readonly unknown[],
  input: TermsResolveInput,
  employer: string | null,
): Decision | null {
  const found = lookup(rows, input.system, employer);
  if (found.kind === 'none') return null;
  if (found.kind === 'bad') return found.manual ? MANUAL : UNREAD;
  return decide(found.entry, input, employer);
}

const moreRestrictive = (a: Decision, b: Decision): Decision =>
  RANK[b.mode] < RANK[a.mode] ? b : a;

/**
 * When the input as a whole is unusable, a manual entry for the named system or employer must still
 * hold. Reads the raw value defensively and never throws.
 */
function manualFloor(raw: unknown): boolean {
  try {
    const r = raw as { system?: unknown; employer?: unknown; register?: { entries?: unknown } };
    const rows = r.register?.entries;
    if (!Array.isArray(rows) || typeof r.system !== 'string') return false;
    const employer = typeof r.employer === 'string' ? r.employer : null;
    const isManual = (e: string | null): boolean =>
      (rows as unknown[]).some((row) => {
        const o = row as Record<string, unknown> | null;
        return (
          o !== null &&
          typeof o === 'object' &&
          o.system === r.system &&
          (e === null ? o.employer === undefined : o.employer === e) &&
          o.verdict === 'manual'
        );
      });
    return isManual(null) || (employer !== null && isManual(employer));
  } catch {
    return false;
  }
}

export function resolveSubmissionTerms(raw: unknown): TermsResolution {
  try {
    const parsed = TermsResolveInputSchema.safeParse(raw);
    if (!parsed.success) {
      return { ...(manualFloor(raw) ? MANUAL : UNREAD), registerVersion: TERMS_REGISTER_VERSION };
    }
    const input = parsed.data;
    const rows = input.register.entries;
    const system = decideFor(rows, input, null) ?? UNREAD;
    const employer = input.employer === null ? null : decideFor(rows, input, input.employer);
    const result = employer === null ? system : moreRestrictive(system, employer);
    return { ...result, registerVersion: input.register.version };
  } catch {
    return { ...(manualFloor(raw) ? MANUAL : UNREAD), registerVersion: TERMS_REGISTER_VERSION };
  }
}
