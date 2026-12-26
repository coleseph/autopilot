/**
 * What the /terms page shows for each register entry (T-953 part 2c): the entry, its hash, what the
 * resolver decides for it today, and the confirmations bound to that exact hash. The resolver is the
 * same pure function SubmitGate uses, fed the rows SubmitGate would read.
 */
import { daysBetween, type TermsConfirmation, type TermsEntry } from '@autopilot/contracts';
import {
  TERMS_REGISTER,
  TERMS_REGISTER_VERSION,
  entryContentHash,
  resolveSubmissionTerms,
} from '@autopilot/core';
import type { TermsConfirmationRow } from '@autopilot/db/support';

export interface EntryRow {
  readonly entry: TermsEntry;
  readonly hash: string;
  readonly mode: string;
  readonly reason: string;
  readonly daysToReread: number;
  /** Confirmations of this exact hash, newest first, with whether each counts right now. */
  readonly confirmations: readonly { row: TermsConfirmationRow; counts: boolean }[];
  /** An entry only needs a confirmation to be auto-sent; one click and manual entries never do. */
  readonly needsConfirmation: boolean;
}

const sameEntry = (
  a: { system: string; employer: string | null },
  b: { system: string; employer: string | null },
) => a.system === b.system && a.employer === b.employer;

/** The register entry with this system and employer, or undefined. Used to bind a confirmation to the deployed code. */
export function findEntry(system: string, employer: string | null): TermsEntry | undefined {
  return TERMS_REGISTER.find((e) =>
    sameEntry({ system: e.system, employer: e.employer ?? null }, { system, employer }),
  );
}

export function entryRows(
  today: string,
  effective: readonly TermsConfirmation[],
  all: readonly TermsConfirmationRow[],
): EntryRow[] {
  return TERMS_REGISTER.map((entry) => {
    const hash = entryContentHash(entry);
    const employer = entry.employer ?? null;
    const resolved = resolveSubmissionTerms({
      system: entry.system,
      employer,
      candidateLogin: false,
      today,
      register: { version: TERMS_REGISTER_VERSION, entries: TERMS_REGISTER },
      confirmations: effective,
    });
    const mine = all.filter(
      (c) => c.entryHash === hash && sameEntry(c, { system: entry.system, employer }),
    );
    return {
      entry,
      hash,
      mode: resolved.mode,
      reason: resolved.reason,
      daysToReread: daysBetween(today, entry.rereadBy),
      confirmations: mine.map((row) => ({
        row,
        counts:
          row.withdrawnAt === null &&
          effective.some(
            (c) =>
              c.entryHash === hash &&
              c.confirmedBy === row.confirmedBy &&
              sameEntry(c, { system: entry.system, employer }),
          ),
      })),
      needsConfirmation: entry.verdict === 'auto_allowed',
    };
  });
}
