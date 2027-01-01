/**
 * T-971 (checker) meets T-894 D2: which registry companies may a board the checker accepted belong
 * to. Only a company the import wrote, with a domain and a confirmed board of its own, is offered;
 * a company a person added never is. The names only choose who is tried: the link on the company's
 * own front page decides (`checkDomainLink`). Call inside withSystemTx(scope 'discovery').
 */
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

const MAX_NAMED_COMPANIES = 10;

export interface NamedRegistryCompany {
  readonly id: string;
  readonly domain: string;
  readonly normalizedName: string;
}

/** `squashed`: names in lower case with only letters and digits, as the domain check compares them. */
export async function registryCompaniesNamed(
  tx: Tx,
  squashed: readonly string[],
): Promise<NamedRegistryCompany[]> {
  const names = [...new Set(squashed.filter((n) => n !== ''))];
  if (names.length === 0) return [];
  const list = sql.join(
    names.map((n) => sql`${n}`),
    sql`, `,
  );
  const r = await tx.execute<{ id: string; domain: string; normalized_name: string }>(sql`
    SELECT c.id, c.domain, c.normalized_name
      FROM companies c
     WHERE c.added_by_user_id IS NULL
       AND c.domain IS NOT NULL AND c.domain <> ''
       AND regexp_replace(lower(c.normalized_name), '[^[:alnum:]]', '', 'g') IN (${list})
       AND EXISTS (SELECT 1 FROM company_boards b
                    WHERE b.company_id = c.id AND b.confirmed_via IS NOT NULL)
     ORDER BY c.id LIMIT ${MAX_NAMED_COMPANIES}`);
  return r.rows.map((x) => ({ id: x.id, domain: x.domain, normalizedName: x.normalized_name }));
}
