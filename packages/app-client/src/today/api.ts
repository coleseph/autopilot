/**
 * The application list Today reads (T-511), paged the way the web pipeline source pages it. Only the
 * fields Today uses are kept. The applications section (T-905, later) owns the full list view.
 */
import { applicationsList, callRoute } from '@autopilot/contracts';
import type { Call } from '../call.js';
import type { Outcome } from '../outcome.js';
import { fail, ok } from '../outcome.js';
import type { TodayApplication } from './view.js';

/** Pages read per request: 10 x 50 applications, as on the web board. */
export const MAX_PAGES = 10;

export async function loadTodayApplications(
  call: Call,
): Promise<Outcome<readonly TodayApplication[]>> {
  const out: TodayApplication[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const page = await call((opts) =>
      callRoute(applicationsList, { query: cursor === undefined ? {} : { cursor } }, opts),
    );
    if (!page.ok) return fail(page.reason);
    out.push(
      ...page.value.items.map((a) => ({
        id: a.id,
        title: a.title,
        company: a.company,
        state: a.state,
        strength: a.strength,
        updatedAt: a.updatedAt,
      })),
    );
    if (page.value.nextCursor === null) break;
    cursor = page.value.nextCursor;
  }
  return ok(out);
}
