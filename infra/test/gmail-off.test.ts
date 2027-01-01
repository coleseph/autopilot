import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { gmailMayBeOffered } from '../src/gmail-offer.js';
import { GMAIL_CONTEXT, TEST_CONTEXT } from './helpers.js';

const ctx: Record<string, string> = { ...TEST_CONTEXT, ...GMAIL_CONTEXT };
const status = (v: unknown): string => {
  const p = join(mkdtempSync(join(tmpdir(), 'casa-')), 'status.json');
  writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v));
  return p;
};
const ALL = {
  gmailOffered: true,
  letterOfValidationOn: '2027-02-01',
  restrictedScopeApprovedOn: '2027-02-05',
  addendumAnswerRecordedOn: '2027-02-06',
};

describe('Gmail stays off in prod until Google approves it (T-1018)', () => {
  it('T-1018 AC 1: the committed status keeps Gmail off, so prod refuses Gmail settings', () => {
    expect(gmailMayBeOffered()).toBe(false);
    expect(() => loadConfig('prod', (k) => ctx[k])).toThrow(/Gmail is switched off/u);
  });
  it('T-1018 AC 1: prod without Gmail settings is fine, and dev and staging are not held back', () => {
    expect(loadConfig('prod', (k) => TEST_CONTEXT[k]).services.gmail).toBeUndefined();
    expect(loadConfig('dev', (k) => ctx[k]).services.gmail).toBeDefined();
  });
  it('T-1018 AC 1: it opens only with the flag and all three dated records', () => {
    expect(gmailMayBeOffered(status(ALL))).toBe(true);
    for (const k of Object.keys(ALL))
      expect(gmailMayBeOffered(status({ ...ALL, [k]: k === 'gmailOffered' ? false : null }))).toBe(
        false,
      );
    expect(gmailMayBeOffered(status({ ...ALL, letterOfValidationOn: 'soon' }))).toBe(false);
    expect(gmailMayBeOffered(status('not json'))).toBe(false);
    expect(gmailMayBeOffered(join(tmpdir(), 'no-such-file.json'))).toBe(false);
    expect(
      loadConfig(
        'prod',
        (k) => ctx[k],
        () => gmailMayBeOffered(status(ALL)),
      ).services.gmail,
    ).toBeDefined();
  });
});
