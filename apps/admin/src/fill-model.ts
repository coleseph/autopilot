/**
 * What the /terms page shows for "we fill, you send" (T-754 part 2, docs/design/T-754.md section 5):
 * each entry of the fill register with its hash and the confirmations bound to that exact hash, and
 * the per-system switch. The page only reads switches; no console route changes one.
 */
import type { FillTermsEntry } from '@autopilot/contracts';
import { FILL_TERMS_REGISTER, fillEntryContentHash } from '@autopilot/core';
import type { TermsConfirmationRow } from '@autopilot/db/support';

export interface FillEntryRow {
  readonly entry: FillTermsEntry;
  readonly hash: string;
  /** Confirmations of this exact hash, newest first. */
  readonly confirmations: readonly TermsConfirmationRow[];
  /** True while a confirmation of this hash has not been withdrawn. */
  readonly confirmed: boolean;
}

/** The fill register entry for this system, or undefined. Binds a confirmation to the deployed code. */
export function findFillEntry(
  system: string,
  register: readonly FillTermsEntry[] = FILL_TERMS_REGISTER,
): FillTermsEntry | undefined {
  return register.find((e) => e.system === system);
}

export function fillEntryRows(
  all: readonly TermsConfirmationRow[],
  register: readonly FillTermsEntry[] = FILL_TERMS_REGISTER,
): FillEntryRow[] {
  return register.map((entry) => {
    const hash = fillEntryContentHash(entry);
    // A fill confirmation has no employer; its hash is of a fill entry, which no send entry shares.
    const confirmations = all.filter(
      (c) => c.entryHash === hash && c.system === entry.system && c.employer === null,
    );
    return {
      entry,
      hash,
      confirmations,
      confirmed: confirmations.some((c) => c.withdrawnAt === null),
    };
  });
}
