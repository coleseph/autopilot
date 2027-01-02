/**
 * The hand-over from T-829 part 2: open `board_proposals` become candidates, so the checker's five
 * steps decide them like anything a finder found, and the outcome is written back on the proposal.
 * Nothing here gives a board a company, whatever the proposal's evidence says.
 */
import {
  dismissBoardProposals,
  openBoardProposals,
  proposeCandidates,
  settleBoardProposals,
  type CandidateProposal,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { boardUrlOf, isSourceSystem, sourceOf } from '@autopilot/sources';

/** Proposals taken in by one checker run; a move search stores a handful a run. */
const BOARD_MOVES_PER_RUN = 20;

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

export async function proposeBoardMoves(data: DataAccess, now?: Date | null): Promise<number> {
  const open = await sys(data, 'read proposed moved boards', (tx) =>
    openBoardProposals(tx, BOARD_MOVES_PER_RUN),
  );
  const proposals: CandidateProposal[] = [];
  const unusable: string[] = [];
  for (const p of open) {
    // The stored system and name only choose an address; `sourceOf` decides whether it is a board.
    const source = isSourceSystem(p.ats) ? sourceOf(boardUrlOf(p.ats, p.slug)) : null;
    if (source?.kind !== 'ats' || source.ats !== p.ats) {
      unusable.push(p.id);
      continue;
    }
    proposals.push({
      key: source.key,
      url: source.url,
      finder: 'board_move',
      companyHint: p.domain ?? undefined,
    });
  }
  if (open.length === 0) return 0;
  return sys(data, 'turn proposed moved boards into candidates', async (tx) => {
    await dismissBoardProposals(tx, unusable);
    return (await proposeCandidates(tx, proposals, now)).proposed;
  });
}

export function settleBoardMoves(
  data: DataAccess,
): Promise<{ readonly accepted: number; readonly dismissed: number }> {
  return sys(data, 'write the checker decisions back on proposed moved boards', (tx) =>
    settleBoardProposals(tx),
  );
}
