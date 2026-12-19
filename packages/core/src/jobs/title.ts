/** Title cleanup (T-306 section 3.1). Pure and table-driven. */

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;

const WORK_MODE =
  /\b(remote|hybrid|on-?site|in[- ]office|work from home|wfh|full[- ]time|part[- ]time|contract|contractor|temporary|temp|permanent|fte|c2h|freelance|internship program)\b/i;

const PLACE_ABBREVIATIONS = new Set([
  'nyc',
  'sf',
  'sfo',
  'la',
  'dc',
  'us',
  'usa',
  'u.s.',
  'uk',
  'eu',
  'emea',
  'apac',
  'latam',
  'amer',
  'na',
  'canada',
  'india',
  'germany',
  'london',
  'new york',
  'san francisco',
  'seattle',
  'austin',
  'boston',
  'chicago',
  'denver',
  'atlanta',
  'remote us',
  'bay area',
  'los angeles',
  'washington dc',
  'toronto',
  'dublin',
  'berlin',
  'paris',
  'singapore',
  'sydney',
  'portland',
  'san diego',
  'san jose',
  'miami',
  'dallas',
  'houston',
  'raleigh',
  'pittsburgh',
]);

const REQ_ID = [
  /\(?\b(?:req(?:uisition)?|job|posting)\.?[ \t]{0,3}(?:id|no\.?|number|#)?[ \t]{0,3}[:#-]?[ \t]{0,3}[A-Za-z]{0,3}-?\d{3,}[A-Za-z0-9-]{0,20}\)?/gi,
  /\b(?:JR|R|REQ|ID)[-_]?\d{3,}\b/g,
  /#\s?\d{3,}\b/g,
  /\b[A-Z]{2,4}-\d{3,}\b/g,
];

const ROLE_NOUN =
  /\b(engineer|developer|manager|scientist|analyst|designer|architect|lead|director|specialist|consultant|recruiter|administrator|writer|researcher|officer|associate|representative|coordinator|accountant|technician|programmer|strategist|marketer|producer|editor|executive|advisor|counsel|attorney|nurse|operator|agent|partner)\b/i;

/** A left side that is only a level word needs its suffix ("Director, Engineering"). */
const BARE_LEVEL = new Set([
  'manager',
  'director',
  'head',
  'vp',
  'vice president',
  'lead',
  'senior manager',
  'senior director',
  'associate director',
  'group manager',
  'chief',
  'president',
  'principal',
  'partner',
  'senior vice president',
  'associate',
  'senior',
  'staff',
  'general manager',
]);

function isNoiseGroup(inner: string): boolean {
  const t = inner.trim().toLowerCase();
  if (t === '') return true;
  if (WORK_MODE.test(t)) return true;
  if (
    PLACE_ABBREVIATIONS.has(t.replace(/^remote\s*[-,]?\s*/, '').trim()) ||
    PLACE_ABBREVIATIONS.has(t)
  )
    return true;
  if (/^[a-z][a-z .'-]+,\s*[a-z]{2}(,?\s*(usa|us|u\.s\.))?$/i.test(t)) return true; // City, ST
  if (
    /^[a-z .'-]+,\s*[a-z .'-]+$/i.test(t) &&
    PLACE_ABBREVIATIONS.has(t.split(',')[0]?.trim() ?? '')
  )
    return true;
  if (/^(us|usa|uk|eu|emea|apac|canada)[- ](remote|hybrid|based)$/i.test(t)) return true;
  if (/^\$?\d[\d,.]*\s?k?\s*[-–]\s*\$?\d[\d,.]*\s?k?$/i.test(t)) return true; // salary range
  if (/^(m\/f\/d|f\/m\/d|m\/w\/d|all genders|f\/m\/x|m\/f|f\/m|d\/f\/m|gn)$/i.test(t)) return true;
  return false;
}

function dropNoiseGroups(s: string): string {
  return s.replace(/[([{]([^()[\]{}]*)[)\]}]/g, (m, inner: string) =>
    isNoiseGroup(inner) ? ' ' : m,
  );
}

function dropLeftover(s: string): string {
  return s
    .replace(/[([{]\s*[)\]}]/g, ' ')
    .replace(/\s+([,;:])/g, '$1')
    .replace(/([!?.,;:*_~=+|/\\-])\1{1,}/g, '$1')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–—|,:;/*]+|[\s\-–—|,:;/*]+$/g, '')
    .trim();
}

function suffixIsDroppable(left: string, right: string): boolean {
  const l = left.trim().toLowerCase();
  const r = right.trim();
  if (l === '' || r === '') return true;
  if (isNoiseGroup(r) || WORK_MODE.test(r)) return true;
  if (BARE_LEVEL.has(l)) return false;
  if (!ROLE_NOUN.test(l)) return false;
  // Do not drop a suffix that is itself a role ("Engineer, Software Development").
  if (/^(senior|staff|principal|lead|junior|jr|sr|i{1,3}|iv|v)\b/i.test(r) && ROLE_NOUN.test(r)) {
    return false;
  }
  return true;
}

/**
 * Cleans a posting title: NFKC, no requisition ids, emoji, bracketed or trailing location and
 * work-mode noise, or team suffixes after a title. Seniority words are kept (see inferSeniority).
 */
export function cleanTitle(raw: string): string {
  let s = raw.slice(0, 300).normalize('NFKC').replace(EMOJI, ' ');
  for (const re of REQ_ID) s = s.replace(re, ' ');
  s = dropNoiseGroups(s);
  s = dropLeftover(s);
  // Trailing "- Remote", "| NYC" and team suffixes, from the right, repeatedly.
  for (let i = 0; i < 3; i += 1) {
    const idx = Math.max(
      s.lastIndexOf(' - '),
      s.lastIndexOf(' – '),
      s.lastIndexOf(' — '),
      s.lastIndexOf('|'),
      s.lastIndexOf(', '),
    );
    if (idx <= 0) break;
    const left = s.slice(0, idx);
    const sepLen = s.startsWith(', ', idx) ? 2 : s[idx] === '|' ? 1 : 3;
    const right = s.slice(idx + sepLen);
    if (!suffixIsDroppable(left, right)) break;
    s = dropLeftover(left);
  }
  return s;
}

const LEVEL_WORDS =
  /\b(senior|sr|junior|jr|staff|principal|lead|intern|internship|co-?op|associate|entry[- ]level|new grad(uate)?|graduate|distinguished|fellow|i{1,3}|iv|v|[1-5])\b/gi;

/** The cleaned title lowercased and stripped of level words, for the catalog search. */
export function titleForCatalog(cleaned: string): string {
  return cleaned
    .toLowerCase()
    .replace(/\b(jr|sr)\./g, '$1')
    .replace(LEVEL_WORDS, ' ')
    .replace(/[(),]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
