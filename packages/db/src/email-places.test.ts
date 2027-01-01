/**
 * T-1014 (T-1013 section 14): every place in the code that reads a person's email address, and what
 * it may do with it. An employer sees one address, chosen by `applicationEmail`; the resume always
 * shows the plain one. A new reader has to be added here, and so has to choose.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..', '..', '..');

/** Reads of `users.email`, of an address of ours, or of the resume header's contact lines. */
const READS =
  /\busers\.email\b|\bu\.email\b|\bemail\b[^;`]*\bFROM users\b|\bmailAddresses\.encAddress\b|\bjobsAddress\(|\bHEADER_INTENTS\b/u;

const PLACES: Readonly<Record<string, string>> = {
  // On a form.
  'packages/db/src/fill-session.ts':
    'form: the value behind account:, mail_address: and jobs_email:',
  'packages/db/src/answer-prep.ts': 'form: picks the reference with replyEmailRef',
  // In a file.
  'packages/db/src/rendered-artifacts.ts': 'resume: the plain address of the answer bank, always',
  // Nowhere an employer sees.
  'packages/core/src/profiles/contact-email.ts': 'defines the tagged address',
  'packages/db/src/outreach-inputs.ts':
    'the sender of a message the person sends from their own mailbox',
  'packages/db/src/employer.ts': 'an employer user, not a candidate',
  'apps/api/src/profiles/service.ts': 'checks a tag against the account address',
  'apps/api/src/auth/workos.ts': 'sign-in',
  'apps/api/src/start/claim-store.ts': 'names the account to its own person on the keep page',
  'apps/workers/src/notify/deliver.ts': 'our own notifications to the person',
  // T-1017 and T-1016: the person's own address of ours (shown to them) and the mailbox a reply goes on to.
  'packages/db/src/mail-addresses.ts': 'shows the person their own address for employers',
  'packages/db/src/mail-forward.ts':
    'the forwarder sends a reply to the person’s own verified mailbox, and nowhere else',
};

const SKIP = new Set([
  'node_modules',
  'dist',
  '.next',
  '__tests__',
  'testing',
  'test',
  'e2e',
  'load',
]);

function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) {
      if (!SKIP.has(e.name)) sources(join(dir, e.name), out);
    } else if (/\.tsx?$/u.test(e.name) && !/\.(test|generated|d)\.tsx?$/u.test(e.name))
      out.push(join(dir, e.name));
  }
  return out;
}

const readers = (): string[] =>
  ['apps', 'packages'].flatMap((top) =>
    readdirSync(join(ROOT, top), { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .flatMap((d) => {
        const src = join(ROOT, top, d.name, 'src');
        try {
          return sources(src);
        } catch {
          return [];
        }
      })
      .filter((f) => READS.test(readFileSync(f, 'utf8')))
      .map((f) => relative(ROOT, f)),
  );

describe('where an email address of a person goes', () => {
  it('T-1014: every reader is on the list with its reason', () => {
    expect(readers().sort()).toEqual(Object.keys(PLACES).sort());
  });

  it('T-1014: the check sees each way of reading one', () => {
    for (const code of [
      'tx.select({ email: users.email })',
      'SELECT u.email AS email',
      'SELECT legal_name, email FROM users WHERE id = $1',
      'select({ enc: mailAddresses.encAddress })',
    ])
      expect(code).toMatch(READS);
  });
});
