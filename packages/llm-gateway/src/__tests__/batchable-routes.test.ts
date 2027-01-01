/**
 * Start-up rule (T-713 section 10): every route the routing table marks `batchable` must be
 * all-S0 with a shared cache, because batches are not covered by zero data retention. A
 * user-scoped batchable route fails this test, so it can never ship.
 */
import { describe, expect, it } from 'vitest';
import { batchBlocker } from '../batch.js';
import type { LlmRoute } from '../route.js';
import { ROUTING_TABLE, isRouteName } from '../routing.js';
import { answerFreeText } from '../routes/answer-free-text.js';
import { classifyEmail } from '../routes/classify-email.js';
import { classifyIntent } from '../routes/classify-intent.js';
import { companyBrief } from '../routes/company-brief.js';
import { coverLetter } from '../routes/cover-letter.js';
import { draftFollowUp } from '../routes/draft-follow-up.js';
import { draftOutreach } from '../routes/draft-outreach.js';
import { draftPost } from '../routes/draft-post.js';
import { draftStarStories } from '../routes/draft-star-stories.js';
import { extractJobFacts } from '../routes/extract-job-facts.js';
import { extractKnockouts } from '../routes/extract-knockouts.js';
import { extractRequirements } from '../routes/extract-requirements.js';
import { gradeRubric } from '../routes/grade-rubric.js';
import { introAnswer } from '../routes/intro-answer.js';
import { parseResume } from '../routes/parse-resume.js';
import { readStartMessage } from '../routes/read-start-message.js';
import { readExperienceNote } from '../routes/read-experience-note.js';
import { rerankMatches } from '../routes/rerank-matches.js';
import { scorePracticeAnswer } from '../routes/score-practice-answer.js';
import { tailorResume } from '../routes/tailor-resume.js';

/** Add a new route here: the test below then covers it. */
const routes: readonly LlmRoute<unknown>[] = [
  answerFreeText,
  classifyEmail,
  classifyIntent,
  companyBrief,
  coverLetter,
  draftFollowUp,
  draftOutreach,
  draftPost,
  draftStarStories,
  extractJobFacts,
  extractKnockouts,
  extractRequirements,
  gradeRubric,
  introAnswer,
  parseResume,
  readStartMessage,
  readExperienceNote,
  rerankMatches,
  scorePracticeAnswer,
  tailorResume,
] as readonly LlmRoute<unknown>[];

describe('batchable routes', () => {
  it('finds the defined routes', () => {
    expect(routes.map((r) => r.name)).toContain('extractJobFacts');
  });

  it('lists every key of the routing table, so a new route cannot be missed', () => {
    const listed = new Set<string>(routes.map((r) => r.name));
    // Table entries with no route definition yet: add each to the list above when its route is written.
    const tableOnly = ['mapField', 'coachFeedback', 'weeklyStrategyNarrative'];
    const missing = Object.keys(ROUTING_TABLE).filter(
      (k) => !listed.has(k) && !tableOnly.includes(k),
    );
    expect(missing).toEqual([]);
    for (const k of tableOnly) expect(Object.keys(ROUTING_TABLE), k).toContain(k);
  });

  it('every batchable route in the routing table is all-S0 with a shared cache', () => {
    const bad = routes
      .filter((r) => isRouteName(r.name) && ROUTING_TABLE[r.name].batchable)
      .filter((r) => batchBlocker(r) !== null)
      .map((r) => `${r.name}: ${batchBlocker(r) ?? ''}`);
    expect(bad).toEqual([]);
  });
});
