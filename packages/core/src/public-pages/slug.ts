/**
 * T-964 D11: the slug of a public page address. Built from the title or company name by one fixed
 * function that keeps only ASCII letters, digits and hyphens, at most 80 characters. A slug is never
 * trusted on the way in: a wrong one is answered with a 301 to the canonical address.
 */
const MAX_SLUG = 80;

/** Cuts hyphens from both ends by index, so no pattern can run long on a string of hyphens. */
function trimHyphens(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === '-') start += 1;
  while (end > start && text[end - 1] === '-') end -= 1;
  return text.slice(start, end);
}

export function publicSlug(text: string): string {
  const slug = trimHyphens(
    trimHyphens(
      text
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/gu, '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/gu, '-'),
    ).slice(0, MAX_SLUG),
  );
  return slug === '' ? 'job' : slug;
}
