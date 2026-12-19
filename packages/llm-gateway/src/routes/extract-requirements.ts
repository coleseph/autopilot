/**
 * Sample route and golden replay target for T-106: requirement extraction from public job text.
 * Inputs are all S0 (public postings), so responses are cached across users (TM-LLM-05).
 * T-306 owns the production use of this route (enrichment once per job).
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const RequirementKind = z.enum([
  'skill',
  'experience',
  'education',
  'certification',
  'language',
  'authorization',
  'other',
]);

export const Seniority = z.enum([
  'intern',
  'junior',
  'mid',
  'senior',
  'staff',
  'principal',
  'manager',
  'director',
  'executive',
]);

export const ExtractRequirementsOutput = z.strictObject({
  requirements: z.array(
    z.strictObject({
      text: z.string().min(1).max(200),
      kind: RequirementKind,
      required: z.boolean(),
      years: z.number().int().min(0).max(40).nullable(),
    }),
  ),
  seniority: Seniority.nullable(),
});
export type ExtractRequirementsOutput = z.infer<typeof ExtractRequirementsOutput>;

export const extractRequirements = defineLlmRoute({
  name: 'extractRequirements',
  prompt: loadPrompt('extract-requirements'),
  fields: {
    title: { schema: z.string().min(1).max(300), source: { column: 'jobs.title' } },
    description: {
      schema: z.string().min(1).max(60_000),
      source: { column: 'jobs.description_text' },
    },
  },
  output: ExtractRequirementsOutput,
  cache: 'shared',
  injectionSet: 'extract-requirements.json',
});
