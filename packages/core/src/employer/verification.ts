/**
 * Who may speak for a company (T-966 part 1, docs/design/T-966.md sections 2 and 3). Pure: the
 * evidence is gathered elsewhere (the verifier worker, part 2) and handed in as booleans and
 * flags, so the rules can be read and tested without a network or a database.
 *
 * Domains passed in are registrable domains in lower case and IDNA A-label form (D1).
 */
import { CONFUSABLES, FREE_MAIL, TOP_EMPLOYERS } from './lists.js';
import { decodeLabel } from './punycode.js';

/** What was proved (D2). Each one is checked on its own and none of them is enough alone. */
export interface ClaimEvidence {
  /** E1: the claimant's provider-verified e-mail is on the claimed domain (or a subdomain). */
  readonly workEmail: boolean;
  /** E2: the claim token was found in the domain's DNS TXT record or well-known file. */
  readonly control: boolean;
  /** E3: a crawled job on a known board names this domain, or a board links to it. */
  readonly business: boolean;
}

/** Reasons to put a person in the loop (D3). A flag never rejects a claim on its own. */
export const CLAIM_FLAGS = [
  'free_mail',
  'look_alike',
  'new_domain',
  'no_business_record',
  'already_claimed',
] as const;
export type ClaimFlag = (typeof CLAIM_FLAGS)[number];

export type ClaimOutcome = 'disputed' | 'pending' | 'review' | 'verified';

export interface ClaimCase {
  readonly evidence: ClaimEvidence;
  readonly flags: readonly ClaimFlag[];
  /** Another organisation already holds a verified claim on this domain (D4). */
  readonly domainVerifiedByOther: boolean;
}

/**
 * The review rules as an ordered list. The first rule that matches decides, so the order is the
 * policy (build condition 1 on #744): a dispute beats everything, waiting for domain control
 * beats review, and only a claim with all three pieces of evidence and no flag is verified.
 */
const RULES: readonly {
  readonly name: ClaimOutcome;
  readonly when: (c: ClaimCase) => boolean;
}[] = [
  { name: 'disputed', when: (c) => c.domainVerifiedByOther },
  { name: 'pending', when: (c) => !c.evidence.control },
  {
    name: 'review',
    when: (c) => c.flags.length > 0 || !c.evidence.workEmail || !c.evidence.business,
  },
  { name: 'verified', when: () => true },
];

export function decideClaim(claim: ClaimCase): ClaimOutcome {
  // The last rule always matches; `review` is the safe answer if the list were ever edited badly.
  return RULES.find((r) => r.when(claim))?.name ?? 'review';
}

/** Free or disposable mail (D3). The domain is the part after the `@`, lower case. */
export function isFreeMailDomain(domain: string): boolean {
  return FREE_MAIL.domains.includes(domain);
}

const MULTI: readonly (readonly [string, string])[] = [
  ['rn', 'm'],
  ['vv', 'w'],
  ['cl', 'd'],
];

/**
 * A skeleton in the sense of Unicode TR39: what a domain label looks like once look-alike
 * characters and sequences are folded together. Two labels with the same skeleton read the same.
 */
export function skeleton(label: string): string {
  let out = '';
  for (const ch of Array.from(label.normalize('NFKC').toLowerCase())) out += CONFUSABLES[ch] ?? ch;
  for (const [from, to] of MULTI) out = out.split(from).join(to);
  return out;
}

/** Damerau-Levenshtein distance (optimal string alignment): inserts, deletes, swaps, replaces. */
export function editDistance(a: string, b: string): number {
  const width = b.length + 1;
  const d = new Array<number>((a.length + 1) * width).fill(0);
  const at = (i: number, j: number): number => d[i * width + j] ?? 0;
  for (let i = 0; i <= a.length; i += 1) d[i * width] = i;
  for (let j = 0; j <= b.length; j += 1) d[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
      let v = Math.min(at(i - 1, j) + 1, at(i, j - 1) + 1, at(i - 1, j - 1) + cost);
      const swapped = a.charAt(i - 1) === b.charAt(j - 2) && a.charAt(i - 2) === b.charAt(j - 1);
      if (i > 1 && j > 1 && swapped) v = Math.min(v, at(i - 2, j - 2) + 1);
      d[i * width + j] = v;
    }
  }
  return at(a.length, b.length);
}

/** The first label of a domain with any punycode decoded, so a skeleton sees the real letters. */
function firstLabel(domain: string): string {
  return decodeLabel(domain.split('.')[0] ?? domain);
}

export interface LookAlikeOptions {
  /** Domains the claim is compared with besides the top list: `companies.domain`. */
  readonly known: readonly string[];
  /** Largest edit distance still counted as near (the design says 2). */
  readonly maxDistance?: number;
}

/**
 * Does this domain imitate a known company's? The label left of the suffix has the same skeleton
 * as a known one, or is within an edit distance of 2 of it, or is a known name with a word added
 * (`acme-careers` for `acme`). The suffix does not matter: `acme.co` imitates `acme.com`. A
 * domain that is exactly a known one is the company itself and not a look-alike (D3, "exact
 * match"); it still needs E1 to E3. Labels under 4 characters are compared by skeleton only,
 * because at distance 2 every short name is near every other one.
 */
export function isLookAlike(domain: string, options: LookAlikeOptions): boolean {
  const max = options.maxDistance ?? 2;
  const known = [...options.known, ...TOP_EMPLOYERS.domains];
  if (known.includes(domain)) return false;
  const mine = firstLabel(domain);
  const mineSkeleton = skeleton(mine);
  return known.some((other) => {
    const label = firstLabel(other);
    if (skeleton(label) === mineSkeleton) return true;
    if (label.length < 4 || mine.length < 4) return false;
    return (
      editDistance(mine, label) <= max || mine.startsWith(`${label}-`) || mine.endsWith(`-${label}`)
    );
  });
}
