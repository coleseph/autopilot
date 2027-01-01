/**
 * The employer's card search (T-975 part 2, docs/design/T-975.md D7). One call to the audited
 * definer `employer_search_cards`, inside the transaction withEmployerTx opened. The caller and the
 * organisation are the transaction's, never an argument. The key is the 32-byte `visibility-card`
 * subkey the API derives; it makes card ids per-organisation and the daily order unguessable.
 */
import { SearchFilters, SearchResult } from '@autopilot/core';
import { sql } from 'drizzle-orm';
import type { Tx } from './tx.js';

export async function employerSearchCards(
  tx: Tx,
  input: {
    readonly key: Buffer;
    readonly filters: unknown;
    readonly page: number;
    readonly trace: string;
  },
): Promise<SearchResult> {
  const filters = SearchFilters.parse(input.filters);
  const res = await tx.execute<{ result: unknown }>(
    sql`SELECT employer_search_cards(${input.key}, ${JSON.stringify(filters)}::jsonb, ${input.page}, ${input.trace}) AS result`,
  );
  return SearchResult.parse(res.rows[0]?.result);
}
