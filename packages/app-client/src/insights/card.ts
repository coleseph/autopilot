/**
 * The weekly insight card Today shows (T-511). The "sample too small" state stays visible
 * (watchdog review of T-507): hiding it would make the card look like it has nothing to say. The
 * source registry that feeds it stays in web, because it uses `globalThis`.
 */
export type InsightCard =
  | {
      readonly status: 'ready';
      readonly id: string;
      readonly headline: string;
      readonly detail: string;
      readonly sampleSize: number;
    }
  | { readonly status: 'too_small'; readonly sampleSize: number; readonly needed: number };
