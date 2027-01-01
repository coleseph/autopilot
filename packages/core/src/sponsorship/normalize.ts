/**
 * T-855: one key for an employer's name, so that "Acme, Inc." and "ACME INC" meet and nothing else does.
 * Deterministic and conservative: it only removes what never tells two companies apart (case, accents,
 * punctuation, a leading "the", trailing legal forms). It never guesses a spelling.
 */
const LEGAL_FORMS = new Set([
  'inc',
  'incorporated',
  'llc',
  'llp',
  'lp',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'co',
  'company',
  'plc',
  'pllc',
  'pc',
  'gmbh',
  'ag',
  'sa',
  'na',
  'usa',
  'us',
  'holdings',
]);

/** The key, or null when nothing distinctive is left (a name of fewer than 3 letters after clean-up). */
export function employerKey(name: string): string | null {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(' ')
    .filter((w) => w !== '');
  if (words[0] === 'the') words.shift();
  while (words.length > 1 && LEGAL_FORMS.has(words.at(-1) ?? '')) words.pop();
  const key = words.join(' ');
  return key.replace(/ /g, '').length < 3 ? null : key;
}
