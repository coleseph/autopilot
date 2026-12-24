/**
 * Reads the watchdog's verdicts and the PR body (T-809). Every session posts with the same GitHub
 * account, so this proves a verdict was written for this change, not who wrote it.
 */
export interface Comment {
  readonly body: string;
  readonly at: string;
  readonly association: string;
}

export interface Verdict {
  readonly approved: boolean;
  /** The commit the verdict names. */
  readonly sha: string | undefined;
  /** The reviewer looked at the test, limit and gate changes ("Test changes: approved"). */
  readonly testChanges: boolean;
}

const HEADER = /^\W*Watchdog Opus (?:[a-z]+[ -])*(?:review|check):(.*)$/iu;

/** Approved with nothing held back: "in substance", "but" or a condition is not a go-ahead. */
const APPROVED = /^\W*approved\b(?!.*\b(?:in substance|but|conditions?)\b)/iu;

/**
 * The verdict in a comment's first line: "review", "re-review", "carrier review", "re-check". One that
 * is not a plain approval counts as changes requested, so an unusual wording never lets a change in.
 */
export function parseVerdict(body: string): Verdict | undefined {
  const first = body.trimStart().split('\n')[0] ?? '';
  const m = HEADER.exec(first);
  if (m === null) return undefined;
  const verdict = m[1] ?? '';
  return {
    approved: APPROVED.test(verdict),
    sha: /\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/u.exec(verdict)?.[0],
    testChanges: /^\W*Test changes:\s*approved\b/imu.test(body),
  };
}

/** Verdicts by the repository owner's account, oldest first. */
export function verdictsIn(comments: readonly Comment[]): Verdict[] {
  return [...comments]
    .filter((c) => c.association === 'OWNER')
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .flatMap((c) => {
      const v = parseVerdict(c.body);
      return v === undefined ? [] : [v];
    });
}

export type Approval = { readonly ok: true } | { readonly ok: false; readonly why: string };

/**
 * Whether the reviewed change still stands. `sameChange(sha)` says whether the change at that commit
 * equals the one at the head; it may throw when the commit is gone, which counts as different.
 */
export function approvalFor(
  verdicts: readonly Verdict[],
  sameChange: (sha: string) => boolean,
  testChanges: boolean,
): Approval {
  const last = verdicts.at(-1);
  if (last === undefined) return { ok: false, why: 'no watchdog review yet' };
  if (!last.approved) return { ok: false, why: 'the last watchdog review is not a plain approval' };
  const same = (sha: string): boolean => {
    try {
      return sameChange(sha);
    } catch {
      return false;
    }
  };
  // Verdicts before the last "changes requested" no longer count.
  const since = verdicts.slice(verdicts.findLastIndex((v) => !v.approved) + 1);
  const usable = testChanges ? since.filter((v) => v.testChanges) : since;
  if (usable.length === 0)
    return { ok: false, why: 'the watchdog review has no "Test changes: approved" line' };
  if (usable.some((v) => v.sha !== undefined && same(v.sha))) return { ok: true };
  return { ok: false, why: 'the change was edited after the watchdog approved it' };
}

/** `text` without HTML comments. A comment that never closes hides the rest, as it does on GitHub. */
function visible(text: string): string {
  const [first = '', ...rest] = text.split('<!--');
  return (
    first +
    rest
      .map((part) => {
        const end = part.indexOf('-->');
        return end < 0 ? '' : part.slice(end + 3);
      })
      .join('')
  );
}

/** The text under "## Test changes", or undefined when it is missing or only the template's hint. */
export function testChangesReason(body: string): string | undefined {
  const m = /^## Test changes[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/imu.exec(
    body.replace(/\r/gu, ''),
  );
  const text = visible(m?.[1] ?? '').trim();
  return text.length >= 20 ? text : undefined;
}
