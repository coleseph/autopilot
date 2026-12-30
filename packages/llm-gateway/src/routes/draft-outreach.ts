/**
 * Outreach note (T-604, docs/design/T-604.md section 8). Sonnet 5.5 at medium effort writes the
 * subject and body of one short, personal note from the user's verified facts, for a recipient in a
 * given role at a given company. The model never sees the recipient's name or address (they are
 * flagged N): the greeting is the token `{{first_name}}`, and code fills it, adds the sign-off, the
 * sender identity and the opt-out line. The facts are the user's own S1 data: never cached. The
 * posting terms and the recipient's role title come from public pages, so both are untrusted. The
 * caller runs `checkOutreachDraft` (packages/agents) before a draft exists.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';
import { evidenceKind } from './evidence-kind.js';

export const OUTREACH_LIMITS = {
  facts: 6,
  factChars: 400,
  requirements: 5,
  bodyChars: 1_200,
} as const;

export const DraftOutreachOutput = z.strictObject({
  subject: z.string().min(1).max(120),
  body: z.string().min(1).max(OUTREACH_LIMITS.bodyChars),
  factIds: z.array(z.uuid()).min(1).max(OUTREACH_LIMITS.facts),
});
export type DraftOutreachOutput = z.infer<typeof DraftOutreachOutput>;

export const draftOutreach = defineLlmRoute({
  name: 'draftOutreach',
  prompt: loadPrompt('draft-outreach'),
  fields: {
    company: {
      schema: z.string().min(1).max(200),
      source: { derived: 'companies.name', cls: 'S0' },
    },
    job: {
      schema: z.strictObject({
        title: z.string().min(1).max(200),
        requirements: z.array(z.string().min(1).max(100)).max(OUTREACH_LIMITS.requirements),
      }),
      source: {
        derived: 'jobs.title and up to five extracted requirement strings',
        cls: 'S0',
        untrusted: true,
      },
    },
    recipient: {
      schema: z.strictObject({
        bucket: z.enum(['hiring_manager', 'recruiter', 'team_member', 'role_address']),
        roleTitle: z.string().min(1).max(200).nullable(),
      }),
      source: {
        derived: 'contacts.role_bucket and contacts.role_title (never the name or address)',
        cls: 'S1',
        untrusted: true,
      },
    },
    ask: {
      schema: z.enum(['intro_call', 'referral_question', 'role_question']),
      source: { derived: 'the ask the user picked for this note', cls: 'S0' },
    },
    facts: {
      schema: z
        .array(
          z.strictObject({
            id: z.uuid(),
            text: z.string().min(1).max(OUTREACH_LIMITS.factChars),
            kind: evidenceKind(),
          }),
        )
        .min(2)
        .max(OUTREACH_LIMITS.facts),
      source: { column: 'experience_facts.text' },
    },
    bannedPhrases: {
      schema: z.array(z.string().min(1).max(100)).max(100),
      source: { column: 'voice_profile.banned_phrases' },
    },
  },
  output: DraftOutreachOutput,
  cache: 'none',
  injectionSet: 'draft-outreach.json',
});
