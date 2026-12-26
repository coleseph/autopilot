/**
 * The register of what each application site's terms allow (T-953 part 1, docs/design/T-953.md,
 * ADR-0033, D-25). One entry per hiring system and, optionally, per employer board. It records what
 * was read: the verdict, the reason, the terms URL, when, by whom, and when to read it again.
 *
 * The register is code, so a change is a reviewed PR. A confirmation that someone with authority
 * agrees with an entry is data (part 2) bound to the entry's content hash; editing an entry changes
 * its hash, so the system is one click again until it is confirmed again. A build session can edit
 * this file, and can not confirm anything.
 *
 * The reading is ours and is not legal advice.
 */
import type { TermsEntry } from '@autopilot/contracts';
import { sha256Hex } from './sha256.js';

/** Bump with any change to an entry; the lint holds the hashes of every version (D3). */
export const TERMS_REGISTER_VERSION = 'terms-v1';

const READ_ON = '2026-12-25';
/** 180 days after READ_ON. */
const REREAD_BY = '2027-06-23';

const seed = (
  e: Pick<TermsEntry, 'system' | 'verdict' | 'reason' | 'termsUrl'> & Partial<TermsEntry>,
): TermsEntry => ({
  conditions: [],
  readOn: READ_ON,
  readBy: 'session',
  rereadBy: REREAD_BY,
  ...e,
});

/**
 * The reading of 2026-12-25 (doc 17, "What the terms say"). Every entry is `readBy: session`, so
 * every `auto_allowed` one stays one click until a person confirms it (watchdog ruling 2026-12-25).
 * Systems with no entry are one click ("unread"). Seeding Workday as one click records the reading;
 * the lane policy's own Manual rule for Workday, iCIMS and Taleo (ADR-0003) still applies.
 */
export const TERMS_REGISTER: readonly TermsEntry[] = [
  seed({
    system: 'greenhouse',
    verdict: 'auto_allowed',
    reason: 'terms_allow',
    termsUrl: 'https://my.greenhouse.io/users/agreement',
    conditions: ['no_candidate_login'],
    notes:
      'The MyGreenhouse agreement bans automated means for people using that account; nothing found for applying without one.',
  }),
  seed({
    system: 'lever',
    verdict: 'auto_allowed',
    reason: 'terms_allow',
    termsUrl: 'https://www.lever.co/legal/terms-of-service',
    notes: 'Covers employer customers; no automation clause found.',
  }),
  seed({
    system: 'ashby',
    verdict: 'auto_allowed',
    reason: 'terms_allow',
    termsUrl: 'https://www.ashbyhq.com/terms',
    notes: 'Binds employer customers; no candidate terms found.',
  }),
  seed({
    system: 'smartrecruiters',
    verdict: 'one_click',
    reason: 'terms_need_counsel',
    termsUrl: 'https://www.smartrecruiters.com/legal/terms-of-use/',
    notes: 'Bans automatic access to other users’ data; nothing on sending your own application.',
  }),
  seed({
    system: 'workable',
    verdict: 'one_click',
    reason: 'terms_need_counsel',
    termsUrl: 'https://jobs.workable.com/terms',
    notes: 'Bans putting "any form of software or scripts onto the Website".',
  }),
  seed({
    system: 'workday',
    verdict: 'one_click',
    reason: 'terms_bar_automation',
    termsUrl: 'https://workday.com/en-us/legal/site-terms.html',
    notes:
      'Bans apps that interact with its sites without consent, where they apply; needs an account.',
  }),
];

/** JSON with sorted keys, so the same entry always has the same text. `undefined` is dropped. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const parts = Object.keys(obj)
      .filter((k) => obj[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${parts.join(',')}}`;
  }
  return JSON.stringify(value);
}

/** The hash a confirmation binds to: the entry's canonical JSON, `notes` left out. */
export function entryContentHash(entry: TermsEntry): string {
  const content: Record<string, unknown> = { ...entry };
  delete content.notes;
  return sha256Hex(canonicalJson(content));
}

/** `system` or `system/employer`: how the lint and the snapshot name an entry. */
export const entryKey = (e: Pick<TermsEntry, 'system' | 'employer'>): string =>
  e.employer === undefined ? e.system : `${e.system}/${e.employer}`;
