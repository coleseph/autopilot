/**
 * Notification contracts (T-717). The unsubscribe redeem is public: the opaque token in the body
 * is the only credential, the answer is always `ok` (the route is no oracle for which tokens
 * exist), and requests are limited per IP under the strict `auth` class, failing closed.
 */
import { z } from 'zod';
import { defineContract } from '../route.js';

export const UNSUBSCRIBE_KINDS = [
  'needs_you',
  'interview',
  'status_change',
  'digest',
  'all',
] as const;

export const notifyUnsubscribe = defineContract({
  id: 'notify.unsubscribe',
  method: 'POST',
  path: '/v1/notify/unsubscribe',
  body: z.strictObject({
    token: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
    kind: z.enum(UNSUBSCRIBE_KINDS).default('all'),
  }),
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'auth',
});
