/**
 * T-959 review condition (watchdog, #757): nobody but a staff session writes pilot evidence or
 * opens a route. No migration, seed, fixture, demo or other code may call the writers. Only the
 * files listed here may name them; a new caller (the admin console) joins the list in review.
 * Migration 0102 may define the writers. Outside the function bodies it only seeds the six routes
 * at `nobody`.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const MIGRATION = 'packages/db/migrations/0107_t959_send_routes.sql';
/** Part 2: the health record, whose definer closes a route (narrow only). */
const HEALTH_MIGRATION = 'packages/db/migrations/0117_t959_route_health.sql';
/** Part 2b: the 48-hour hold and the record's own bound check (redefines two functions). */
const HOLD_MIGRATION = 'packages/db/migrations/0119_t959_route_hold.sql';
/** T-957: the same writers, each reading the attempt's own channel (redefines four functions). */
const CHANNEL_MIGRATION = `packages/db/migrations/${
  // By name: the merge queue numbers a migration anew until it is on main.
  readdirSync(join(ROOT, 'packages/db/migrations')).find((f) =>
    f.endsWith('_t957_extension_sends.sql'),
  ) ?? 'missing'
}`;

/** By name, so a renumbered migration still matches. */
const migration = (name: string) =>
  `packages/db/migrations/${readdirSync(join(ROOT, 'packages/db/migrations')).find((f) => f.endsWith(name)) ?? ''}`;
const IN_APP_MIGRATION = migration('_t969_in_app_copies.sql');
/** T-969 part 3a: one more route, at nobody, and the close also moves its queued sends. */
const IN_APP_ROUTE_MIGRATION = migration('_t969_in_app_route.sql');
const IN_APP_PILOT_MIGRATION = migration('_t969_in_app_pilot.sql');

/** The writers, by their SQL and TypeScript names. */
const WRITERS =
  /\b(app_set_send_route|app_close_send_route|app_set_send_pilot_owner|app_record_pilot_(census|run|review)|app_record_in_app_pilot_run|app_set_deployed_commit|app_set_deploy_env|app_record_route_health|setSendRoute|recordRouteHealth|closeSendRoute|setSendPilotOwner|recordPilot(Census|Run|Review)|recordInAppPilotRun|setDeployedCommit|setDeployEnv)\b|\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?(send_routes|send_pilot_owner|send_pilot_census|send_pilot_runs|send_pilot_reviews|deploy_state|deploy_environment|send_route_health)\b/i;

/** Files that may name a writer: the definitions, the wrappers, the migrate step, their tests. */
const ALLOWED = new Set([
  MIGRATION,
  'packages/db/src/send-routes.ts',
  'packages/db/src/send-routes.int.test.ts',
  'packages/db/src/send-routes.test.ts',
  'packages/db/src/migrate.ts',
  'packages/db/src/send-pilot-runs.int.test.ts',
  'packages/db/src/__tests__/send-pilot-world.ts',
  // T-754 part 3, test databases only: names the pilot owner on the way to a fill switch.
  'packages/db/src/__tests__/fill.ts',
  // The privacy register's notes name the writers; it is data for the generator, not code.
  'docs/security/register/tables/16_send_routes.py',
  // T-959 part 2: the health monitor may close a route, never open one.
  HEALTH_MIGRATION,
  HOLD_MIGRATION,
  CHANNEL_MIGRATION,
  // T-957: sets a route's audience in a test database, for the browser route's tests.
  'packages/db/src/__tests__/extension-seed.ts',
  'packages/db/src/route-health.ts',
  'packages/db/src/route-health.int.test.ts',
  'packages/db/src/route-hold.int.test.ts',
  'packages/db/src/__tests__/route-health-world.ts',
  // T-959 part 3: the one test helper that ages a route for the hold's read views; never opens to everyone.
  'packages/db/src/__tests__/send-route-hold.ts',
  'apps/workers/src/send/route-health.ts',
  'apps/workers/src/send/route-health.int.test.ts',
  'apps/workers/src/send/route-closed.int.test.ts',
  // T-754: the fill switch test sets a pilot owner and a deployed commit, which opening a switch needs.
  'packages/db/src/fill-switches.int.test.ts',
  // T-969: defines and tests the environment record; it writes no pilot row.
  IN_APP_MIGRATION,
  IN_APP_ROUTE_MIGRATION,
  // T-969 part 3e: the recorder of in-app pilot sends, and its test.
  IN_APP_PILOT_MIGRATION,
  'packages/db/src/in-app-pilot.int.test.ts',
  // T-969 part 4: its one use closes the route, to show that a person's own send does not need it.
  'apps/api/src/applications/in-app.int.test.ts',
  'apps/workers/src/in-app/__tests__/in-app-rig.ts',
  'apps/workers/src/in-app/delivery.int.test.ts',
  'packages/db/src/__tests__/in-app-world.ts',
  'packages/db/src/in-app-delivery.int.test.ts',
  'packages/db/src/in-app-recipient.int.test.ts',
  'docs/security/register/tables/21_in_app.py',
]);

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  '.next',
  '.next-e2e-shared',
  'coverage',
  '.git',
  '.turbo',
  'build',
  'android',
  'ios',
]);
const CODE = /\.(ts|tsx|js|mjs|cjs|sql|py|sh|json|ya?ml)$/;

