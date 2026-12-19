/**
 * Content agent draft (T-606, doc 04 section 13). Sonnet 5.5 at medium effort writes one post
 * from user-verified public facts. Inputs are the user's own S1 content, so the response is
 * never cached and never shared across users. The caller checks the output against the facts
 * it supplied (packages/agents `checkPostProvenance`) before anything becomes a draft.
 */
import * as z from 'zod/v4';
import { loadPrompt } from '../prompts.js';
import { defineLlmRoute } from '../route.js';

export const DraftPostOutput = z.strictObject({
  title: z.string().min(1).max(200).nullable(),
  body: z.string().min(1).max(20_000),
  factIds: z.array(z.uuid()).min(1).max(100),
});
export type DraftPostOutput = z.infer<typeof DraftPostOutput>;

export const draftPost = defineLlmRoute({
  name: 'draftPost',
  prompt: loadPrompt('draft-post'),
  fields: {
    platform: {
      schema: z.enum(['linkedin', 'blog']),
      source: { derived: 'platform chosen by the user', cls: 'S0' },
    },
    angle: {
      schema: z.string().min(1).max(500),
      source: { derived: 'topic the user typed for this post', cls: 'S1' },
    },
    facts: {
      schema: z
        .array(z.strictObject({ id: z.uuid(), text: z.string().min(1).max(2_000) }))
        .min(1)
        .max(12),
      source: { column: 'experience_facts.text' },
    },
    bannedPhrases: {
      schema: z.array(z.string().min(1).max(100)).max(100),
      source: { column: 'voice_profile.banned_phrases' },
    },
  },
  output: DraftPostOutput,
  cache: 'none',
});
