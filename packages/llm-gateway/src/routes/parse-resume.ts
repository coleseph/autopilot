/**
 * Resume parsing (T-203, docs/design/T-203.md section 6). The input is the user's resume text after
 * packages/core `redactForModel`: contact details, the name line and anything S3-shaped are already
 * placeholders. The output is only a proposal; packages/core `validateProposal` locates every quote in
 * the text and drops or rewrites anything the resume does not state (AB-05).
 *
 * The text is the user's own S2 data and untrusted (a resume can carry injected instructions), so the
 * route names an injection set and is never cached. The design asked for a per-user cache; the
 * gateway refuses any cache on an S2 input (TM-LLM-05), and that stricter rule wins.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

const Quote = z.string().min(3).max(600);

export const ResumeYearMonth = z.strictObject({
  year: z.number().int().min(1950).max(2100),
  month: z.number().int().min(1).max(12).nullable(),
});

export const ResumeFact = z.strictObject({
  text: z.string().min(3).max(500),
  quote: Quote,
  metric: z.strictObject({ value: z.number(), unit: z.string().max(20) }).nullable(),
  tools: z.array(z.string().min(1).max(60)).max(20),
});

export const ResumeRole = z.strictObject({
  kind: z.enum(['role', 'education', 'volunteer']),
  employer: z.string().max(200).nullable(),
  title: z.string().min(1).max(200),
  location: z.string().max(120).nullable(),
  employmentType: z
    .enum(['full_time', 'part_time', 'contract', 'internship', 'freelance'])
    .nullable(),
  start: ResumeYearMonth.nullable(),
  end: z.union([ResumeYearMonth, z.literal('present')]).nullable(),
  headerQuote: Quote,
  facts: z.array(ResumeFact).max(40),
});

export const ParseResumeOutput = z.strictObject({
  roles: z.array(ResumeRole).max(30),
  projects: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(200),
        description: z.string().max(500).nullable(),
        urlPlaceholder: z
          .string()
          .regex(/^\[URL_\d+\]$/)
          .nullable(),
        quote: Quote,
        facts: z.array(ResumeFact).max(20),
      }),
    )
    .max(20),
  skills: z.array(z.strictObject({ name: z.string().min(1).max(60), quote: Quote })).max(150),
});
export type ParseResumeOutput = z.infer<typeof ParseResumeOutput>;

export const parseResume = defineLlmRoute({
  name: 'parseResume',
  prompt: loadPrompt('parse-resume'),
  fields: {
    resume: {
      schema: z.string().min(200).max(60_000),
      source: { column: 'resume_imports.enc_extracted_text' },
    },
  },
  output: ParseResumeOutput,
  cache: 'none',
  injectionSet: 'parse-resume.json',
});
