/** Bound-parameter array literals for raw `sql` queries. */
import { sql } from 'drizzle-orm';

/** `ARRAY[...]::uuid[]` (or an empty uuid[]) as bound parameters. */
export const uuidArray = (ids: readonly string[]) =>
  ids.length === 0
    ? sql`'{}'::uuid[]`
    : sql`${sql.raw('ARRAY[')}${sql.join(
        ids.map((x) => sql`${x}`),
        sql`, `,
      )}${sql.raw(']::uuid[]')}`;

/** `ARRAY[...]::text[]` (or an empty text[]) as bound parameters. */
export const textArray = (xs: readonly string[]) =>
  xs.length === 0
    ? sql`'{}'::text[]`
    : sql`${sql.raw('ARRAY[')}${sql.join(
        xs.map((x) => sql`${x}`),
        sql`, `,
      )}${sql.raw(']::text[]')}`;
