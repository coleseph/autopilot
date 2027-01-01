/**
 * T-959 part 3 (docs/design/T-959.md D10): `gate.ts routes <export.json>` prints the state of each
 * send route's pilot record from an export of the admin console's Send routes page
 * (`/send-routes.json`). It reads a file and prints; it connects to nothing and changes nothing.
 * The database computes the record (`send_route_record_complete`); this only says what is missing.
 */
import { z } from 'zod';

export const REQUIRED_WATCHED_RUNS = 20;

const RouteSchema = z.object({
  ats: z.string().min(1),
  route: z.string().min(1),
  audience: z.enum(['nobody', 'owner', 'everyone']),
  passiveChecks: z.boolean(),
  closedReason: z.string().nullable(),
  ownerSet: z.boolean(),
  deployedCommit: z.string().nullable(),
  census: z
    .object({ sample: z.number().int().nonnegative(), measuredOn: z.string(), ok: z.boolean() })
    .nullable(),
  runs: z.object({
    counted: z.number().int().nonnegative(),
    ok: z.number().int().nonnegative(),
    passive: z.number().int().nonnegative(),
  }),
  reviewOk: z.boolean(),
  recordComplete: z.boolean(),
  health: z.object({ at: z.string(), decision: z.string() }).nullable(),
  heldSince: z.string().nullable(),
});
export const RoutesExportSchema = z.object({
  exportedAt: z.string(),
  routes: z.array(RouteSchema),
});
export type RouteExport = z.infer<typeof RouteSchema>;

/** What the record still lacks before the route may open to everyone. Empty means complete. */
export function routeGaps(r: RouteExport): string[] {
  const out: string[] = [];
  if (!r.ownerSet) out.push('no pilot owner is set');
  if (r.deployedCommit === null) out.push('no deployed commit is recorded');
  if (r.census === null) out.push('no census');
  else if (!r.census.ok)
    out.push(`census of ${String(r.census.sample)} forms on ${r.census.measuredOn} does not count`);
  if (r.runs.ok < REQUIRED_WATCHED_RUNS || r.runs.counted < REQUIRED_WATCHED_RUNS)
    out.push(
      `watched runs: ${String(r.runs.ok)} ok of the last ${String(r.runs.counted)}, needs ${String(REQUIRED_WATCHED_RUNS)}`,
    );
  if (!r.reviewOk) out.push('no review of the deployed commit after the last watched run');
  return out;
}

/** One line per route, and the problems: a route the export shows open without its record. */
export function describeRoutes(input: unknown): { lines: string[]; problems: string[] } {
  const parsed = RoutesExportSchema.parse(input);
  const lines: string[] = [];
  const problems: string[] = [];
  for (const r of parsed.routes) {
    const name = `${r.ats} ${r.route}`;
    const gaps = routeGaps(r);
    const state =
      r.audience === 'nobody'
        ? `closed${r.closedReason === null ? '' : ` (${r.closedReason})`}`
        : `open to ${r.audience}${r.passiveChecks ? ', passive checks allowed' : ''}`;
    const held = r.heldSince === null ? '' : `; HELD since ${r.heldSince} (no health check)`;
    const record = r.recordComplete
      ? 'record complete'
      : `record not complete: ${gaps.length > 0 ? gaps.join('; ') : 'see the Send routes page'}`;
    lines.push(`${name}: ${state}${held}; ${record}`);
    if (r.audience === 'everyone' && !r.recordComplete)
      problems.push(`${name} is open to everyone without a complete record`);
    if (r.heldSince !== null) problems.push(`${name} is held: the daily health check has stopped`);
  }
  return { lines, problems };
}
