/**
 * The support console's side of board confirmation (T-894 D2): the boards nobody confirmed, and the
 * audited staff decisions. All three are `support_board*` SECURITY DEFINER functions (migration
 * 0152) that check the acting administrator themselves.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** A board that is not confirmed (T-894 D2): never who added it and never the typed text. */
interface UnconfirmedBoard {
  readonly boardId: string;
  readonly ats: string;
  readonly slug: string;
  readonly url: string | null;
  /** The board's own company, named from the board (D1). */
  readonly companyName: string | null;
  /** How many people added it. */
  readonly people: number;
  /** Staff withdrew it; the import and the weekly check leave it alone. */
  readonly blocked: boolean;
  /** A staff decision the worker has not applied to the jobs yet. */
  readonly pending: boolean;
  /** When the board was added (T-860: the queue's waiting-since). */
  readonly addedAt: Date;
}

export interface BoardSupportTx {
  /** Admin role only: boards that are not confirmed, staff-blocked ones last. */
  listUnconfirmedBoards(limit: number): Promise<UnconfirmedBoard[]>;
  /**
   * Admin role only (T-894 D2): confirms a board for the given company, or its own when null.
   * Audited `board.confirmed`; 20 decisions an hour. False when the board or company is missing.
   */
  confirmBoard(boardId: string, companyId: string | null, ticketRef: string): Promise<boolean>;
  /**
   * Admin role only: withdraws a board's confirmation at once and blocks the import and the weekly
   * check from confirming it again. Audited `board.unconfirmed`. A worker then moves its jobs.
   */
  unconfirmBoard(boardId: string, ticketRef: string): Promise<boolean>;
}

export function boardSupportTx(tx: Pick<Tx, 'execute'>): BoardSupportTx {
  return {
    async listUnconfirmedBoards(limit) {
      const res = await tx.execute<{
        board_id: string;
        ats: string;
        slug: string;
        url: string | null;
        company_name: string | null;
        people: number;
        blocked: boolean;
        pending: boolean;
        added_at: Date | string;
      }>(sql`select * from support_boards_unconfirmed_aged(${limit}::integer)`);
      return res.rows.map((r) => ({
        boardId: r.board_id,
        ats: r.ats,
        slug: r.slug,
        url: r.url,
        companyName: r.company_name,
        people: r.people,
        blocked: r.blocked,
        pending: r.pending,
        addedAt: new Date(r.added_at),
      }));
    },
    async confirmBoard(boardId, companyId, ticketRef) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select support_board_confirm(${boardId}::uuid, ${companyId}::uuid, ${ticketRef}) as ok`,
      );
      return res.rows[0]?.ok === true;
    },
    async unconfirmBoard(boardId, ticketRef) {
      const res = await tx.execute<{ ok: boolean }>(
        sql`select support_board_unconfirm(${boardId}::uuid, ${ticketRef}) as ok`,
      );
      return res.rows[0]?.ok === true;
    },
  };
}
