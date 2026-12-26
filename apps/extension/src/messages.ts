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

/**
 * What the content script in a subframe reports about its own placement (T-726 §2.3). Untrusted:
 * the background applies `checkEmbed` and never lets it choose an application or a URL.
 */
export const EmbedReport = z.strictObject({
  /** `location.ancestorOrigins.length`. */
  depth: z.number().int().min(0).max(50),
  /** `ancestorOrigins[depth - 1]`; null when there is none. Display and policy only. */
  topOrigin: z.string().max(300).nullable(),
  width: z.number().int().min(0).max(100_000),
  height: z.number().int().min(0).max(100_000),
  /** Intersection Observer v2 `isVisible`; absent when the browser does not report it. */
  visible: z.boolean().optional(),
});
export type EmbedReport = z.infer<typeof EmbedReport>;

export const ContentMessage = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('page.ready'),
    ats: z.enum(ATS_KINDS),
    embed: EmbedReport.optional(),
  }),
  z.strictObject({ type: z.literal('plan.request') }),
  z.strictObject({ type: z.literal('fill.result'), summary: FillSummary }),
  z.strictObject({ type: z.literal('submit.observed') }),
  z.strictObject({ type: z.literal('outcome.detected'), outcome: DetectedOutcome }),
  /** A resume the current plan attaches; the background checks the id against that plan (§18). */
  z.strictObject({ type: z.literal('file.request'), fileId: z.uuid() }),
]);
export type ContentMessage = z.infer<typeof ContentMessage>;

const tabId = z
  .number()
  .int()
  .nonnegative()
  .max(2 ** 31);

export const PanelMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('panel.state') }),
  z.strictObject({
    type: z.literal('panel.fill'),
    tabId,
    /** Which frame to fill when a tab has more than one eligible form (T-726 §2.3.6). */
    frameId: z
      .number()
      .int()
      .nonnegative()
      .max(2 ** 31)
      .optional(),
  }),
  z.strictObject({ type: z.literal('panel.saveJob'), tabId }),
  z.strictObject({ type: z.literal('pair.start') }),
  z.strictObject({ type: z.literal('pair.disconnect') }),
  z.strictObject({ type: z.literal('panel.setPrefs'), autoFillOnOpen: z.boolean() }),
  /** The ready list (T-732 §5): names only, never a URL. */
  z.strictObject({ type: z.literal('panel.ready') }),
  /** Opens one ready job; the background looks up and checks its URL itself. */
  z.strictObject({ type: z.literal('panel.openReady'), applicationId: z.uuid() }),
  /** The send approval's status line and the one stop button (T-955 part 3): read and stop only, never turn on. */
  z.strictObject({ type: z.literal('panel.sending') }),
  z.strictObject({ type: z.literal('panel.stopSending') }),
  /** Opens the web review page for the tab's refused plan (T-708 §11); the id stays in the background. */
  z.strictObject({ type: z.literal('panel.openReview'), tabId }),
]);
export type PanelMessage = z.infer<typeof PanelMessage>;

/** Background → content script. The plan holds values; it lives in memory only. */
export const BackgroundMessage = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('fill.start') }),
  z.strictObject({ type: z.literal('page.info') }),
  /** Asks a subframe for a fresh EmbedReport (rechecked at fill.start). */
  z.strictObject({ type: z.literal('embed.probe') }),
  z.strictObject({ type: z.literal('plan'), applicationId: z.uuid(), plan: FillPlanSchema }),
]);
export type BackgroundMessage = z.infer<typeof BackgroundMessage>;

/** Background → side panel: a plan in this tab waits for the user's approval on the web. */
export const PanelNotice = z.strictObject({
  type: z.literal('fill.notice'),
  tabId,
  notice: z.literal('awaiting_review'),
});
export type PanelNotice = z.infer<typeof PanelNotice>;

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

/** Largest file carried to a form, as in FillPlanSchema's file handle (MAX_EXTENSION_FILE_BYTES). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/** The background's answer to `file.request`: the bytes as base64, or a refusal. */
export const FileReply = z.union([
  z.strictObject({
    type: z.literal('file'),
    base64: z
      .string()
      .max(Math.ceil(MAX_FILE_BYTES / 3) * 4)
      .regex(/^[A-Za-z0-9+/]*={0,2}$/),
  }),
  z.strictObject({ error: z.string().max(40) }),
]);
export type FileReply = z.infer<typeof FileReply>;
