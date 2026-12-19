/**
 * Filler-word counting (T-602 design §5). A fixed list, matched on whole tokens. `like` is a filler
 * only when it is not a verb, preposition or comparison, decided by a few simple rules on the
 * neighbouring words (no tagger, so the result is the same on every replay).
 */
import { tokens } from './text.js';

export const SIMPLE_FILLERS = ['um', 'uh', 'er', 'ah', 'basically', 'actually'] as const;
export const PHRASE_FILLERS = [
  ['you', 'know'],
  ['sort', 'of'],
  ['kind', 'of'],
  ['i', 'mean'],
] as const;

/** Words after which `like` is a verb or a comparison, not a filler. */
const LIKE_AFTER = new Set([
  'i',
  'we',
  'you',
  'they',
  'he',
  'she',
  'who',
  'would',
  'to',
  'do',
  'did',
  'does',
  "don't",
  "didn't",
  "doesn't",
  'will',
  "won't",
  'might',
  'could',
  'should',
  'can',
  'may',
  'looks',
  'looked',
  'feels',
  'felt',
  'sounds',
  'seems',
  'something',
  'much',
  'more',
  'just',
  'exactly',
  'look',
  'feel',
  'sound',
  'seem',
]);

export type FillerCounts = Readonly<Record<string, number>>;

export function countFillers(text: string): { counts: FillerCounts; total: number } {
  const t = tokens(text);
  const counts: Record<string, number> = {};
  const add = (k: string) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };
  for (let i = 0; i < t.length; i += 1) {
    const w = t[i] ?? '';
    if ((SIMPLE_FILLERS as readonly string[]).includes(w)) {
      add(w);
      continue;
    }
    if (w === 'like') {
      const prev = t[i - 1];
      if (prev === undefined || !LIKE_AFTER.has(prev)) add('like');
      continue;
    }
    for (const phrase of PHRASE_FILLERS) {
      if (phrase.every((p, j) => t[i + j] === p)) {
        add(phrase.join(' '));
        i += phrase.length - 1;
        break;
      }
    }
  }
  return { counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}
