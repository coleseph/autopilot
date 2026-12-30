import type { CompanyPageList, CompanyPageRequest } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake. Both run in the caller's user transaction. */
export interface CompanyPagesService {
  list(tx: UserTx): Promise<CompanyPageList>;
  create(
    tx: UserTx,
    userId: string,
    input: { readonly company: string; readonly url: string },
  ): Promise<CompanyPageRequest>;
}
