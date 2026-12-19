import { mergeBannedPhrases } from './banned.js';
import type { StyleFeatures } from './style.js';
import type { VoiceRules } from '../provenance/types.js';

/** What tailoring prompts (T-401, T-403) receive: derived hints and the merged banned list, never the samples. */
export interface VoiceContext {
  styleHints: string[];
  bannedPhrases: string[];
}

export function styleHints(f: StyleFeatures | null): string[] {
  if (!f?.reliable) return [];
  const hints: string[] = [];
  hints.push(
    f.formality === 'casual'
      ? 'Write in a relaxed, conversational register.'
      : f.formality === 'formal'
        ? 'Write in a formal, measured register.'
        : 'Write in a plain, professional register.',
  );
  hints.push(
    f.avgSentenceWords < 14
      ? 'Prefer short sentences (about 10 to 14 words).'
      : f.avgSentenceWords > 22
        ? 'Longer sentences are fine (about 20 to 25 words) when they stay clear.'
        : 'Keep sentences around 15 to 20 words.',
  );
  hints.push(f.contractionsPer100 >= 1 ? 'Use contractions naturally.' : 'Avoid contractions.');
  if (f.firstPersonPer100 >= 4) hints.push('First person ("I") is natural here.');
  if (f.exclamationsPer100Sentences < 5) hints.push('Avoid exclamation marks.');
  if (!f.usesEmDash) hints.push('Avoid em dashes.');
  if (f.bulletLineShare >= 0.4) hints.push("Bullet lists are in this writer's style.");
  return hints;
}

export function buildVoiceContext(
  features: StyleFeatures | null,
  userBanned: readonly string[],
): VoiceContext {
  return { styleHints: styleHints(features), bannedPhrases: mergeBannedPhrases(userBanned) };
}

/** Voice rules for a resume: no first person ever; dashes and exclamations follow the user. */
export function resumeVoiceRules(style: StyleFeatures | null): VoiceRules {
  return {
    avoidFirstPerson: true,
    avoidEmDash: style?.reliable === true ? !style.usesEmDash : false,
    avoidExclamation: true,
  };
}
