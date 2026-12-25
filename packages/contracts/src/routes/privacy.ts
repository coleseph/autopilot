import { z } from 'zod';
import { Id, strict } from '../common';
import { defineContract, withMobile, type AuthPolicy } from '../route';

/** Data export and account deletion contracts (T-210, docs/design/T-210.md sections 2.1 and 3.1). */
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
  auth: withMobile(AUTH_WEB),
  stepUp: true,
  externalIo: true,
});

/** Cancels while the request is still `scheduled`. Needs step-up. */
export const privacyDeletionCancel = defineContract({
  id: 'privacy.cancelDeletion',
  method: 'DELETE',
  path: '/v1/privacy/deletion',
  response: DeletionStatus,
  auth: withMobile(AUTH_WEB),
  stepUp: true,
  externalIo: true,
});

export const privacyDeletionStatus = defineContract({
  id: 'privacy.deletionStatus',
  method: 'GET',
  path: '/v1/privacy/deletion',
  response: DeletionStatus,
  auth: withMobile(AUTH_WEB),
  externalIo: true,
});

export const ExportState = z.enum(['queued', 'running', 'ready', 'failed', 'expired']);

export const ExportStatus = z.object({
  exportId: Id,
  status: ExportState,
  requestedAt: z.iso.datetime(),
  /** When the archive is deleted; set once it is ready. */
  expiresAt: z.iso.datetime().nullable(),
});
export type ExportStatus = z.infer<typeof ExportStatus>;

/**
 * Starts a data export. Needs step-up. One active export per user (409) and at most one request
 * per 24 hours (429). The archive is built by a worker; poll the status route.
 */
export const privacyExportRequest = defineContract({
  id: 'privacy.requestExport',
  method: 'POST',
  path: '/v1/privacy/exports',
  response: ExportStatus,
  auth: withMobile(AUTH_WEB),
  stepUp: true,
  externalIo: true,
});

/** The latest export, or null when the user never asked for one. */
export const privacyExportStatus = defineContract({
  id: 'privacy.exportStatus',
  method: 'GET',
  path: '/v1/privacy/exports/latest',
  response: z.object({ export: ExportStatus.nullable() }),
  auth: withMobile(AUTH_WEB),
  externalIo: true,
});

/**
 * A 10-minute download link for a ready export (design 2.1, S1). Needs step-up; writes
 * `export.download`. The link is never sent by email.
 */
export const privacyExportDownload = defineContract({
  id: 'privacy.downloadExport',
  method: 'POST',
  path: '/v1/privacy/exports/:exportId/download',
  params: strict({ exportId: Id }),
  response: z.object({ url: z.url(), expiresAt: z.iso.datetime() }),
  auth: withMobile({
    kind: 'owner',
    audiences: ['web'],
    resource: 'export_job',
    idParam: 'exportId',
  }),
  stepUp: true,
  externalIo: true,
});

/**
 * The only routes a user in the deletion grace period reaches (T-210 section 3.1, T-810): see the
 * request, cancel it (with a step-up, from web or the app), and sign out. Closed on purpose: every other route answers
 * 403 `pending_deletion`, enforced in defineRoute by route id. Adding a route here is a security
 * review item.
 */
export const PENDING_DELETION_ROUTE_IDS: ReadonlySet<string> = new Set([
  'auth.me',
  'auth.sign_out',
  'auth.step_up_challenge',
  'auth.step_up_verify',
  // The app's step-up (T-901): start on the phone, finish on the web page, exchange for the grant.
  // Without them a phone kept through its own deletion request could see the status but never
  // cancel (T-906). They only mint a grant bound to that pairing.
  'auth.mobile_step_up_start',
  'auth.mobile_step_up_complete',
  'auth.mobile_step_up',
  'privacy.deletionStatus',
  'privacy.cancelDeletion',
]);
