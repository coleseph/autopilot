/**
 * readExperienceNote for the synthetic persona: a sentence splitter, not a model (T-741). A sentence
 * that starts with "I " is something the person did; any other sentence is a result. Every quote is a
 * sentence of the input as given, so packages/core `validateNote` finds it in the words. It never
 * proposes a title, an organisation or a date, which the confirm card leaves empty.
 */
import type { ReadExperienceNoteOutput } from '@autopilot/llm-gateway';
import { str, type Input } from './util.js';

const MAX_FACTS = 8;
const MAX_SENTENCE = 300;

export function readExperienceNote(input: Input): ReadExperienceNoteOutput {
  const facts: ReadExperienceNoteOutput['facts'] = [];
  for (const raw of str(input, 'words').split(/(?<=[.!?])\s+|\n+/u)) {
    const quote = raw.trim();
    if (quote.length < 3 || quote.length > MAX_SENTENCE || facts.length >= MAX_FACTS) continue;
    facts.push({
      text: quote,
      quote,
      about: /^I\s/u.test(quote) ? 'did' : 'result',
      metric: null,
      tools: [],
    });
  }
  return { title: null, organisation: null, start: null, end: null, facts };
}
