import { z } from 'zod';
import { AiConsentAnswer, AiConsentClient, AiDisclosure } from '../ai-consent';
import { strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/**
 * Consent to AI data use (T-924, docs/design/T-924.md section 4). Web session only for now; the app
 * audience joins with T-925 and uses the same shapes. Granting is the user's own choice and
 * withdrawing must never be harder than granting, so neither needs step-up.
 */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const AiConsentView = z.object({
  /** The current disclosure version. */
  version: z.number().int().min(1),
  disclosure: AiDisclosure,
  answer: AiConsentAnswer.nullable(),
  answeredVersion: z.number().int().min(1).nullable(),
  answeredAt: z.iso.datetime().nullable(),
});
export type AiConsentView = z.infer<typeof AiConsentView>;

export const aiConsentGet = defineContract({
  id: 'aiConsent.get',
  method: 'GET',
  path: '/v1/ai-consent',
  response: AiConsentView,
  auth: AUTH_WEB,
});

/** Records the answer. A `version` other than the current one is a 409 (`stale_disclosure`). */
export const aiConsentPut = defineContract({
  id: 'aiConsent.put',
  method: 'PUT',
  path: '/v1/ai-consent',
  body: strict({
    answer: AiConsentAnswer,
    version: z.number().int().min(1),
    client: AiConsentClient,
  }),
  response: AiConsentView,
  auth: AUTH_WEB,
});

export const AiConsentWithdrawn = AiConsentView.extend({
  /** What stops working now; the same list the disclosure shows. */
  stopped: z.array(z.string()),
});
export type AiConsentWithdrawn = z.infer<typeof AiConsentWithdrawn>;

/** Withdraws: the answer becomes `declined` at the current version and the profile embeddings are deleted. */
export const aiConsentWithdraw = defineContract({
  id: 'aiConsent.withdraw',
  method: 'DELETE',
  path: '/v1/ai-consent',
  query: strict({ client: AiConsentClient.optional() }),
  response: AiConsentWithdrawn,
  auth: AUTH_WEB,
});
