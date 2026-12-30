/**
 * The lists the claim review reads (T-966 part 1, docs/design/T-966.md section 3). Each list is
 * checked in with its source and the date it was read, and `lists.test.ts` lints them the way the
 * T-953 terms register is linted: lower-case, A-label domains, sorted, unique, and a re-read date
 * no more than a quarter after the reading.
 *
 * Domains here are registrable domains: lower-cased, IDNA A-labels, no scheme, port or path.
 */

export interface DomainList {
  /** Where the list came from, in words a reviewer can follow. */
  readonly source: string;
  /** ISO date the list was last read against its source. */
  readonly readOn: string;
  /** ISO date by which it must be read again (a quarter, the design says). */
  readonly readAgainBy: string;
  readonly domains: readonly string[];
}

/**
 * Free and disposable mail providers. An address here proves a mailbox, not a company, so it
 * raises the `free_mail` flag (D3). A starter set of the large providers: the quarterly re-read
 * widens it from the maintained open lists named in `source`.
 */
export const FREE_MAIL: DomainList = {
  source:
    'Large free mail providers, from the public lists of free e-mail domains (the quarterly re-read adds the disposable-address list)',
  readOn: '2026-12-26',
  readAgainBy: '2027-03-26',
  domains: [
    'aol.com',
    'fastmail.com',
    'gmail.com',
    'gmx.com',
    'gmx.de',
    'hey.com',
    'hotmail.com',
    'icloud.com',
    'live.com',
    'mac.com',
    'mail.com',
    'mailinator.com',
    'me.com',
    'msn.com',
    'outlook.com',
    'pm.me',
    'proton.me',
    'protonmail.com',
    'qq.com',
    'tutanota.com',
    'yahoo.com',
    'yandex.com',
    'yopmail.com',
    'zoho.com',
  ],
};

/**
 * The most-posted employer domains of our own crawl, which a claim is compared with besides
 * `companies.domain` (D3). Part 2 regenerates this monthly from the crawl; the seed below holds
 * well-known employers so the rule works before the first crawl run.
 */
export const TOP_EMPLOYERS: DomainList = {
  source:
    'Seed of well-known employers; regenerated monthly from the crawl by the verifier (part 2)',
  readOn: '2026-12-26',
  readAgainBy: '2027-01-26',
  domains: [
    'airbnb.com',
    'amazon.com',
    'apple.com',
    'cloudflare.com',
    'databricks.com',
    'datadoghq.com',
    'discord.com',
    'dropbox.com',
    'figma.com',
    'github.com',
    'gitlab.com',
    'google.com',
    'instacart.com',
    'linear.app',
    'meta.com',
    'microsoft.com',
    'netflix.com',
    'notion.so',
    'openai.com',
    'plaid.com',
    'ramp.com',
    'reddit.com',
    'robinhood.com',
    'shopify.com',
    'slack.com',
    'snowflake.com',
    'spotify.com',
    'square.com',
    'stripe.com',
    'twilio.com',
    'uber.com',
    'vercel.com',
  ],
};

/**
 * Characters that look like a Latin letter or digit, each mapped to what it imitates. A subset of
 * the Unicode TR39 confusables data (the skeleton step), covering the Cyrillic, Greek and digit
 * lookalikes that appear in forged company domains. The quarterly re-read adds from the full file.
 */
export const CONFUSABLES: Readonly<Record<string, string>> = {
  // Cyrillic
  а: 'a',
  в: 'b',
  с: 'c',
  е: 'e',
  н: 'h',
  і: 'i',
  ј: 'j',
  к: 'k',
  м: 'm',
  о: 'o',
  р: 'p',
  ѕ: 's',
  т: 't',
  у: 'y',
  х: 'x',
  ԁ: 'd',
  ԛ: 'q',
  ԝ: 'w',
  // Greek
  α: 'a',
  β: 'b',
  ε: 'e',
  ι: 'i',
  κ: 'k',
  ν: 'v',
  ο: 'o',
  ρ: 'p',
  τ: 't',
  υ: 'u',
  χ: 'x',
  // Latin look-alikes outside ASCII
  ı: 'i',
  ɡ: 'g',
  ɩ: 'i',
  ʋ: 'v',
  // Digits and sequences that read as letters
  '0': 'o',
  '1': 'l',
};
