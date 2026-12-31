/**
 * T-805: where a trace comes from. Every write that a later reader joins on carries a
 * `TraceOrigin`, made only by packages/observability/src/origin.ts from inside a live span
 * (docs/design/T-805.md section 2). A trace id is the W3C 32-hex id, the same value as the API's
 * `req.id`; it is S0 (random, about no one) and never used for authorization.
 */
import { z } from 'zod';
import type { Audience } from './route';
import type { ScheduledJobName } from './schedule';

export const TraceIdSchema = z.string().regex(/^(?!0{32})[0-9a-f]{32}$/);
export type TraceId = z.infer<typeof TraceIdSchema>;

/** W3C headers only (T-105 design section 3.3); the shape that rides in workflow inputs and outbox rows. */
export interface TraceCarrierRef {
  readonly traceparent: string;
  readonly tracestate?: string | undefined;
}

/** Work with no upstream that is not a scheduled job: it starts a real root span and names why. */
export const SYSTEM_TASKS = [
  'migrate',
  'ops_script',
  'deletion_ledger_reapply',
  'worker_slots',
  'job_scheduler',
  'outbox_drain',
  /** T-950: one board's refresh in a crawl lane (a claim, a fetch, a fenced write). */
  'crawl_board',
  /** T-950: a lane's idle poll for its next due board, and the backlog gauge sample. */
  'crawl_lane',
  /** T-821: one batch of posting details in a crawl lane (reads, then a fenced write). */
  'crawl_detail',
  /** T-968: one round of the employer worker's listing loop. */
  'employer_listing',
  /** T-966: one round of the employer worker's company check loop. */
  'employer_verification',
  /** T-863: budget and ledger rows of a visitor's model call, kept out of the request's trace. */
  'guest_model_call',
] as const;
export type SystemTask = (typeof SYSTEM_TASKS)[number];

export type TraceOrigin =
  | {
      readonly kind: 'request';
      readonly traceId: TraceId;
      readonly carrier: TraceCarrierRef;
      /** Null until the principal resolves, and on routes that have none (sign-in, webhooks). */
      readonly audience: Audience | null;
      /** The provider session id for web, `pair:<id>` for a paired extension or phone, otherwise null. */
      readonly sessionId: string | null;
    }
  | {
      readonly kind: 'workflow';
      readonly traceId: TraceId;
      readonly carrier: TraceCarrierRef;
      readonly workflowId: string;
    }
  | {
      readonly kind: 'system';
      readonly traceId: TraceId;
      readonly carrier: TraceCarrierRef;
      readonly job: ScheduledJobName | SystemTask;
    };
