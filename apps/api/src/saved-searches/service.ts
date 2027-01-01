import {
  AppError,
  SavedSearchFilters,
  type SavedSearchView,
  type AuditAction,
} from '@autopilot/contracts';
import {
  createSavedSearch,
  deleteSavedSearch,
  listSavedSearches,
  SAVED_SEARCH_LIMIT,
  updateSavedSearch,
  type SavedSearchRow,
  type Tx,
} from '@autopilot/db';
import { writeAudit } from '@autopilot/observability';
import type { UserTx } from '../deps';
import type { SavedSearchService } from './types';

const db = (tx: UserTx): Tx => tx as Tx;

function viewOf(row: SavedSearchRow): SavedSearchView {
  // Stored filters were validated on the way in; a row that no longer parses is a bug, not input.
  const filters = SavedSearchFilters.safeParse(row.filters);
  if (!filters.success) throw new AppError('internal', 'A saved search no longer reads back');
  return {
    id: row.id,
    name: row.name,
    filters: filters.data,
    cadence: row.cadence,
    byEmail: row.byEmail,
    byPush: row.byPush,
    paused: row.paused,
    createdAt: row.createdAt.toISOString(),
  };
}

const notFound = (): AppError => new AppError('not_found', 'No such saved search');

async function audit(tx: UserTx, userId: string, action: AuditAction, id: string): Promise<void> {
  await writeAudit(db(tx), {
    userId,
    actor: `user:${userId}`,
    action,
    target: { type: 'saved_search', id },
    reason: 'user_request',
  });
}

/** Saved searches (T-963). Each change and its audit row commit in the caller's one transaction. */
export function createSavedSearchService(): SavedSearchService {
  return {
    async list(tx, userId) {
      return { items: (await listSavedSearches(db(tx), userId)).map(viewOf) };
    },

    async create(tx, userId, body) {
      const row = await createSavedSearch(db(tx), userId, body);
      if (row === null) {
        throw new AppError('conflict', `At most ${String(SAVED_SEARCH_LIMIT)} saved searches`, [
          { path: 'body', code: 'saved_search_limit' },
        ]);
      }
      await audit(tx, userId, 'saved_search.create', row.id);
      return viewOf(row);
    },

    async patch(tx, userId, id, body) {
      const row = await updateSavedSearch(db(tx), userId, id, body);
      if (row === null) throw notFound();
      await audit(tx, userId, 'saved_search.update', id);
      return viewOf(row);
    },

    async remove(tx, userId, id) {
      const deleted = await deleteSavedSearch(db(tx), userId, id);
      if (!deleted) throw notFound();
      await audit(tx, userId, 'saved_search.delete', id);
      return { deleted: true };
    },
  };
}
