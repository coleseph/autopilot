/**
 * Consent to AI data use (T-924, docs/design/T-924.md). The disclosure text and the version are
 * generated from the subprocessor register (`ai-consent.generated.ts`); this file adds the shapes
 * and the one rule every reader shares: when to ask again.
 */
import { z } from 'zod';
import { AI_CONSENT_VERSION, AI_DISCLOSURE } from './ai-consent.generated';

export { AI_CONSENT_VERSION, AI_DISCLOSURE, AI_DISCLOSURE_DIGEST } from './ai-consent.generated';

export const AiConsentAnswer = z.enum(['granted', 'declined']);
export type AiConsentAnswer = z.infer<typeof AiConsentAnswer>;

/** Which client showed the disclosure; recorded on the audit row (D7). */
export const AiConsentClient = z.enum(['web', 'ios', 'android']);
export type AiConsentClient = z.infer<typeof AiConsentClient>;

export const AiDisclosure = z.object({
  providers: z.array(
    z.object({
      name: z.string(),
      does: z.string(),
      region: z.string(),
      training: z.string(),
    }),
  ),
  /** What may be sent when the user allows AI. */
  sent: z.array(z.string()),
  /** What is never sent, whatever the answer. */
  neverSent: z.array(z.string()),
  /** What stops working without consent. */
  without: z.array(z.string()),
  retention: z.string(),
  /** The wording has not had counsel review yet (docs/legal/review.json). */
  pendingCounsel: z.boolean(),
});
export type AiDisclosure = z.infer<typeof AiDisclosure>;

/** The disclosure as the routes serve it. The generated constant is readonly; this is a plain copy. */
export function currentDisclosure(): AiDisclosure {
  return AiDisclosure.parse(JSON.parse(JSON.stringify(AI_DISCLOSURE)));
}

/**
 * What the user has answered, as stored: null answer means never asked. `answeredAt` is ISO.
 * (The same shape the route returns, so the web and the app render one view model, T-925.)
 */
export interface AiConsentStored {
  readonly answer: AiConsentAnswer | null;
  readonly version: number | null;
  readonly at: Date | null;
}

/**
 * `ask` is true when the user has no answer, or the answer was given to an older disclosure (D6): the
 * client then shows the consent sheet once. A decline at the current version is an answer, so it is
 * false and the user is not asked again until the version moves. `allowed` is the `aiAllowed` flag
 * the UI reads: a grant at the current version or later.
 */
export function aiConsentState(
  stored: AiConsentStored,
  currentVersion: number = AI_CONSENT_VERSION,
): { ask: boolean; allowed: boolean } {
  const current =
    stored.answer !== null && stored.version !== null && stored.version >= currentVersion;
  return { ask: !current, allowed: current && stored.answer === 'granted' };
}
