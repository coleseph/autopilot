/**
 * What is never filled or pressed on a person-sends system (T-754 D9, ADR-0040 limit 4): an ID
 * number, a signature, a certification and a consent. The detector is a closed list of patterns
 * over what the page's author wrote about a field (label, group label, name, id, autocomplete and
 * type). It runs before any mapping and wins over every mapping, so a table that points an answer
 * at such a field still fills nothing.
 *
 * A false hit costs one field the person fills by hand. A miss could put a person's signature or
 * consent on a form, so the patterns are wide on purpose.
 */
export type NeverFill = 'id_number' | 'signature' | 'certification' | 'consent';

export interface FieldWords {
  readonly label: string;
  readonly groupLabel?: string;
  readonly name?: string;
  readonly id?: string;
  readonly autocomplete?: string;
  readonly type?: string;
}

const ID_NUMBER = [
  /\bssn\b/,
  /\bsocial security\b/,
  /\bsocial insurance\b/,
  /\bnational (id|identification|insurance)\b/,
  /\bnational identity\b/,
  /\bpassport\b/,
  /\bdriv(er|ing)'?s? licen[cs]e\b/,
  /\btax(payer)? (id|identification|number)\b/,
  /\b(tin|itin|ein|nino|sin)\b/,
  /\bid(entity)? (card|document) number\b/,
  /\bgovernment[- ]issued\b/,
];

const SIGNATURE = [
  /\bsignature\b/,
  /\be-?sign\b/,
  /\bsign(ed)? (here|below|by)\b/,
  /\btype your (full )?(legal )?name\b/,
  /\bfull legal name to sign\b/,
  /\bdate signed\b/,
  /\bsignature date\b/,
  /\binitials\b/,
  /\btoday'?s date\b/,
];

const CERTIFICATION = [
  /\bi (hereby )?(certify|attest|affirm|declare|acknowledge|confirm|swear|represent|warrant)\b/,
  /\bcertif(y|ication) that\b/,
  /\battestation\b/,
  /\bunder penalty of perjury\b/,
  /\b(true|accurate) and (complete|correct|accurate)\b/,
  /\b(no|without|did not use|have not used) (ai|artificial intelligence|automated tool)/,
  /\b(ai|artificial intelligence|chatgpt|automated tools?) (was|were|has been|have been) used\b/,
  /\bi understand that\b/,
  // Asked of the person, not said by them (W2's review of part 1).
  /\backnowledg(e|ement|ment)\b/,
  /\bconfirm (that )?.{0,80}\b(correct|accurate|true|complete)\b/,
];

