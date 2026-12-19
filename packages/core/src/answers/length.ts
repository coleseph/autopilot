/** Length limits for composed text (T-404 section 7). Linear scans only; question text is untrusted. */
import type { FieldShape, LengthLimit } from './types.js';

const CUES = new Set([
  'max',
  'maximum',
  'up',
  'to',
  'or',
  'less',
  'fewer',
  'limit',
  'no',
  'more',
  'than',
  'within',
  'under',
]);
const WORD_UNITS = new Set(['words', 'word']);
const CHAR_UNITS = new Set(['characters', 'character', 'chars', 'char']);

function isLimitNumber(t: string): boolean {
  return t.length >= 2 && t.length <= 4 && /^\d+$/u.test(t);
}

export function parseLengthLimit(
  field: Pick<FieldShape, 'type' | 'maxLength' | 'questionText'>,
): LengthLimit {
  let maxChars = field.maxLength ?? (field.type === 'long_text' ? 1_500 : 250);
  let maxWords: number | undefined;
  const tokens = field.questionText
    .slice(0, 5_000)
    .toLowerCase()
    .split(/[^a-z0-9]+/u)
    .filter((t) => t !== '');
  tokens.forEach((t, i) => {
    if (!isLimitNumber(t)) return;
    const unit = tokens[i + 1];
    if (unit === undefined) return;
    // A cue word within the three tokens either side marks a limit rather than a stray number.
    const near = tokens.slice(Math.max(0, i - 3), i).concat(tokens.slice(i + 2, i + 5));
    if (!near.some((n) => CUES.has(n))) return;
    const n = Number(t);
    if (WORD_UNITS.has(unit)) maxWords = Math.min(maxWords ?? n, n);
    else if (CHAR_UNITS.has(unit)) maxChars = Math.min(maxChars, n);
  });
  const targetChars = Math.floor(maxChars * 0.8);
  return maxWords === undefined ? { maxChars, targetChars } : { maxChars, targetChars, maxWords };
}

export function withinLimit(text: string, limit: LengthLimit): boolean {
  if (text.length > limit.maxChars) return false;
  if (limit.maxWords === undefined) return true;
  const words = text.split(/\s+/u).filter((w) => w !== '').length;
  return words <= limit.maxWords;
}
