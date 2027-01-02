/** T-968 part 4: seeds and reads of the listing worker's tests; raw SQL lives in this package. */
import { randomUUID } from 'node:crypto';
import type pg from 'pg';

interface JobRow {
  status: string;
  hold_codes: string[];
  hold_findings: { code: string; rule?: string; field?: string }[];
  job_id: string | null;
  revision: number;
  checked_register_version: number | null;
}
interface PublicRow {
  id: string;
  title: string;
  source_tier: string;
  comp_source: string;
  comp_period: string;
  pay_min: string;
  pay_max: string;
  location: string;
  remote_type: string;
  closed_at: Date | null;
  company: string;
  domain: string;
  schema: { ats: string; source: string; fields: { key: string }[] };
}

export interface ListingReads {
  readonly job: (id: string) => Promise<JobRow>;
  readonly publicCopy: (id: string) => Promise<PublicRow | undefined>;
  readonly audits: (id: string) => Promise<string[]>;
}

export async function seedListingPlacesForTest(
  pool: pg.Pool,
  places: readonly { id: string; name: string; region: string; lat: number; lon: number }[],
): Promise<void> {
  for (const p of places)
    await pool.query(
      `INSERT INTO geo_places (id, name, ascii_name, region, country, lat, lon, population)
         VALUES ($1, $2, $2, $3, 'US', $4, $5, 500000)`,
      [p.id, p.name, p.region, p.lat, p.lon],
    );
}

/** Takes the jobs of earlier tests out of the way. */
export async function lapseEmployerOrgsForTest(pool: pg.Pool): Promise<void> {
  await pool.query(`UPDATE employer_orgs SET verification_status = 'lapsed'`);
}

/** A new verified organisation per test: the audit trail is append-only. */
export async function seedListingOrgForTest(pool: pg.Pool, name: string) {
  const who = { org: randomUUID(), user: randomUUID() };
  const domain = `acme-${who.org.slice(0, 8)}.example`;
  await pool.query('INSERT INTO employer_users (id, provider_sub, email) VALUES ($1, $2, $3)', [
    who.user,
    `s${who.user}`,
    `${who.user}@listing.test`,
  ]);
  await pool.query(
    `INSERT INTO employer_orgs (id, name, created_by, verification_status) VALUES ($1, $2, $3, 'verified')`,
    [who.org, name, who.user],
  );
  await pool.query(
    `INSERT INTO employer_memberships (org_id, employer_user_id, role) VALUES ($1, $2, 'owner')`,
    [who.org, who.user],
  );
  await pool.query(
    `INSERT INTO employer_domain_claims (org_id, domain, method, token_hash, status, verified_at, expires_at)
       VALUES ($1, $2, 'dns', sha256($3), 'verified', now(), now() + interval '14 days')`,
    [who.org, domain, Buffer.from(domain)],
  );
  return { ...who, domain };
}

export function listingReadsForTest(pool: pg.Pool): ListingReads {
  return {
    job: async (id) => {
      const r = await pool.query<JobRow>('SELECT * FROM employer_jobs WHERE id = $1', [id]);
      if (r.rows[0] === undefined) throw new Error('no such job');
      return r.rows[0];
    },
    publicCopy: async (id) =>
      (
        await pool.query<PublicRow>(
          `SELECT j.*, c.name AS company, c.domain, f.schema FROM jobs j
             JOIN companies c ON c.id = j.company_id JOIN form_schemas f ON f.id = j.form_schema_id
            WHERE j.external_id = $1`,
          [id],
        )
      ).rows[0],
    audits: async (id) =>
      (
        await pool.query<{ action: string }>(
          `SELECT action FROM employer_audit_events WHERE subject_id = $1 AND employer_user_id IS NULL
            ORDER BY created_at, id`,
          [id],
        )
      ).rows.map((r) => r.action),
  };
}
