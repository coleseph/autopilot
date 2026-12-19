import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLicences, flatten, licenceOk, type Allowlist } from './licences.ts';

const list = JSON.parse(readFileSync('tools/ci/licence-allowlist.json', 'utf8')) as Allowlist;
const allowed = new Set(list.allowed);
const pkg = (license: string) => [{ name: 'p', version: '1.0.0', license }];

describe('licences', () => {
  it('fails GPL-3.0', () => {
    expect(licenceOk('GPL-3.0', allowed)).toBe(false);
  });
  it('passes MIT OR GPL-3.0', () => {
    expect(licenceOk('MIT OR GPL-3.0', allowed)).toBe(true);
  });
  it('fails MIT AND GPL-3.0', () => {
    expect(licenceOk('MIT AND GPL-3.0', allowed)).toBe(false);
  });
  it('handles parentheses', () => {
    expect(licenceOk('(MIT OR GPL-3.0) AND Apache-2.0', allowed)).toBe(true);
  });
  it('fails UNKNOWN', () => {
    expect(checkLicences(pkg('UNKNOWN'), list)).toHaveLength(1);
  });
  it('passes a live exception and fails an expired one', () => {
    const ex = { package: 'p', version: '1.0.0', licence: 'GPL-3.0', reason: 'r', approvedBy: 'a' };
    const live = { ...list, exceptions: [{ ...ex, expires: '2999-01-01' }] };
    const dead = { ...list, exceptions: [{ ...ex, expires: '2000-01-01' }] };
    expect(checkLicences(pkg('GPL-3.0'), live)).toEqual([]);
    expect(checkLicences(pkg('GPL-3.0'), dead)).toHaveLength(1);
  });
  it('fails the seeded GPL/AGPL fixture and passes the clean one', () => {
    const read = (f: string) =>
      flatten(
        JSON.parse(readFileSync(`tools/ci/fixtures/licences/${f}`, 'utf8')) as Parameters<
          typeof flatten
        >[0],
      );
    expect(checkLicences(read('bad.json'), list)).toHaveLength(2);
    expect(checkLicences(read('good.json'), list)).toEqual([]);
  });
});
