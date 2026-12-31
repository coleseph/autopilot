import type {
  SavedSearchCreate,
  SavedSearchList,
  SavedSearchPatch,
  SavedSearchView,
} from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createSavedSearchService. */
export interface SavedSearchService {
  list(tx: UserTx, userId: string): Promise<SavedSearchList>;
  create(tx: UserTx, userId: string, body: SavedSearchCreate): Promise<SavedSearchView>;
  patch(tx: UserTx, userId: string, id: string, body: SavedSearchPatch): Promise<SavedSearchView>;
  remove(tx: UserTx, userId: string, id: string): Promise<{ deleted: boolean }>;
}
