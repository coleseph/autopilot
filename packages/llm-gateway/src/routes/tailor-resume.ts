/**
 * Resume tailoring (T-401). Sonnet 5.5 at high effort rephrases and orders the user's verified
 * facts for one posting. The model never writes a header and can cite only facts that
 * packages/core `selectFacts` offered; packages/core `assembleTailoredResume` copies headers from
 * stored roles and the provenance validator drops anything the cited facts do not support.
 *
 * Facts start as resume text (T-203), so they are treated as untrusted (AB-05) even though the
 * user verified them, and so is the posting (TM-LLM-01). The inputs are the user's own S1 data:
 * never cached.
 *
 * Cost (AC 3): maxTokens is held at 3,600 so the worst case, every input at its schema cap at the
 * cache-write price plus a full 3,600 output tokens, stays under $0.05 (tailor-resume.test.ts).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { evidenceKind } from './evidence-kind.js';

const FactIds = (max: number) => z.array(z.uuid()).min(1).max(max);
const Claim = (maxIds: number) =>
  z.strictObject({ text: z.string().min(3).max(300), factIds: FactIds(maxIds) });

export const TAILOR_LIMITS = {
  roles: 5,
  factsPerRole: 6,
  facts: 30,
  factChars: 400,
  skills: 60,
  terms: 30,
  bullets: 6,
} as const;

export const TailorResumeOutput = z.strictObject({
  summary: Claim(4).nullable(),
  sections: z
    .array(
      z.strictObject({
        roleId: z.uuid(),
        bullets: z.array(Claim(3)).max(TAILOR_LIMITS.bullets),
      }),
    )
    .max(TAILOR_LIMITS.roles),
  skills: z.array(z.string().min(1).max(60)).max(20),
});
export type TailorResumeOutput = z.infer<typeof TailorResumeOutput>;

export const TAILOR_MAX_TOKENS = 3_600;

export const tailorResume = defineLlmRoute({
  name: 'tailorResume',
  prompt: loadPrompt('tailor-resume'),
  fields: {
    roles: {
      schema: z
        .array(
          z.strictObject({
            id: z.uuid(),
            title: z.string().min(1).max(200),
            employer: z.string().max(200).nullable(),
            kind: evidenceKind(),
          }),
        )
        .min(1)
        .max(TAILOR_LIMITS.roles),
      source: {
        derived: 'title, employer and kind of the selected experience_items and projects',
        cls: 'S1',
      },
    },
    facts: {
      schema: z
        .array(
          z.strictObject({
            id: z.uuid(),
            roleId: z.uuid(),
            text: z.string().min(1).max(TAILOR_LIMITS.factChars),
            tools: z.array(z.string().min(1).max(60)).max(10),
          }),
        )
        .min(1)
        .max(TAILOR_LIMITS.facts),
      source: {
        derived: 'experience_facts text and tools of citable facts chosen by selectFacts',
        cls: 'S1',
        untrusted: true,
      },
    },
    skills: {
      schema: z.array(z.string().min(1).max(60)).max(TAILOR_LIMITS.skills),
      source: { column: 'skills.name' },
    },
    posting: {
      schema: z.strictObject({
        title: z.string().min(1).max(200),
        company: z.string().max(200).nullable(),
        terms: z.array(z.string().min(1).max(40)).max(TAILOR_LIMITS.terms),
      }),
      source: {
        derived: 'jobs.title, companies.name and postingTermsFrom(job_enrichments.requirements)',
        cls: 'S0',
        untrusted: true,
      },
    },
    voice: {
      schema: z.strictObject({
        styleHints: z.array(z.string().min(1).max(200)).max(8),
        bannedPhrases: z.array(z.string().min(1).max(80)).max(120),
      }),
      source: { derived: 'buildVoiceContext(voice_profile)', cls: 'S1' },
    },
  },
  output: TailorResumeOutput,
  cache: 'none',
  maxTokens: TAILOR_MAX_TOKENS,
  injectionSet: 'tailor-resume.json',
});
