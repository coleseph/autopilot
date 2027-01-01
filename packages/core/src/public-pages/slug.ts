/**
 * T-964 D11: the slug of a public page address. Built from the title or company name by one fixed
 * function that keeps only ASCII letters, digits and hyphens, at most 80 characters. A slug is never
 * trusted on the way in: a wrong one is answered with a 301 to the canonical address.
 */
const MAX_SLUG = 80;

export function publicSlug(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/u, '');
  return slug === '' ? 'job' : slug;
}
