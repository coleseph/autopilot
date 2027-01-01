/**
 * The test message of a set-up (T-1017, docs/plan/08 AC 3). It goes to the person's +jobs address through the
 * notification path. Its subject holds a one-time mark; we keep only the mark's hash, so a copy that comes back
 * through the person's rule shows the rule works, and nothing in the store can make a mark.
 */
import { createHash, randomUUID } from 'node:crypto';

const PREFIX = 'Autopilot test message ';
const MARK = /\bat-([0-9a-f]{32})\b/u;

/** A new test: a random id, whose 32 hex digits are the mark (122 random bits). */
export const newTestId = (): string => randomUUID();

/** The mark of a test id. */
export const testMarkOfId = (testId: string): string => testId.replaceAll('-', '');

/** A new mark. */
export const newTestMark = (): string => testMarkOfId(newTestId());

/** The subject of the test message. */
export const testSubject = (mark: string): string => `${PREFIX}at-${mark}`;

/** The mark in a subject, or null. Anything around it is ignored. */
export function testMarkOf(subject: string): string | null {
  if (!subject.startsWith(PREFIX)) return null;
  return MARK.exec(subject.slice(PREFIX.length, PREFIX.length + 64))?.[1] ?? null;
}

/** What the database keeps. */
export const testMarkHash = (mark: string): string =>
  createHash('sha256').update(`job-mail:v1:test:${mark}`).digest('hex');
