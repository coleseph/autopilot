/**
 * classifyIntent: the catalog line whose label shares the most words with the question. Without
 * any shared word the answer is `unknown` at confidence 0, which callers treat as no match.
 */
import type { ClassifyIntentOutput } from '@autopilot/llm-gateway';
import { str, type Input } from './util.js';

const words = (s: string): Set<string> => new Set(s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);

export function classifyIntent(input: Input): ClassifyIntentOutput {
  const q = words(str(input, 'question'));
  let best = { key: 'unknown', score: 0 };
  for (const line of str(input, 'candidates').split('\n')) {
    const at = line.indexOf(':');
    const key = line.slice(0, at).trim();
    if (at < 0 || !/^[a-z][a-z0-9_]{1,63}$/.test(key)) continue;
    const score = [...words(line.slice(at + 1))].filter((w) => q.has(w)).length;
    if (score > best.score) best = { key, score };
  }
  return {
    intent: best.key,
    confidence: best.score === 0 ? 0 : Math.min(0.95, 0.6 + 0.1 * best.score),
  };
}
