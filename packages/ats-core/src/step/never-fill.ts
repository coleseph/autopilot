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
];

const CONSENT = [
  /\bi (agree|consent|accept|authori[sz]e|opt in)\b/,
  /\b(agree|consent) to\b/,
  /\bterms (of (use|service)|and conditions)\b/,
  /\bprivacy (policy|notice|statement)\b/,
  /\bdata (processing|protection|retention)\b/,
  /\b(keep|retain|store|save) my (data|details|information|profile|application|resume|cv)\b/,
  /\bfuture (opportunities|openings|roles|positions|vacancies)\b/,
  /\btalent (pool|community|network)\b/,
  /\bjob alerts?\b/,
  /\b(marketing|promotional) (emails?|messages?|communications?)\b/,
  /\b(sms|text messages?|whatsapp)\b/,
  /\bsubscribe\b/,
  /\bnewsletter\b/,
  /\bbackground check\b/,
  /\bgdpr\b/,
];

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

/** The never-fill class of a field, or null when it may be considered for filling. */
export function neverFillClass(words: FieldWords): NeverFill | null {
  const text = `${normal(words.label)} | ${normal(words.groupLabel)}`;
  for (const [cls, patterns] of CLASSES) if (patterns.some((p) => p.test(text))) return cls;
  const names = `${(words.name ?? '').toLowerCase()} ${(words.id ?? '').toLowerCase()}`;
  for (const [cls, pattern] of NAME_PARTS) if (pattern.test(names)) return cls;
  return null;
}
