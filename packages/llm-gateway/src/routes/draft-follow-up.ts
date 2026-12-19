/**
 * Follow-up note (T-603). Sonnet 5.5 at medium effort writes the subject and the middle of one
 * short thank-you or check-in from the user's verified facts. Like draftOutreach, the model never
 * sees the recipient's name or address: the greeting is the token `{{first_name}}`, and code adds
 * the opening line that cites the interview or application, the sign-off, the sender identity and
 * the opt-out line. The facts are the user's own S1 data, so nothing is cached. The job title
 * comes from a public posting, so it is untrusted. The caller runs `checkOutreachDraft`
 * (packages/agents) before a draft exists.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const FOLLOW_UP_LIMITS = { facts: 4, factChars: 400, bodyChars: 900 } as const;

export const DraftFollowUpOutput = z.strictObject({
  subject: z.string().min(1).max(120),
  body: z.string().min(1).max(FOLLOW_UP_LIMITS.bodyChars),
  factIds: z.array(z.uuid()).min(1).max(FOLLOW_UP_LIMITS.facts),
});
export type DraftFollowUpOutput = z.infer<typeof DraftFollowUpOutput>;

export const draftFollowUp = defineLlmRoute({
  name: 'draftFollowUp',
  prompt: loadPrompt('draft-follow-up'),
  fields: {
    company: {
      schema: z.string().min(1).max(200),
      source: { derived: 'companies.name', cls: 'S0' },
    },
    job: {
      schema: z.strictObject({ title: z.string().min(1).max(200) }),
      source: { derived: 'jobs.title', cls: 'S0', untrusted: true },
    },
    kind: {
      schema: z.enum(['thank_you', 'check_in']),
      source: {
        derived: 'which follow-up the plan chose: after an interview, or a silent application',
        cls: 'S0',
      },
    },
    facts: {
      schema: z
        .array(
          z.strictObject({
            id: z.uuid(),
            text: z.string().min(1).max(FOLLOW_UP_LIMITS.factChars),
          }),
        )
        .min(1)
        .max(FOLLOW_UP_LIMITS.facts),
      source: { column: 'experience_facts.text' },
    },
    bannedPhrases: {
      schema: z.array(z.string().min(1).max(100)).max(100),
      source: { column: 'voice_profile.banned_phrases' },
    },
  },
  output: DraftFollowUpOutput,
  cache: 'none',
  injectionSet: 'draft-follow-up.json',
});
