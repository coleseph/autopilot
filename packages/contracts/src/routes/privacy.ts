import { z } from 'zod';
import { strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';

/** Account deletion contracts (T-210, docs/design/T-210.md section 3.1). Export routes follow in a later part. */
const AUTH_WEB: AuthPolicy = { kind: 'authenticated', audiences: ['web'] };

export const DeletionState = z.enum([
  'none',
  'scheduled',
  'running',
  'completed',
  'failed',
  'cancelled',
]);

export const DeletionStatus = z.object({
  status: DeletionState,
  requestedAt: z.iso.datetime().nullable(),
  /** When the grace period ends and the workflow may run; null when nothing is scheduled. */
  scheduledFor: z.iso.datetime().nullable(),
});
export type DeletionStatus = z.infer<typeof DeletionStatus>;

/** Starts the 7-day grace period. Needs step-up. Repeating it while a request is active returns that request. */
export const privacyDeletionRequest = defineContract({
  id: 'privacy.requestDeletion',
  method: 'POST',
  path: '/v1/privacy/deletion',
  body: strict({ confirm: z.literal('DELETE') }),
  response: DeletionStatus,
  auth: AUTH_WEB,
  stepUp: true,
  externalIo: true,
});

/** Cancels while the request is still `scheduled`. Needs step-up. */
export const privacyDeletionCancel = defineContract({
  id: 'privacy.cancelDeletion',
  method: 'DELETE',
  path: '/v1/privacy/deletion',
  response: DeletionStatus,
  auth: AUTH_WEB,
  stepUp: true,
  externalIo: true,
});

export const privacyDeletionStatus = defineContract({
  id: 'privacy.deletionStatus',
  method: 'GET',
  path: '/v1/privacy/deletion',
  response: DeletionStatus,
  auth: AUTH_WEB,
  externalIo: true,
});
