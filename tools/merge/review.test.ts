/** T-809: reading the watchdog's verdict and the PR's reason. */
import { describe, expect, it } from 'vitest';
import { approvalFor, parseVerdict, testChangesReason, verdictsIn } from './review.ts';

const OK = 'Watchdog Opus review: APPROVED (T-809, at 92f5169e)\n\nTest changes: approved';
const at = (body: string, n: number, association = 'OWNER') => ({
  body,
  at: `2026-12-24T10:0${n}:00Z`,
  association,
});

describe('parseVerdict', () => {
  it('reads the forms the watchdog writes', () => {
    expect(parseVerdict(OK)).toEqual({ approved: true, sha: '92f5169e', testChanges: true });
    expect(parseVerdict('**Watchdog Opus carrier review: APPROVED at 92f5169e**')).toEqual({
      approved: true,
      sha: '92f5169e',
      testChanges: false,
    });
    expect(parseVerdict('Watchdog Opus review: changes requested at 92f5169e')?.approved).toBe(
      false,
    );
  });
  it('reads re-reviews and re-checks', () => {
    for (const kind of ['re-review', 'carrier re-review', 're-check'])
      expect(parseVerdict(`**Watchdog Opus ${kind}: APPROVED** at 47a6f583.`)).toMatchObject({
        approved: true,
        sha: '47a6f583',
      });
    expect(
      parseVerdict('**Watchdog Opus re-review: changes requested** at a1f28e80.')?.approved,
    ).toBe(false);
  });
  it('takes a qualified approval as not approved', () => {
    for (const v of [
      'code APPROVED at 04ca8e2a, number not yet.',
      'APPROVED in substance** at bbac6051.',
      'APPROVED, with a merge-order condition, at bbac6051',
      'one fix requested, the rest approved',
      'approved, but it needs a rebase. At bbac6051',
    ])
      expect(parseVerdict(`**Watchdog Opus re-review: ${v}`)?.approved).toBe(false);
  });
  it('ignores other comments and a quoted verdict further down', () => {
    expect(parseVerdict('Thanks!\nWatchdog Opus review: APPROVED at 92f5169e')).toBeUndefined();
    expect(parseVerdict('Waiting for the Watchdog Opus review: APPROVED')).toBeUndefined();
  });
});

describe('approvalFor', () => {
  const all = (...bodies: string[]) => verdictsIn(bodies.map((b, i) => at(b, i)));
  const same = (): boolean => true;

  it('accepts an approval of the same change', () => {
    expect(approvalFor(all(OK), (s) => s === '92f5169e', true)).toEqual({ ok: true });
  });
  it('refuses no review, an edited change, a lost commit and a missing test-changes line', () => {
    expect(approvalFor([], same, false).ok).toBe(false);
    expect(approvalFor(all(OK), () => false, false).ok).toBe(false);
    const lost = (): boolean => {
      throw new Error('bad object');
    };
    expect(approvalFor(all(OK), lost, false).ok).toBe(false);
    const plain = all('Watchdog Opus review: APPROVED at 92f5169e');
    expect(approvalFor(plain, same, true).ok).toBe(false);
    expect(approvalFor(plain, same, false).ok).toBe(true);
  });
  it('lets a later request for changes cancel an approval, and a new approval lift it', () => {
    const no = 'Watchdog Opus review: changes requested at 92f5169e';
    expect(approvalFor(all(OK, no), same, true).ok).toBe(false);
    expect(approvalFor(all(OK, no, OK), same, true).ok).toBe(true);
    // The earlier "Test changes: approved" does not outlive the request for changes.
    const plain = 'Watchdog Opus review: APPROVED at 92f5169e';
    expect(approvalFor(all(OK, no, plain), same, true).ok).toBe(false);
  });
  it('counts only the owner', () => {
    expect(verdictsIn([at(OK, 1, 'NONE'), at(OK, 2, 'CONTRIBUTOR')])).toEqual([]);
  });
});

describe('testChangesReason', () => {
  it('reads the section and rejects an empty, short or template-only one', () => {
    const why = 'The limit moved to 20, so the 429 test expects the 21st call.';
    expect(testChangesReason(`## Summary\nx\n\n## Test changes\n\n${why}\n\n## Tests\ny`)).toBe(
      why,
    );
    expect(testChangesReason(`## Test changes\r\n${why}`)).toBe(why);
    expect(
      testChangesReason('## Test changes\n<!-- say why each test changed -->\n## Tests\n'),
    ).toBeUndefined();
    expect(testChangesReason('## Test changes\nn/a\n')).toBeUndefined();
    expect(testChangesReason(`## Test changes\n<!-- ${why}`)).toBeUndefined();
    expect(testChangesReason(`## Test changes\n<!-- a -->${why}<!-- b -->`)).toBe(why);
    expect(testChangesReason('no section')).toBeUndefined();
  });
});
