/** T-968 part 4b: seeds and reads of the staff console tests; raw SQL lives in this package. */
import type pg from 'pg';

/** A staff member with one registered security key of the given model. */
export async function seedStaffForTest(
  pool: pg.Pool,
  aaguid: string,
  who: string,
  role: string,
): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    'INSERT INTO staff_users (auth_subject, email, role) VALUES ($1,$2,$3) RETURNING id',
    [`sub-${who}`, `${who}@corp.test`, role],
  );
  const id = rows[0]?.id;
  if (id === undefined) throw new Error('no staff row');
  await pool.query(
    "INSERT INTO staff_security_keys (staff_user_id, credential_id, public_key, aaguid, transports) VALUES ($1,$2,'AQID',$3,ARRAY['usb'])",
    [id, `cred-${who}`, aaguid],
  );
  return id;
}

/** The staff audit rows of one action, oldest first. */
export async function staffAuditsForTest(pool: pg.Pool, action: string) {
  const { rows } = await pool.query<{
    detail: string | null;
    staff_user_id: string;
    trace_id: string;
  }>(
    'SELECT detail, staff_user_id, trace_id FROM staff_audit_events WHERE action = $1 ORDER BY created_at, id',
    [action],
  );
  return rows;
}
