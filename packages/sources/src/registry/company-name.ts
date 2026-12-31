/**
 * T-894 D1: the name of a company comes from the board, never from a user. The first of: the name
 * the hiring system states for the board; the slug, exactly as written (no capitals added); the
 * host for a `jsonld` board, whose slug is the host. The text is untrusted page text (T-961 D10),
 * so it is cleaned here, once, before it is stored.
 */

const MAX_NAME = 200;
// Control characters and text-direction marks (embeddings, overrides, isolates, marks).
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

function clean(text: string): string {
  return text
    .normalize('NFKC')
    .replace(HIDDEN, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, MAX_NAME);
}

export function boardCompanyName(board: {
  readonly stated?: string | null | undefined;
  readonly slug: string;
}): string {
  const stated = board.stated === undefined || board.stated === null ? '' : clean(board.stated);
  return stated !== '' ? stated : clean(board.slug);
}
