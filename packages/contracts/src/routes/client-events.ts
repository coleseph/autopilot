import { z } from 'zod';
import { CLIENT_EVENTS_MAX_BYTES, ClientEventsBody } from '../client-events';
import { defineContract } from '../route';

/**
 * Crash and health events from the phone (T-936 D1, D2). Signed-in phones only, so an anonymous
 * caller cannot poison the metrics; the handler reads the principal only for the rate limit key.
 * Answers 202 with no fields.
 */
export const clientEvents = defineContract({
  id: 'client.events',
  method: 'POST',
  path: '/v1/client/events',
  body: ClientEventsBody,
  response: z.strictObject({}),
  auth: { kind: 'authenticated', audiences: ['mobile'] },
  rateLimit: 'client_events',
  bodyLimitBytes: CLIENT_EVENTS_MAX_BYTES,
});
