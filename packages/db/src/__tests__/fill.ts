/**
 * Test helper (T-754 part 3): opens one system's fill switch for one pilot owner in a throwaway
 * test database, through the same database functions staff use (confirm the words, name the pilot
 * owner, record a passed own-account run, open for the owner). Test databases only: production has
 * an empty fill register and every switch at nobody, and nothing outside tests may call this
 * (packages/db/src/fill-switches.test.ts lists the files that may name a writer).
 */
import type { FillTermsEntry } from '@autopilot/contracts';
import { fillEntryContentHash } from '@autopilot/core';
import type { Pool } from 'pg';

/** A W3C-shaped trace id, as the audit table requires. */
const TRACE = '0af7651916cd43dd8448eb211c80319c';

export async function openFillSwitchForOwnerForTest(
  tdb: { readonly pool: Pool },
  input: {
    readonly entry: FillTermsEntry;
    readonly registerVersion: string;
    readonly owner: string;
  },
): Promise<void> {
  const { entry } = input;
  const q = (text: string, args: unknown[]) => tdb.pool.query<{ id: string }>(text, args);
  const staff = (
    await q(
      "INSERT INTO staff_users (auth_subject, email, role) VALUES ($1, $2, 'admin') RETURNING id",
      [`sub-fill-${entry.system}`, `fill-${entry.system}@corp.test`],
    )
  ).rows[0]?.id;
  await q(
    "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1, $2, 'pk', '00000000-0000-4000-8000-000000000001', ARRAY['usb'])",
    [staff, `cred-fill-${entry.system}`],
  );
  await q('SELECT staff_terms_grant($1, $1, true)', [staff]);
  const hash = fillEntryContentHash(entry);
  await q('SELECT staff_fill_terms_confirm($1, $2, $3, $4, $5, $6)', [
    staff,
    entry.system,
    hash,
    input.registerVersion,
    'owner',
    'test database',
  ]);
  // The three ops functions want the ops scope, as a staff ops transaction sets it.
  const client = await tdb.pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.system_scope', 'ops_switch', true)");
    await client.query('SELECT app_set_send_pilot_owner($1, $2, $3)', [input.owner, staff, TRACE]);
    await client.query('SELECT app_record_fill_pilot($1, $2, $3, $4)', [
      entry.system,
      'passed',
      staff,
      TRACE,
    ]);
    await client.query('SELECT app_set_fill_switch($1, $2, $3, $4, $5)', [
      entry.system,
      'owner',
      hash,
      staff,
      TRACE,
    ]);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
