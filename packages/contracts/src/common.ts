import { z } from 'zod';

/** Request schemas must be strict: unknown keys are rejected (T-108 S2). */
export function strict<T extends z.ZodRawShape>(shape: T) {
  return z.strictObject(shape);
}

/** UUID (v7 in practice); malformed ids are rejected before any ownership lookup. */
export const Id = z.uuid();

export const Cursor = z.string().min(1).max(512);

export function Page<T extends z.ZodType>(item: T) {
  return z.object({ items: z.array(item), nextCursor: Cursor.nullable() });
}

/** `?limit=&cursor=` for list routes: at most 100 rows a page, the cursor comes from the last page (T-727). */
export const PageQuery = strict({
  limit: z.coerce.number().int().min(1).max(100).optional(),
  cursor: Cursor.optional(),
});
export type PageQueryInput = z.infer<typeof PageQuery>;

/** Query array parameter: a single value is accepted as a one-element array; repeats are allowed. */
export function queryArray<T extends z.ZodType>(item: T) {
  return z.preprocess((v) => (v === undefined || Array.isArray(v) ? v : [v]), z.array(item));
}
