/**
 * T-957: seeds for tests of the browser route. The one test helper outside the pilot worlds that
 * sets a route's audience in a throwaway database (`send-routes.test.ts` refuses any other).
 */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

export async function setRouteAudience(
  pool: pg.Pool,
  route: 'runner' | 'extension',
  audience: 'everyone' | 'nobody',
  passiveChecks = false,
): Promise<void> {
  await pool.query(
    "UPDATE send_routes SET audience = $2, passive_checks = $3, changed_at = now() WHERE ats = 'greenhouse' AND route = $1",
    [route, audience, passiveChecks],
  );
}

/** A live pairing of the extension for this person. */
export async function pairBrowser(pool: pg.Pool, userId: string): Promise<void> {
  await pool.query(
    `INSERT INTO extension_pairings (user_id, token_hash, pairing_id, audience, expires_at)
     VALUES ($1, $2, gen_random_uuid(), 'extension', now() + interval '1 day')`,
    [userId, `${randomUUID()}${randomUUID()}`.replaceAll('-', '')],
  );
}

/** An attempt the paired browser holds on this application. Returns its id. */
export async function browserAttempt(
  pool: pg.Pool,
  userId: string,
  applicationId: string,
  state: 'bundle_served' | 'permit_issued' = 'bundle_served',
): Promise<string> {
  const id = randomUUID();
  await pool.query(
    `INSERT INTO auto_attempts (id, user_id, application_id, token_hash, target_host, state, expires_at, channel, pairing_id)
     VALUES ($1, $2, $3, $4, 'boards.greenhouse.io', $5, now() + interval '15 minutes', 'extension', gen_random_uuid())`,
    [id, userId, applicationId, `${id}${id}`.replaceAll('-', ''), state],
  );
  return id;
}
