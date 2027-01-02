/**
 * T-964 D1: the summary a public page shows for a crawled job. A fixed template over the role's
 * facts, with no model and no sentence of the posting's description: a crawled copy's text is not ours
 * to show until a lawyer says more may be (docs/design/T-964.md open point 8.2).
 *
 * Every input is a fact field (title, company, places, remote type, stated pay, dates). The function
 * takes no description, so it cannot leak one, and the fields are cut to a fixed length so a hostile
 * posting cannot turn a field into prose.
 */
export interface PublicSummaryFacts {
  readonly title: string;
  readonly company: string;
  /** Display names of the places, for example "Austin, Texas". */
  readonly places: readonly string[];
  readonly remoteType: 'onsite' | 'hybrid' | 'remote' | null;
  /** Yearly pay exactly as the posting stated it; null when it stated none. */
  readonly pay: {
    readonly min: number | null;
    readonly max: number | null;
    readonly currency: string;
  } | null;
  readonly firstListedAt: Date;
}

const MAX_FIELD = 120;
const MAX_PLACES = 3;
const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

function clean(text: string): string {
  const oneLine = text
    .replace(/[\u0000-\u001f\u007f]+/gu, ' ') // eslint-disable-line no-control-regex -- strips control characters
    .replace(/\s+/gu, ' ')
    .trim();
  return oneLine.length > MAX_FIELD ? `${oneLine.slice(0, MAX_FIELD - 1).trimEnd()}…` : oneLine;
}

const REMOTE_WORDS: Record<NonNullable<PublicSummaryFacts['remoteType']>, string> = {
  onsite: 'on site',
  hybrid: 'hybrid',
  remote: 'remote',
};

function money(n: number, currency: string): string {
  const grouped = Math.round(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/gu, ',');
  return currency === 'USD' ? `$${grouped}` : `${grouped} ${clean(currency).slice(0, 3)}`;
}

function payPhrase(pay: NonNullable<PublicSummaryFacts['pay']>): string | null {
  const { min, max, currency } = pay;
  if (min !== null && max !== null && min !== max)
    return `${money(min, currency)} to ${money(max, currency)} a year`;
  const one = min ?? max;
  return one === null ? null : `${money(one, currency)} a year`;
}

export function publicSummary(facts: PublicSummaryFacts): string {
  const where = facts.places
    .slice(0, MAX_PLACES)
    .map(clean)
    .filter((p) => p !== '');
  let text = `${clean(facts.company)} is hiring: ${clean(facts.title)}`;
  if (where.length > 0) text += ` in ${where.join('; ')}`;
  if (facts.remoteType !== null) text += `, ${REMOTE_WORDS[facts.remoteType]}`;
  text += '.';
  const pay = facts.pay === null ? null : payPhrase(facts.pay);
  if (pay !== null) text += ` Pay as stated in the posting: ${pay}.`;
  const d = facts.firstListedAt;
  text += ` First listed ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}.`;
  return text;
}
