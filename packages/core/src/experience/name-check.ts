/**
 * Resume name check (docs/design/T-203.md section 5.2, abuse case AB-07). Deterministic and local:
 * the name never goes to a model. A mismatch is flagged to the user, never blocked.
 */

export type NameCheck = 'match' | 'mismatch' | 'not_found';

export interface ResumeName {
  readonly name: string;
  /** `[start, end)` of the name in the normalized text; redaction replaces it with [NAME]. */
  readonly span: readonly [number, number];
}

const SECTION_HEADERS = new Set([
  'resume',
  'curriculum vitae',
  'cv',
  'summary',
  'professional summary',
  'profile',
  'objective',
  'experience',
  'work experience',
  'professional experience',
  'employment history',
  'education',
  'skills',
  'technical skills',
  'projects',
  'contact',
  'certifications',
  'about me',
]);
const NAME_TOKEN = /^\p{Lu}[\p{L}'’.-]*$|^\p{Lu}\.?$/u;
const SEPARATOR = /\s*[|•·,]\s*|\s{2,}/u;

/** The first line among the first 5 non-empty lines that looks like a person's name. */
export function findResumeName(text: string): ResumeName | null {
  let offset = 0;
  let seen = 0;
  for (const line of text.split('\n')) {
    const lineStart = offset;
    offset += line.length + 1;
    if (line.trim() === '') continue;
    seen += 1;
    if (seen > 5) break;
    const segment = line.split(SEPARATOR)[0] ?? '';
    const lead = line.indexOf(segment);
    if (looksLikeName(segment)) {
      return { name: segment, span: [lineStart + lead, lineStart + lead + segment.length] };
    }
  }
  return null;
}

function looksLikeName(segment: string): boolean {
  const s = segment.trim();
  if (s.length === 0 || /\d|@|:/u.test(s)) return false;
  if (SECTION_HEADERS.has(s.toLowerCase())) return false;
  const tokens = s.split(/\s+/u);
  if (tokens.length < 2 || tokens.length > 4) return false;
  // All-caps names are common on resumes; title-case them before the token test.
  return tokens.every((t) =>
    NAME_TOKEN.test(
      t.length > 1 && t === t.toUpperCase() ? t.charAt(0) + t.slice(1).toLowerCase() : t,
    ),
  );
}

/** Case-folded, diacritics stripped, initials dropped: first and last name tokens. */
function nameParts(name: string): { first: string; last: string } | null {
  const tokens = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z\s'-]/gu, ' ')
    .replace(/['-]/gu, '')
    .split(/\s+/u)
    .filter((t) => t.length > 1);
  if (tokens.length < 2) return null;
  return { first: tokens[0] ?? '', last: tokens[tokens.length - 1] ?? '' };
}

/** Same last name, and same first name or one a 3+ letter prefix of the other (Alex / Alexander). */
function sameName(a: string, b: string): boolean {
  const x = nameParts(a);
  const y = nameParts(b);
  if (!x || !y || x.last !== y.last) return false;
  if (x.first === y.first) return true;
  const [short, long] = x.first.length <= y.first.length ? [x.first, y.first] : [y.first, x.first];
  return short.length >= 3 && long.startsWith(short);
}

/**
 * Compares the resume's name with the account's legal and display names. `not_found` when the
 * resume shows no name, or the account has no name to compare with.
 */
export function checkResumeName(
  resume: ResumeName | null,
  account: { legalName: string | null; displayName: string | null },
): NameCheck {
  const known = [account.legalName, account.displayName].filter(
    (n): n is string => n !== null && nameParts(n) !== null,
  );
  if (!resume || known.length === 0) return 'not_found';
  return known.some((n) => sameName(resume.name, n)) ? 'match' : 'mismatch';
}
