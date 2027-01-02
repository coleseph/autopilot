/**
 * What the lexicon and the register say about one employer-written question (T-968 D5, section 4).
 * One function for the save, the publish and the listing worker, so a question is never judged by
 * two different rules.
 */
import { CERTIFICATION_WORDS } from '../certification-words.js';
import { createLexicon } from '../lexicon.js';
import { normalizeQuestion } from '../normalize.js';
import { intentByKey, TAXONOMY } from '../taxonomy/index.js';
import { libraryEntry } from './library.js';
import { evaluateQuestion, QUESTION_RULES, type QuestionVerdict } from './question-rules.js';

const LEXICON = createLexicon(TAXONOMY);

/** The words the matcher and the register read: label, help text and options together. */
export const customText = (
  label: string,
  help: string | undefined,
  options: readonly string[],
): string => [label, help ?? '', ...options].filter((t) => t !== '').join('\n');

/** The lexicon's intent for a question, or null. The embedding stage runs in the listing worker. */
export function lexiconIntent(text: string): string | null {
  const hit = LEXICON.match(normalizeQuestion(text));
  return hit.kind === 'hit' ? hit.intent : null;
}

export const certifying = (intent: string | null): boolean =>
  intent !== null && intentByKey(intent)?.certifies === 'application';

/** Intents the register names a rule for: their consent wording is the register's to judge. */
const REGISTER_INTENTS: ReadonlySet<string> = new Set(QUESTION_RULES.flatMap((r) => r.intents));

/** The library entry that certifies an in-app form (T-968 condition 3). */
const ATTESTATION = 'accuracy_attestation';

/** Blocks with `use_library_attestation`, keeping any codes the register already gave. */
function attestationBlock(result: QuestionVerdict): QuestionVerdict {
  const codes = result.verdict === 'allow' ? [] : result.codes;
  return { verdict: 'block', codes: [...codes, 'use_library_attestation'] };
}

export interface QuestionJudgement {
  readonly result: QuestionVerdict;
  /** A library question with the same meaning, suggested so candidates' answers fit (D5). */
  readonly useLibrary?: string;
}

export function judgeQuestion(text: string, places: readonly string[]): QuestionJudgement {
  const intent = lexiconIntent(text);
  const result = evaluateQuestion({ text, intent, places });
  // cole's rule: only the library attestation certifies an in-app form. A custom question that
  // certifies is blocked and pointed at the library: by its intent, or by the shared certification
  // words, whatever intent the lexicon guessed. Only a question the lexicon maps to an intent the
  // register itself rules on (a background-check consent) is left to the register's place rules.
  if (
    certifying(intent) ||
    (!REGISTER_INTENTS.has(intent ?? '') && CERTIFICATION_WORDS.test(normalizeQuestion(text)))
  )
    return { result: attestationBlock(result), useLibrary: ATTESTATION };
  if (result.verdict === 'allow' && intent !== null && libraryEntry(intent) !== undefined)
    return { result, useLibrary: intent };
  return { result };
}
