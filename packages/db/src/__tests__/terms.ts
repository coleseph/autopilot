/**
 * Test helper (T-956 part 4): a staff member with the confirmer grant and a security key confirms
 * the register's entry for one hiring system, through the same database functions the admin console
 * calls (T-953). Without a live confirmation every send on that system is one click, so a test that
 * expects an automatic send on a live host calls this first. Test databases only: the staff member
 * exists nowhere else, and no table of confirmations or grants is written directly.
 */
import { entryContentHash, TERMS_REGISTER, TERMS_REGISTER_VERSION } from '@autopilot/core';
import type { Pool } from 'pg';

export async function confirmTermsForTest(
  tdb: { readonly pool: Pool },
  system: 'greenhouse' | 'lever' | 'ashby',
): Promise<void> {
  const entry = TERMS_REGISTER.find((e) => e.system === system && e.employer === undefined);
  if (entry === undefined) throw new Error(`no register entry for ${system}`);
  const staff = await tdb.pool.query<{ id: string }>(
    "INSERT INTO staff_users (auth_subject, email, role) VALUES ($1, $2, 'admin') RETURNING id",
    [`sub-terms-${system}`, `terms-${system}@corp.test`],
  );
  const id = staff.rows[0]?.id;
  await tdb.pool.query(
    "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1, $2, 'pk', '00000000-0000-4000-8000-000000000001', ARRAY['usb'])",
    [id, `cred-terms-${system}`],
  );
  await tdb.pool.query('SELECT staff_terms_grant($1, $1, true)', [id]);
  await tdb.pool.query('SELECT staff_terms_confirm($1, $2, NULL, $3, $4, $5, $6)', [
    id,
    system,
    entryContentHash(entry),
    TERMS_REGISTER_VERSION,
    'owner',
    'test database',
  ]);
}
