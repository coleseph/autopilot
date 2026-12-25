import { describe, expect, it } from 'vitest';
import { RESUME_FILE_ANSWER } from '../testing/answers/review.js';
import { REVIEW_OUTCOME_TEXT, decodeBase64, matchesDigest, refusalText } from './index.js';

const FILE_TEXT = 'fixture pdf resume';

/** A stand-in digest: the API's SHA-256 for the file's own bytes, and zeros for anything else. */
const sha256 = (bytes: Uint8Array) => {
  const same = new TextDecoder().decode(bytes) === FILE_TEXT;
  const hex = same ? RESUME_FILE_ANSWER.sha256 : '00'.repeat(32);
  return Promise.resolve(Uint8Array.from(hex.match(/../gu) ?? [], (h) => parseInt(h, 16)));
};

describe('review copy (T-905)', () => {
  it("words every refusal as web's review page does", () => {
    expect(refusalText({ ok: true })).toBeNull();
    expect(refusalText({ ok: false, kind: 'needs_you_open', items: ['a'] })).toBe(
      'Answer the 1 question marked "Needs you" first.',
    );
    expect(refusalText({ ok: false, kind: 'needs_you_open', items: ['a', 'b'] })).toBe(
      'Answer the 2 questions marked "Needs you" first.',
    );
    expect(
      refusalText({
        ok: false,
        kind: 'edit_refused',
        issues: [{ path: 'sections[0].bullets[0]', code: 'invented_number' }],
      }),
    ).toBe(
      'That edit was not saved. A line must stay backed by your own facts. Problem lines: sections[0].bullets[0] (invented_number)',
    );
    expect(refusalText({ ok: false, kind: 'draft_changed' })).toBe(
      REVIEW_OUTCOME_TEXT.draft_changed,
    );
  });

  it('decodes base64 the way the platform does, and refuses text that is not base64', () => {
    const cases: [string, number[]][] = [
      ['', []],
      ['Zg==', [102]],
      ['Zm8=', [102, 111]],
      ['Zm9v', [102, 111, 111]],
      ['Zm9vYg==', [102, 111, 111, 98]],
      ['/wCA+/8=', [255, 0, 128, 251, 255]],
    ];
    for (const [b64, bytes] of cases) expect(Array.from(decodeBase64(b64) ?? [-1])).toEqual(bytes);
    expect(decodeBase64('abc')).toBeNull();
    expect(decodeBase64('ab=c')).toBeNull();
    expect(decodeBase64('a===')).toBeNull();
  });

  it('accepts a file only when its size and SHA-256 match what the API reported', async () => {
    expect(await matchesDigest(RESUME_FILE_ANSWER, sha256)).toBe(true);
    expect(await matchesDigest({ ...RESUME_FILE_ANSWER, size: 17 }, sha256)).toBe(false);
    // Same size, other bytes: the digest no longer matches.
    expect(
      await matchesDigest(
        { ...RESUME_FILE_ANSWER, contentBase64: 'Zml4dHVyZSBwZGYgcmVzdW1m' },
        sha256,
      ),
    ).toBe(false);
    expect(await matchesDigest({ ...RESUME_FILE_ANSWER, sha256: '0'.repeat(64) }, sha256)).toBe(
      false,
    );
    expect(await matchesDigest({ ...RESUME_FILE_ANSWER, contentBase64: '', size: 0 }, sha256)).toBe(
      false,
    );
    expect(
      await matchesDigest({ ...RESUME_FILE_ANSWER, contentBase64: 'not base64!' }, sha256),
    ).toBe(false);
  });
});
