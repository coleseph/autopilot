/**
 * Scripted model answers for the T-728 system test (D12 amendment). One responder per route the
 * core journey reaches; a route without one fails with a typed error naming it.
 */
import { answerFreeText } from './responders/answer-free-text.js';
import { classifyEmail } from './responders/classify-email.js';
import { classifyIntent } from './responders/classify-intent.js';
import { coverLetter } from './responders/cover-letter.js';
import { extractJobFacts } from './responders/extract-job-facts.js';
import { extractKnockouts } from './responders/extract-knockouts.js';
import { extractRequirements } from './responders/extract-requirements.js';
import { parseResume } from './responders/parse-resume.js';
import { readExperienceNote } from './responders/read-experience-note.js';
import { rerankMatches } from './responders/rerank-matches.js';
import { tailorResume } from './responders/tailor-resume.js';
import { createScriptedTransport, type Responders } from './transport.js';

export { createScriptedTransport, type Responder, type Responders } from './transport.js';
export { FIXTURE_FAIL_MODEL } from './responders/tailor-resume.js';

export const RESPONDERS: Responders = {
  parseResume,
  readExperienceNote,
  extractJobFacts,
  extractRequirements,
  extractKnockouts,
  rerankMatches,
  tailorResume,
  coverLetter,
  classifyIntent,
  answerFreeText,
  classifyEmail,
};

/** The transport the workers use when LLM_MODE=scripted. */
export function createSystemTestTransport() {
  return createScriptedTransport(RESPONDERS);
}
