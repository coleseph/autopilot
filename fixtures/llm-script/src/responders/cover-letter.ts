/**
 * coverLetter: one paragraph of the first three offered facts, each cited as an experience
 * sentence, then one context sentence naming the role. Cites only the ids it was given.
 */
import type { CoverLetterOutput } from '@autopilot/llm-gateway';
import { clip, list, obj, sentence, text, type Input } from './util.js';

type Sentence = CoverLetterOutput['paragraphs'][number]['sentences'][number];

export function coverLetter(input: Input): CoverLetterOutput {
  const sentences: Sentence[] = list(input, 'facts')
    .filter((f) => text(f, 'text').trim().length > 0)
    .slice(0, 3)
    .map((f) => ({
      text: clip(sentence(text(f, 'text')), 400),
      kind: 'experience',
      factIds: [text(f, 'id')],
    }));
  if (sentences.length === 0) {
    return {
      paragraphs: [
        {
          sentences: [{ text: 'There is not enough to write from.', kind: 'context', factIds: [] }],
        },
      ],
      declined: 'insufficient_facts',
    };
  }
  const posting = obj(input, 'posting');
  const [title, company] = [text(posting, 'title'), text(posting, 'company')];
  if (title !== '' && company !== '') {
    sentences.push({
      text: clip(`I am applying for the ${title} role at ${company}.`, 400),
      kind: 'context',
      factIds: [],
    });
  }
  return { paragraphs: [{ sentences }], declined: null };
}
