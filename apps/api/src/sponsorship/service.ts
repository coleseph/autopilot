import { AppError, type SponsorshipAnswer, type SponsorshipSignal } from '@autopilot/contracts';
import { employerKey, indexEmployers, matchEmployer } from '@autopilot/core';
import { flagWrongMatch, hiddenPairs, signalsByKeys, type SignalRow, type Tx } from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { SponsorshipService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

/** Newest year first. `rows` are all the years of the employers that share the company's key. */
function signalOf(rows: readonly SignalRow[], id: string): SponsorshipSignal | null {
  const mine = rows.filter((r) => r.employerId === id).sort((a, b) => b.year - a.year);
  const first = mine[0];
  if (first === undefined) return null;
  return {
    employerId: id,
    employerName: first.name,
    years: mine.slice(0, 10).map((r) => ({
      year: r.year,
      certified: r.certified,
      kinds: r.kinds.filter((k) => k.count > 0).map((k) => ({ label: k.label, count: k.count })),
      fileName: r.fileName,
      fileUrl: r.fileUrl,
    })),
  };
}

/**
 * T-855: the signal for a company name, or none. The match is exact on the employer's key and shows nothing
 * when two employers share it or the pair was reported (AC 2). The signal is public history; it never ranks
 * the person and never goes to a model.
 */
export function createSponsorshipService(): SponsorshipService {
  return {
    async get(tx, company): Promise<SponsorshipAnswer> {
      const key = employerKey(company);
      if (key === null) return { signal: null };
      const rows = await signalsByKeys(db(tx), [key]);
      const id = matchEmployer(
        indexEmployers(rows.map((r) => ({ id: r.employerId, name: r.name }))),
        company,
        await hiddenPairs(db(tx), [key]),
      );
      return { signal: id === null ? null : signalOf(rows, id) };
    },

    async report(tx, userId, input) {
      const key = employerKey(input.company);
      if (key === null)
        throw new AppError('invalid_request', 'That company name cannot be matched');
      // Only a pair that is really matched can be flagged, so nobody fills the table with made-up ids.
      const rows = await signalsByKeys(db(tx), [key]);
      if (!rows.some((r) => r.employerId === input.employerId))
        throw new AppError('not_found', 'No such employer');
      await flagWrongMatch(db(tx), key, input.employerId);
      await writeAudit(db(tx), {
        userId,
        actor: `user:${userId}`,
        action: 'sponsorship.report',
        target: { type: 'user', id: userId },
        reason: 'user_request',
      });
      return { hidden: true };
    },
  };
}
