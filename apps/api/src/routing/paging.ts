/**
 * Cursor pagination for list routes (T-727, F-23). A list service returns up to `limit + 1` rows
 * starting at `offset`; `toPage` trims the extra row and, when it was there, hands back a cursor.
 * Every list is already scoped to the caller by RLS and ordered by a stable key, so the cursor is
 * only a position: opaque to clients, and a forged or stale one just lands somewhere else in the
 * caller's own rows.
 */
import { AppError, type PageQueryInput } from '@autopilot/contracts';

export interface PageRequest {
  readonly limit: number;
  readonly offset: number;
}

const PREFIX = 'o1:';
const MAX_OFFSET = 100_000;

export function encodeCursor(offset: number): string {
  return Buffer.from(`${PREFIX}${String(offset)}`).toString('base64url');
}

function decodeCursor(cursor: string): number {
  const text = Buffer.from(cursor, 'base64url').toString('utf8');
  const n = text.startsWith(PREFIX) ? text.slice(PREFIX.length) : '';
  if (!/^\d{1,6}$/.test(n) || Number(n) > MAX_OFFSET)
    throw new AppError('invalid_request', 'That page cursor is not valid', [
      { path: 'cursor', code: 'invalid_cursor' },
    ]);
  return Number(n);
}

export function pageRequest(q: PageQueryInput | undefined): PageRequest {
  return {
    limit: q?.limit ?? DEFAULT_PAGE,
    offset: q?.cursor === undefined ? 0 : decodeCursor(q.cursor),
  };
}

export const DEFAULT_PAGE = 50;

export function toPage<T>(
  rows: readonly T[],
  page: PageRequest,
): { items: T[]; nextCursor: string | null } {
  return {
    items: rows.slice(0, page.limit),
    nextCursor: rows.length > page.limit ? encodeCursor(page.offset + page.limit) : null,
  };
}