function files(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    // The drizzle snapshot test writes a throwaway copy of the migrations while tests run.
    if (SKIP_DIRS.has(e.name) || e.name.startsWith('.drizzle-probe-')) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) files(full, out);
    else if (CODE.test(e.name)) out.push(relative(ROOT, full));
  }
  return out;
}

/** The migration's statements outside CREATE FUNCTION bodies (`AS $$ ... $$;`). */
function outsideBodies(text: string): string {
  return text
    .replace(/AS \$\$[\s\S]*?\$\$;/g, 'AS <body>;')
    .replace(/DO \$\$[\s\S]*?\$\$;/g, 'DO <block>;')
    .replace(/^CREATE TRIGGER .*$/gm, '')
    .replace(/\bON (DELETE|UPDATE) (no action|cascade|set null|restrict)\b/gi, '')
    .replace(/^\s*--.*$/gm, '');
}

describe('T-959: only a staff session writes the pilot (review condition 2)', () => {
  it('no file outside the allowed list names a writer', () => {
    const offenders = files(ROOT).filter(
      (f) => !ALLOWED.has(f) && WRITERS.test(readFileSync(join(ROOT, f), 'utf8')),
    );
    expect(offenders).toEqual([]);
  });

  it('the migration seeds the routes at nobody and records nothing', () => {
    const top = outsideBodies(readFileSync(join(ROOT, MIGRATION), 'utf8'));
    const dml = top.match(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?\w+"?[^;]*;/gi) ?? [];
    expect(dml).toHaveLength(1);
    expect(dml[0]).toMatch(/^INSERT INTO "send_routes" \("ats", "route"\)/);
    expect(dml[0]).not.toMatch(/owner|everyone|audience|passive/);
    expect(top).not.toMatch(/SELECT\s+app_(set_send|close_send|record_pilot|set_deployed)/i);
  });

  it('the in-app migration adds its one route, at nobody', () => {
    const top = outsideBodies(readFileSync(join(ROOT, IN_APP_ROUTE_MIGRATION), 'utf8'));
    expect(top.match(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?\w+"?[^;]*;/gi)).toEqual([
      `INSERT INTO "send_routes" ("ats", "route") VALUES ('autopilot', 'in_app');`,
    ]);
    expect(top).not.toMatch(/SELECT\s+app_(set_send|close_send|record_pilot|set_deployed)/i);
  });

  it('the health and in-app pilot migrations write nothing outside their function bodies', () => {
    for (const file of [HEALTH_MIGRATION, HOLD_MIGRATION, CHANNEL_MIGRATION, IN_APP_PILOT_MIGRATION]) {
      const top = outsideBodies(readFileSync(join(ROOT, file), 'utf8'));
      expect(
        top.match(/\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?\w+"?[^;]*;/gi) ?? [],
        file,
      ).toEqual([]);
      expect(top, file).not.toMatch(
        /SELECT\s+app_(set_send|close_send|record_pilot|record_in_app|record_route|set_deployed)/i,
      );
    }
  });

  it('the pattern catches a planted seed', () => {
    for (const planted of [
      "SELECT app_set_send_route('greenhouse', 'runner', 'everyone', true, gen_random_uuid(), 't');",
      "INSERT INTO send_pilot_runs (verdict) VALUES ('ok');",
      'await setSendPilotOwner(tx, { userId, actor, traceId });',
      'await recordInAppPilotRun(tx, { applicationId, verdict: null, actor, traceId });',
      'UPDATE "send_routes" SET audience = \'everyone\';',
      "INSERT INTO send_route_health (decision) VALUES ('no_change');",
    ])
      expect(WRITERS.test(planted), planted).toBe(true);
  });
});
