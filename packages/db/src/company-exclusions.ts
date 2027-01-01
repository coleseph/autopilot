/**
 * T-894 D4: an exclusion is a company the person never wants to hear from, often their own
 * employer, and it is stored as company ids. A board somebody added creates its own company row,
 * so several rows can share one normalized name. Every place that applies an exclusion widens the
 * stored ids to all companies with the same normalized name. This can only hide a job or hold back
 * a send, never show one.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from './tx.js';

/** `ids` and every company row that shares a normalized name with one of them. Sorted. */
export async function widenCompanyIds(tx: Tx, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await tx.execute<{ id: string }>(sql`
    SELECT c2.id FROM companies c1
      JOIN companies c2 ON c2.normalized_name = c1.normalized_name AND c1.normalized_name <> ''
     WHERE c1.id IN (${sql.join(
       ids.map((id) => sql`${id}::uuid`),
       sql`, `,
     )})`);
  return [...new Set([...ids, ...rows.rows.map((r) => r.id)])].sort();
}

/**
 * SQL for "the company `companyId` is excluded by the id list `listSql`", widened by name. The
 * list is an array expression of uuids (a column or a bound array).
 */
export function companyExcludedBy(companyId: SQL, listSql: SQL): SQL {
  return sql`coalesce(${companyId} = ANY (${listSql}) OR EXISTS (
    SELECT 1 FROM companies xc JOIN companies xe ON xe.normalized_name = xc.normalized_name
     WHERE xc.id = ${companyId} AND xc.normalized_name <> '' AND xe.id = ANY (${listSql})), false)`;
}
