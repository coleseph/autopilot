/**
 * A board the checker accepted enters unconfirmed: its jobs reach nobody (T-894 D2). This step asks
 * the one shared check, `checkDomainLink`, whether a registry company's own front page links to the
 * board, and only then makes the board that company's. The source finder has no check of its own:
 * a matching name, a matching slug or the jobs of a retired board never give a board a company.
 * Network work happens outside any transaction.
 */
import {
  registryCompaniesNamed,
  setBoardConfirmation,
  type DataAccess,
  type Tx,
} from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';
import { checkDomainLink, type DomainLinkDeps } from '@autopilot/sources';

export type ConfirmOutcome = 'confirmed' | 'not_confirmed' | 'staff_decides' | 'blocked';

const squash = (s: string): string =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');

function sys<T>(data: DataAccess, reason: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return data.withSystemTx({ scope: 'discovery', reason, trace: currentOrigin() }, fn);
}

export async function confirmAcceptedBoard(
  deps: DomainLinkDeps & { readonly data: DataAccess },
  board: { readonly id: string; readonly ats: string; readonly slug: string },
): Promise<ConfirmOutcome> {
  const companies = await sys(deps.data, 'read companies a new board may belong to', (tx) =>
    registryCompaniesNamed(tx, [squash(board.slug)]),
  );
  if (companies.length === 0) return 'not_confirmed';
  const result = await checkDomainLink(
    { fetcher: deps.fetcher, robots: deps.robots },
    { board: { ats: board.ats, slug: board.slug }, companies },
  );
  if (result.kind !== 'confirmed') return result.kind;
  const done = await sys(deps.data, 'confirm a board by its company front page', (tx) =>
    setBoardConfirmation(tx, board.id, 'domain_link', result.companyId),
  );
  return done === 'confirmed' ? 'confirmed' : 'blocked';
}
