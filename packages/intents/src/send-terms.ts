/**
 * What a hiring system's terms allow for one send (T-953), as the lane policy v2 reads it (T-956
 * part 4): the register in code and the live confirmations, read fresh in the caller's transaction
 * and never cached. An error, an unknown system or an unconfirmed reading is one click. No run
 * reaches a form through a sign-in page (the runner aborts there), so `candidateLogin` is false.
 */
import { isFixtureHost } from '@autopilot/ats-core';
import type { TermsVerdict } from '@autopilot/contracts';
import {
  inAppTermsMode,
  resolveSubmissionTerms,
  TERMS_REGISTER,
  TERMS_REGISTER_VERSION,
} from '@autopilot/core';
import { inAppRecipient, listActiveTermsConfirmations, type Tx } from '@autopilot/db';

/** The register's employer key: a board slug in lower case. Any other slug has no entry. */
const EMPLOYER_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/u;

export async function sendTermsFor(
  tx: Tx,
  target: {
    /** The hiring system (`applications.ats`, a board's `ats`). */
    readonly system: string;
    /** The posting's URL, or null when unknown. */
    readonly applyUrl: string | null;
    /** The job's board slug in lower case; null without a board. */
    readonly boardSlug: string | null;
    /** For a job written in the app, whose terms are the ones its employer accepted (T-969 D4). */
    readonly applicationId?: string;
  },
  at: Date,
  opts: {
    /**
     * Loopback fixture targets are accepted (tests and local development only). A fixture is our
     * own test page, not a hiring system with terms, so nothing holds its sends back.
     */
    readonly allowFixtureHosts?: boolean;
  } = {},
): Promise<TermsVerdict> {
  try {
    if (target.system === 'autopilot') {
      const to =
        target.applicationId === undefined ? null : await inAppRecipient(tx, target.applicationId);
      return inAppTermsMode(to?.termsVersion ?? null);
    }
    if (
      opts.allowFixtureHosts === true &&
      target.applyUrl !== null &&
      isFixtureHost(new URL(target.applyUrl))
    )
      return 'auto_allowed';
    const slug = target.boardSlug;
    return resolveSubmissionTerms({
      system: target.system,
      employer: slug !== null && EMPLOYER_KEY.test(slug) ? slug : null,
      candidateLogin: false,
      today: at.toISOString().slice(0, 10),
      register: { version: TERMS_REGISTER_VERSION, entries: TERMS_REGISTER },
      confirmations: await listActiveTermsConfirmations(tx),
    }).mode;
  } catch {
    return 'one_click';
  }
}

/**
 * The same verdict for many jobs in one transaction (the match stage places up to hundreds of
 * jobs in a run): the live confirmations are read once. A failed read makes every job one click.
 */
export async function loadTermsReader(
  tx: Tx,
  at: Date,
): Promise<
  (target: {
    readonly system: string;
    readonly boardSlug: string | null;
    /** For a job written in the app: the terms version its employer accepted. */
    readonly employerTermsVersion?: number | null;
  }) => TermsVerdict
> {
  let confirmations: Awaited<ReturnType<typeof listActiveTermsConfirmations>>;
  try {
    confirmations = await listActiveTermsConfirmations(tx);
  } catch {
    return () => 'one_click';
  }
  const today = at.toISOString().slice(0, 10);
  return (target) => {
    try {
      if (target.system === 'autopilot') return inAppTermsMode(target.employerTermsVersion ?? null);
      const slug = target.boardSlug;
      return resolveSubmissionTerms({
        system: target.system,
        employer: slug !== null && EMPLOYER_KEY.test(slug) ? slug : null,
        candidateLogin: false,
        today,
        register: { version: TERMS_REGISTER_VERSION, entries: TERMS_REGISTER },
        confirmations,
      }).mode;
    } catch {
      return 'one_click';
    }
  };
}
