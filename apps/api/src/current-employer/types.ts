import type { CurrentEmployerBody, CurrentEmployerView } from '@autopilot/contracts';
/** Opaque RLS-scoped transaction handle (deps.UserTx); kept structural to avoid an import cycle with deps.ts. */
type UserTx = object;

/** The seam routes use; tests inject a fake, production uses createCurrentEmployerService. */
export interface CurrentEmployerService {
  view(tx: UserTx, userId: string): Promise<CurrentEmployerView>;
  /** Saves the answers. `stepUp` true is the PUT: it may remove or relax a `never`. On the PATCH that is 409 `needs_step_up_route`. */
  save(
    tx: UserTx,
    userId: string,
    body: CurrentEmployerBody,
    stepUp: boolean,
  ): Promise<CurrentEmployerView>;
}
