/**
 * Sponsorship signals (T-855, F-82): the public counts from the Labor Department's disclosure files, and the
 * flags of a wrong company match. Nothing here names a person, ranks a person or goes to a model. Readers run
 * as a person (the catalog is public); the import runs as the worker.
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

const list = (xs: readonly string[]) =>
  sql.join(
    xs.map((x) => sql`${x}`),
    sql`, `,
  );

export interface SignalRow {
  readonly employerId: string;
  readonly employerKey: string;
  readonly name: string;
  readonly year: number;
  readonly certified: number;
  readonly kinds: readonly { group: string; label: string; count: number }[];
  readonly fileName: string;
  readonly fileUrl: string;
}

type Raw = {
  employer_id: string;
  employer_key: string;
  name: string;
  fiscal_year: number;
  certified: number;
  kinds: { group: string; label: string; count: number }[];
  file_name: string;
  file_url: string;
};

const toRow = (r: Raw): SignalRow => ({
  employerId: r.employer_id,
  employerKey: r.employer_key,
  name: r.name,
  year: r.fiscal_year,
  certified: r.certified,
  kinds: r.kinds,
  fileName: r.file_name,
  fileUrl: r.file_url,
});

/** Every employer id that has a signal, by key: what the matcher's index is built from. Newest year first. */
export async function signalsByKeys(tx: Tx, keys: readonly string[]): Promise<SignalRow[]> {
  if (keys.length === 0) return [];
  const res = await tx.execute<Raw>(
    sql`SELECT employer_id, employer_key, name, fiscal_year, certified, kinds, file_name, file_url
          FROM sponsorship_signals WHERE employer_key IN (${list(keys)})
         ORDER BY employer_id, fiscal_year DESC`,
  );
  return res.rows.map(toRow);
}

/** The pairs of company key and employer id that are reported and not kept: their signal shows nothing. */
export async function hiddenPairs(tx: Tx, companyKeys: readonly string[]): Promise<Set<string>> {
  if (companyKeys.length === 0) return new Set();
  const res = await tx.execute<{ company_key: string; employer_id: string }>(
    sql`SELECT company_key, employer_id FROM sponsorship_flags
         WHERE company_key IN (${list(companyKeys)}) AND state IN ('open', 'wrong')`,
  );
  return new Set(res.rows.map((r) => `${r.company_key}|${r.employer_id}`));
}

/** "This company is not this employer." A second report only counts; a kept pair stays shown. */
export async function flagWrongMatch(
  tx: Tx,
  companyKey: string,
  employerId: string,
): Promise<void> {
  await tx.execute(
    sql`INSERT INTO sponsorship_flags (company_key, employer_id) VALUES (${companyKey}, ${employerId})
        ON CONFLICT (company_key, employer_id) DO UPDATE SET reports = sponsorship_flags.reports + 1`,
  );
}

/** The import: one row for each employer and year, replaced when the file is read again. */
export async function importSignals(tx: Tx, rows: readonly SignalRow[]): Promise<void> {
  for (const r of rows)
    await tx.execute(
      sql`INSERT INTO sponsorship_signals
            (employer_id, employer_key, name, fiscal_year, certified, kinds, file_name, file_url)
          VALUES (${r.employerId}, ${r.employerKey}, ${r.name}, ${r.year}, ${r.certified},
                  ${JSON.stringify(r.kinds)}::jsonb, ${r.fileName}, ${r.fileUrl})
          ON CONFLICT (employer_id, fiscal_year) DO UPDATE
            SET name = EXCLUDED.name, certified = EXCLUDED.certified, kinds = EXCLUDED.kinds,
                file_name = EXCLUDED.file_name, file_url = EXCLUDED.file_url`,
    );
}

/** The check of a reported match (worker): `kept` shows the signal again and stays shown; `wrong` keeps it hidden. */
export async function resolveFlag(
  tx: Tx,
  companyKey: string,
  employerId: string,
  state: 'kept' | 'wrong',
): Promise<boolean> {
  const res = await tx.execute(
    sql`UPDATE sponsorship_flags SET state = ${state}
         WHERE company_key = ${companyKey} AND employer_id = ${employerId} AND state = 'open'`,
  );
  return (res.rowCount ?? 0) > 0;
}