const CONSENT = [
  /\bi (agree|consent|accept|authori[sz]e|opt in)\b/,
  /\b(agree|consent) to\b/,
  /\bterms (of (use|service)|and conditions)\b/,
  /\bprivacy (policy|notice|statement)\b/,
  /\bdata (processing|protection|retention)\b/,
  /\b(keep|retain|store|save|hold) (my|your) (data|details|information|info|profile|application|resume|cv|records?)\b/,
  /\b(kept|keep|retained?|stored?|held|hold) .{0,40}\bon (file|record)\b/,
  /\b(candidate|applicant|talent) (database|pool|bank)\b/,
  /\b(receive|get|send (me|you)) (our |the |any |future )?(updates?|news|offers|emails?|alerts?|notifications?|communications?)\b/,
  /\bopt[- ]?(in|into|out)\b/,
  /\bauthori[sz]e\b/,
  /\b(give|grant) (us|your|my) (permission|consent)\b/,
  /\bpermission to\b/,
  /\bfuture (opportunities|openings|roles|positions|vacancies)\b/,
  /\btalent (pool|community|network)\b/,
  /\bjob alerts?\b/,
  /\b(marketing|promotional) (emails?|messages?|communications?)\b/,
  /\b(sms|text messages?|whatsapp)\b/,
  /\bsubscribe\b/,
  /\bnewsletter\b/,
  /\bbackground (checks?|screening|investigation|verification)\b/,
  /\bgdpr\b/,
  /\bi have read\b/,
  /\bread and (understood|understand|agree|accept)/,
  /\bby (checking|ticking|selecting|clicking|submitting)\b/,
  /\b(may|can) we contact you\b/,
  /\bcontact (you|me) about\b/,
  /\b(allow|permit) us to\b/,
  /\bdsgvo\b/,
  /\b(ich stimme|einwilligung|datenschutz|j'accepte|acepto|consentement|consentimiento)\b/,
];

/** A label or choice that is only these words is an agreement, whatever it agrees to. */
const BARE_AGREEMENT = /^(yes )?(i )?(accept|agree|consent|acknowledge|confirm)$/;

const NAME_PARTS: readonly [NeverFill, RegExp][] = [
  ['id_number', /(^|[^a-z])(ssn|passport|nationalid|national_id|taxid|tax_id|driverlicen[cs]e)/],
  ['signature', /(^|[^a-z])(signature|esign|e_sign|initials)/],
  ['certification', /(^|[^a-z])(certif|attest|acknowledg|declaration)/],
  ['consent', /(^|[^a-z])(consent|gdpr|privacy|terms|optin|opt_in|newsletter|subscribe|marketing)/],
];

const CLASSES: readonly [NeverFill, readonly RegExp[]][] = [
  ['id_number', ID_NUMBER],
  ['signature', SIGNATURE],
  ['certification', CERTIFICATION],
  ['consent', CONSENT],
];

const normal = (s: string | undefined): string =>
  (s ?? '')
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[^a-z0-9' -]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Sensitive questions (S3: self-identification, disability, veteran status, criminal history, birth
 * date), told from the field's own words. A hit is filled only when its key is on the one list of
 * D10, whatever table or saved answer points at it; the server refuses the same keys (part 3).
 */
const SENSITIVE = [
  /\b(gender|sex|pronouns?|transgender|non-?binary|sexual orientation|lgbt\w*)\b/,
  /\b(race|racial|ethnic\w*|hispanic|latin[oax]|indigenous|aboriginal)\b/,
  /\b(disabilit\w*|disabled|impairment|accommodations?)\b/,
  /\b(veteran|military (status|service)|armed forces|protected veteran)\b/,
  /\b(criminal|convict\w*|felon\w*|misdemeanou?r|arrest\w*|offen[cs]es?|court record)\b/,
  /\b(date of birth|birth ?date|birthday|dob|year of birth|your age|how old)\b/,
  /\b(marital status|religio\w*|citizenship status|national origin|self-?identif\w*)\b/,
  /\b(eeo|equal (employment )?opportunity|voluntary (self|disclosure))\b/,
];
const SENSITIVE_NAMES =
  /(^|[^a-z])(gender|ethnic|race|disab|veteran|criminal|convict|felony|dob|birth|eeo|selfid|self_id)/;

/** True when the field's own words ask a sensitive question. Choice labels count. */
export function isSensitiveWords(words: FieldWords, choiceLabels: readonly string[] = []): boolean {
  const text = [words.label, words.groupLabel, ...choiceLabels].map(normal).join(' | ');
  if (SENSITIVE.some((p) => p.test(text))) return true;
  return SENSITIVE_NAMES.test(
    `${(words.name ?? '').toLowerCase()} ${(words.id ?? '').toLowerCase()}`,
  );
}

const ENGLISH_WORDS = new Set(
  (
    'a an the of to in on at for from with by about and or if is are was do does did have has will ' +
    'would can could should may what which who when where why how your you we our this that any ' +
    'please not yes no'
  ).split(' '),
);
const FOREIGN_WORDS = new Set(
  (
    'ich sie und der das nicht mit fur von ist ein eine haben wir ihr ihre bitte oder je vous nous ' +
    'les des est et pour avec votre vos une el los las para con que usted su por del een het ik ' +
    'uw og jeg och jag du din avez etes sind'
  ).split(' '),
);

/** True when a text holds a character outside printable ASCII and common typographic marks. */
export function isOutsideEnglishLetters(text: string): boolean {
  return /[^\s!-~\u2018-\u201d\u2013\u2014\u2026]/.test(text);
}

/**
 * Whether a label reads as English. The never-fill and sensitive patterns are English, so a label in
 * another language cannot be screened: on the saved-question way it is the person's (Security's
 * review of part 1). It needs one common English word, no letter outside ASCII and no common word of
 * another language. A short label with none of these is left to the person too.
 */
export function looksEnglish(label: string): boolean {
  if (isOutsideEnglishLetters(label)) return false;
  const tokens = normal(label)
    .split(/[ '-]+/)
    .filter((t) => t !== '');
  if (tokens.some((t) => FOREIGN_WORDS.has(t))) return false;
  return tokens.some((t) => ENGLISH_WORDS.has(t));
}

/**
 * The never-fill class of a field, or null when it may be considered for filling. The labels of its
 * choices are read too: a group called "Almost done" with the choice "I agree to the terms" is a
 * consent.
 */
export function neverFillClass(
  words: FieldWords,
  choiceLabels: readonly string[] = [],
): NeverFill | null {
  const parts = [words.label, words.groupLabel, ...choiceLabels].map(normal);
  const text = parts.join(' | ');
  for (const [cls, patterns] of CLASSES) if (patterns.some((p) => p.test(text))) return cls;
  if (parts.some((part) => BARE_AGREEMENT.test(part))) return 'consent';
  const names = `${(words.name ?? '').toLowerCase()} ${(words.id ?? '').toLowerCase()}`;
  for (const [cls, pattern] of NAME_PARTS) if (pattern.test(names)) return cls;
  return null;
}
