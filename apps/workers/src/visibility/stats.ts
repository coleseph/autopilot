/**
 * The 15-minute refresh of the shared card counts (T-975 part 1, docs/design/T-975.md D4). One
 * system transaction in the `visibility_stats` scope calls the SECURITY DEFINER function that
 * recounts the visible cards; the scope reads no candidate row and no card.
 */
import { refreshCardStats, type DataAccess } from '@autopilot/db';
import { currentOrigin } from '@autopilot/observability';

export async function runCardStats(deps: { readonly data: DataAccess }): Promise<number> {
  return deps.data.withSystemTx(
    { scope: 'visibility_stats', reason: 'recount shared candidate cards', trace: currentOrigin() },
    (tx) => refreshCardStats(tx),
  );
}
