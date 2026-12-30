/**
 * What a posting says about visa sponsorship (T-961 D4), from fixed phrases, sentence by sentence.
 * No model call. An offer counts only in a sentence about visas or people with no negation in it,
 * a refusal always wins, and anything else is `unknown`, so it is never claimed unstated.
 */
export type SponsorshipStatement = 'stated_yes' | 'stated_no' | 'unknown';

const NEGATIVE: readonly RegExp[] = [
  /\b(?:will|can|does|do|would)\s*(?:not|n['’]t)\s+(?:be\s+able\s+to\s+)?(?:provide\s+|offer\s+)?(?:visa\s+|work\s+visa\s+|immigration\s+)?sponsor/i,
  /\b(?:cannot|can['’]t|won['’]t)\s+(?:provide\s+|offer\s+)?(?:visa\s+)?sponsor/i,
  /\bunable\s+to\s+(?:provide\s+|offer\s+)?(?:visa\s+|immigration\s+)?sponsor/i,
  /\bnot\s+(?:currently\s+)?(?:able|eligible|in\s+a\s+position)\s+to\s+(?:provide\s+|offer\s+)?(?:visa\s+)?sponsor/i,
  /\bno\s+(?:visa\s+|work\s+visa\s+|immigration\s+)?sponsorship\b/i,
  /\bsponsorship\s+(?:is\s+)?(?:not\s+(?:available|offered|provided)|unavailable)\b/i,
  /\bwithout\s+(?:the\s+need\s+for\s+)?(?:current\s+or\s+future\s+)?(?:visa\s+)?sponsorship\b/i,
];

const OFFER: readonly RegExp[] = [
  /\b(?:we\s+)?(?:will|can|do)\s+sponsor\b/i,
  /\bsponsorship\s+(?:is\s+)?(?:available|offered|provided)\b/i,
  /\boffers?\s+(?:\w+\s+){0,2}sponsorship\b/i,
];

const VISA = /\b(?:visas?|h-?1b|work\s+permits?|work\s+authori[sz]ation|immigration)\b/i;
/** "We will sponsor the right person" is about people; "sponsor your travel" is not. */
const PERSON =
  /\bsponsor\s+(?:the\s+|a\s+|an\s+)?(?:right\s+|qualified\s+)?(?:person|candidates?)\b/i;
const NEGATION = /\b(?:no|not|never|neither|nor|cannot|unable|without|unless|except)\b|n['’]t\b/i;

/** A single line break ends a sentence only before a capital letter, a digit or a bullet. */
const sentences = (text: string): string[] =>
  text.split(/(?<=[.!?;])\s|\n(?=[^\S\n]*[\p{Lu}\d•*-])|\n[^\S\n]*\n|•/u);
/** Words that make an offer uncertain or narrow. */
const HEDGE =
  /\b(?:if|whether|only|few|rarely|hardly|seldom|may|might|limited|exceptions?|exceptional)\b|\bn\/a\b|\bnot\s+applicable\b/i;

/** A sentence offers sponsorship only if it is about visas or people, negates and hedges nothing. */
function statementOf(sentence: string): SponsorshipStatement {
  const aboutVisas = VISA.test(sentence) || PERSON.test(sentence);
  // "no matter where you are" is an idiom, not a refusal.
  if (NEGATION.test(sentence.replace(/\bno\s+matter\b/gi, ' '))) {
    return aboutVisas && /sponsor/i.test(sentence) ? 'stated_no' : 'unknown';
  }
  if (sentence.trimEnd().endsWith('?') || HEDGE.test(sentence)) return 'unknown';
  return aboutVisas && OFFER.some((r) => r.test(sentence)) ? 'stated_yes' : 'unknown';
}

export function sponsorshipStatement(
  description: string,
  refusesSponsorship: boolean,
): SponsorshipStatement {
  if (refusesSponsorship || NEGATIVE.some((r) => r.test(description))) return 'stated_no';
  const found = sentences(description).map(statementOf);
  if (found.includes('stated_no')) return 'stated_no';
  return found.includes('stated_yes') ? 'stated_yes' : 'unknown';
}
