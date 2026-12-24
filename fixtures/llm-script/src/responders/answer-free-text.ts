/**
 * answerFreeText: the offered facts that fit the length limit, each cited as an experience
 * sentence, plus one context sentence naming the role for `why_this_role`. Nothing is invented.
 */
import type { AnswerFreeTextOutput } from '@autopilot/llm-gateway';
import { clip, list, obj, sentence, str, text, type Input } from './util.js';

type Sentence = AnswerFreeTextOutput['sentences'][number];

export function answerFreeText(input: Input): AnswerFreeTextOutput {
  const maxChars = Number(obj(input, 'limit')['maxChars'] ?? 1_000);
  const sentences: Sentence[] = [];
  let used = 0;
  for (const f of list(input, 'facts')) {
    const t = clip(sentence(text(f, 'text')), 400);
    if (t.length < 3 || used + t.length + 1 > maxChars || sentences.length >= 2) continue;
    sentences.push({ text: t, kind: 'experience', factIds: [text(f, 'id')] });
    used += t.length + 1;
  }
  if (sentences.length === 0) {
    return {
      sentences: [{ text: 'Not enough to answer from.', kind: 'context', factIds: [] }],
      declined: 'insufficient_facts',
    };
  }
  const posting = obj(input, 'posting');
  const [title, company] = [text(posting, 'title'), text(posting, 'company')];
  const ctx = `I am applying for the ${title} role at ${company}.`;
  if (
    str(input, 'intent') === 'why_this_role' &&
    title !== '' &&
    company !== '' &&
    used + ctx.length + 1 <= maxChars
  ) {
    sentences.push({ text: ctx, kind: 'context', factIds: [] });
  }
  return { sentences, declined: null };
}
