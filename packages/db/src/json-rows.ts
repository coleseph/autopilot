/**
 * T-824: rows for `jsonb_to_recordset`, as one text parameter. Postgres refuses the whole statement
 * when a string holds half of a surrogate pair, which is what a cut inside an emoji leaves behind. A
 * plain text parameter would have carried a replacement character, so this writes the same one.
 */
const HALF = /\p{Surrogate}/gu;

export const jsonRows = (rows: unknown): string =>
  JSON.stringify(rows, (_key, value: unknown) =>
    typeof value === 'string' ? value.replace(HALF, '\u{FFFD}') : value,
  );

/** The first `max` characters, never ending in half of one. */
export function cutText(text: string, max: number): string {
  const cut = text.slice(0, max);
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut;
}
