/**
 * Every extension-internal message, as one Zod union per direction (T-408 §5, S1, TM-EXT-01).
 *
 * Content scripts run beside a hostile page, so the background treats their messages as input:
 * size-capped, strict (no unknown keys) and closed over a fixed set of types. A content message
 * never names an application or a URL; the background takes the URL from `sender.url`.
 */
import { ATS_KINDS, FillPlanSchema } from '@autopilot/ats-core';
import { z } from 'zod';

/** Largest message the background accepts from a content script or the panel. */
export const MAX_INBOUND_BYTES = 64 * 1024;

const count = z.number().int().nonnegative().max(1000);

export const FillSummary = z.strictObject({
  filled: count,
  needsYou: count,
  skipped: count,
  issues: count,
  challenge: z.boolean(),
});
export type FillSummary = z.infer<typeof FillSummary>;

export const DetectedOutcome = z.enum(['confirmation', 'validation_errors', 'challenge', 'none']);

export const ContentMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('page.ready'), ats: z.enum(ATS_KINDS) }),
  z.strictObject({ type: z.literal('plan.request') }),
  z.strictObject({ type: z.literal('fill.result'), summary: FillSummary }),
  z.strictObject({ type: z.literal('submit.observed') }),
  z.strictObject({ type: z.literal('outcome.detected'), outcome: DetectedOutcome }),
]);
export type ContentMessage = z.infer<typeof ContentMessage>;

const tabId = z
  .number()
  .int()
  .nonnegative()
  .max(2 ** 31);

export const PanelMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('panel.state') }),
  z.strictObject({ type: z.literal('panel.fill'), tabId }),
  z.strictObject({ type: z.literal('panel.saveJob'), tabId }),
  z.strictObject({ type: z.literal('pair.start') }),
  z.strictObject({ type: z.literal('pair.disconnect') }),
  z.strictObject({ type: z.literal('panel.setPrefs'), autoFillOnOpen: z.boolean() }),
]);
export type PanelMessage = z.infer<typeof PanelMessage>;

/** Background → content script. The plan holds values; it lives in memory only. */
export const BackgroundMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('fill.start') }),
  z.strictObject({ type: z.literal('page.info') }),
  z.strictObject({ type: z.literal('plan'), applicationId: z.uuid(), plan: FillPlanSchema }),
]);
export type BackgroundMessage = z.infer<typeof BackgroundMessage>;

/** Serialized size in UTF-16 code units (an upper bound on what Chrome structured-clones). */
export function messageSize(raw: unknown): number {
  try {
    return (JSON.stringify(raw) as string | undefined)?.length ?? 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

/** The content script's answer to `page.info`: page text, so untrusted and capped. */
export const PageInfoReply = z.strictObject({ title: z.string().max(1000) });
