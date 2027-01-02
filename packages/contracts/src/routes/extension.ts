import { z } from 'zod';
import { ApplicationStateSchema, LaneSchema } from '../applications';
import { Id, strict } from '../common';
import { defineContract, type AuthPolicy } from '../route';
import { MAX_RENDERED_RESUME_BYTES } from './review';

/**
 * Browser-extension routes (T-408 §6, docs/design/T-408.md). Fill sessions and outcomes are for
 * the extension audience only; saving a job works from the web app too.
 */
const EXTENSION_ONLY: AuthPolicy = { kind: 'authenticated', audiences: ['extension'] };

/** An http(s) page URL with no credentials, under 2 KiB. Fragments are dropped by the server. */
export const PageUrl = z
  .string()
  .max(2048)
  .refine((s) => {
    try {
      const u = new URL(s);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'must be an http(s) URL without credentials');

export const ExtensionAts = z.enum(['greenhouse', 'lever', 'ashby']);

/**
 * The hostname of the page embedding the form, as the extension saw it (T-726 §2.4). Display and
 * audit only: it never feeds authorization or a lookup. Lower-case ASCII (punycode for IDN).
 */
export const EmbedderHost = z
  .string()
  .max(253)
  .refine((s) => {
    if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(s) || s.includes('..')) return false;
    try {
      return new URL(`https://${s}`).hostname === s;
    } catch {
      return false;
    }
  }, 'must be a lower-case hostname');

export const extensionFillSession = defineContract({
  id: 'extension.fill_session',
  method: 'POST',
  path: '/v1/extension/fill-session',
  body: strict({ url: PageUrl, embeddedIn: strict({ host: EmbedderHost }).optional() }),
  response: z.object({
    applicationId: Id,
    ats: ExtensionAts,
    lane: LaneSchema.nullable(),
    state: ApplicationStateSchema,
    /**
     * The FillPlan. It may hold S3 values going into the user's own form: sent with
     * `Cache-Control: no-store`, validated with `FillPlanSchema` (ats-core) on both ends, never
     * logged or persisted.
     */
    plan: z.record(z.string(), z.unknown()),
  }),
  auth: EXTENSION_ONLY,
  externalIo: true,
});

export const ExtensionOutcome = z.enum([
  'submitted',
  'validation_errors',
  'challenge',
  'abandoned',
]);
export type ExtensionOutcome = z.infer<typeof ExtensionOutcome>;

const count = z.number().int().nonnegative().max(1000);

export const applicationsOutcome = defineContract({
  id: 'applications.outcome',
  method: 'POST',
  path: '/v1/applications/:applicationId/outcome',
  params: strict({ applicationId: Id }),
  body: strict({ outcome: ExtensionOutcome, filled: count, needsYou: count, issues: count }),
  response: z.object({ state: ApplicationStateSchema, changed: z.boolean() }),
  auth: {
    kind: 'owner',
    audiences: ['extension'],
    resource: 'application',
    idParam: 'applicationId',
  },
  externalIo: true,
});

/**
 * Undo an extension-observed submit (T-408, TM-EXT-06): a hostile page could fake a confirmation.
 * Allowed only while that observed submit, by this user, is the application's latest event.
 */
export const applicationsUndoSubmit = defineContract({
  id: 'applications.undo_submit',
  method: 'POST',
  path: '/v1/applications/:applicationId/undo-submit',
  params: strict({ applicationId: Id }),
  response: z.object({ state: ApplicationStateSchema }),
  auth: {
    kind: 'owner',
    audiences: ['web', 'mobile', 'extension'],
    resource: 'application',
    idParam: 'applicationId',
  },
});

/** Largest resume the extension will carry into a form (matches FillPlan's file handle cap). */
export const MAX_EXTENSION_FILE_BYTES = 10 * 1024 * 1024;

/**
 * A short-lived download URL for a resume the application's plan attaches (T-408 §18). The file
 * must be a clean resume of the caller that a ready answer of this application references; any
 * other file id is 404. The extension checks the URL's origin against its build-time files origin.
 */
export const applicationsFile = defineContract({
  id: 'applications.file',
  method: 'POST',
  path: '/v1/applications/:applicationId/file',
  params: strict({ applicationId: Id }),
  body: strict({ fileId: Id }),
  response: z.object({
    url: z.url(),
    expiresInSeconds: z.number().int().positive(),
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(127),
    size: z.number().int().nonnegative().max(MAX_EXTENSION_FILE_BYTES),
  }),
  auth: {
    kind: 'owner',
    audiences: ['extension'],
    resource: 'application',
    idParam: 'applicationId',
  },
  externalIo: true,
});

/** The rendered resume is capped by the renderer (T-704 §7); the same cap bounds this response. */
const MAX_INLINE_RESUME_BYTES = MAX_RENDERED_RESUME_BYTES;

/**
 * The tailored resume a fill plan attaches with `delivery: 'inline'` (T-704 §8). It is sealed under
 * the user's key, so the API renders it again and returns the bytes; only the artifact the current
 * render records is served.
 */
export const applicationsResumeArtifact = defineContract({
  id: 'applications.resumeArtifact',
  method: 'POST',
  path: '/v1/applications/:applicationId/resume-artifact',
  params: strict({ applicationId: Id }),
  body: strict({ fileId: Id }),
  response: z.object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(127),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    size: z.number().int().positive().max(MAX_INLINE_RESUME_BYTES),
    contentBase64: z.base64().max(Math.ceil(MAX_INLINE_RESUME_BYTES / 3) * 4),
  }),
  auth: {
    kind: 'owner',
    audiences: ['extension'],
    resource: 'application',
    idParam: 'applicationId',
  },
  externalIo: true,
  rateLimit: 'render',
});

export const jobsSave = defineContract({
  id: 'jobs.save',
  method: 'POST',
  path: '/v1/jobs/save',
  body: strict({ url: PageUrl, title: z.string().trim().min(1).max(300) }),
  response: z.object({ id: Id, created: z.boolean() }),
  auth: { kind: 'authenticated', audiences: ['web', 'extension'] },
});
