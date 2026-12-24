import { z } from 'zod';
import { defineContract } from '../route';

/** The CSP directives a violation can name; anything else is counted as `other` (a closed metric label). */
export const CSP_DIRECTIVES = [
  'default-src',
  'script-src',
  'script-src-elem',
  'script-src-attr',
  'style-src',
  'style-src-elem',
  'style-src-attr',
  'img-src',
  'font-src',
  'media-src',
  'connect-src',
  'worker-src',
  'manifest-src',
  'object-src',
  'frame-src',
  'child-src',
  'base-uri',
  'form-action',
  'frame-ancestors',
] as const;
export type CspDirective = (typeof CSP_DIRECTIVES)[number] | 'other';

/** Reports larger than this are refused (413); a real violation report is well under 2 KiB. */
export const CSP_REPORT_MAX_BYTES = 8 * 1024;

/**
 * Where browsers send Content-Security-Policy violation reports (T-804, F-29). Public and anonymous:
 * the browser sends no cookie and the page may be signed out. The body is not parsed here: the
 * handler reads the raw bytes, keeps the violated directive, the blocked origin and the page path
 * (no query, ids replaced), counts it as a metric, and answers the same for any input.
 */
export const cspReport = defineContract({
  id: 'csp.report',
  method: 'POST',
  path: '/v1/csp-report',
  response: z.object({ ok: z.literal(true) }),
  auth: { kind: 'public' },
  rateLimit: 'csp',
  bodyLimitBytes: CSP_REPORT_MAX_BYTES,
});
