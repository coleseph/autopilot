/**
 * T-894 D3: who sees the jobs of an unconfirmed board. The rule is written here and nowhere else:
 * a job is visible to a person when it has no board, or its board is confirmed (`confirmed_via` is
 * set), or the person added it (a `user_boards` row). `user_boards` is under row security by user,
 * so the helper only works in a transaction that names that user (an app request or a matching
 * step); in the `discovery` scope it sees every row.
 */
import { sql, type SQL } from 'drizzle-orm';

/** `alias` is the jobs alias in the caller's query. */
export function boardVisibleTo(alias: string, userId: string): SQL {
  if (!/^[a-z][a-z0-9_]{0,8}$/.test(alias)) throw new Error('invalid job alias');
  const job = sql.raw(alias);
  return sql`(${job}.board_id IS NULL OR EXISTS (
    SELECT 1 FROM company_boards vb WHERE vb.id = ${job}.board_id
      AND (vb.confirmed_via IS NOT NULL
           OR EXISTS (SELECT 1 FROM user_boards ub WHERE ub.board_id = vb.id AND ub.user_id = ${userId}::uuid))))`;
}

/** True for a job on a board nobody has confirmed: it gets no vector and no search row (D3). */
export function onUnconfirmedBoard(alias: string): SQL {
  if (!/^[a-z][a-z0-9_]{0,8}$/.test(alias)) throw new Error('invalid job alias');
  const job = sql.raw(alias);
  return sql`EXISTS (SELECT 1 FROM company_boards ub0 WHERE ub0.id = ${job}.board_id AND ub0.confirmed_via IS NULL)`;
}
