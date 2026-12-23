/**
 * Wording for Insights and the Today card (T-724). Pure: every number comes from the API's
 * response, and a sentence only restates numbers that are in it.
 */
import type { InsightView, InsightsResponse } from '@autopilot/contracts';
import type { InsightCard } from '../today/insight.js';
import type { FailureReason } from './support-api.js';

export const INSIGHT_FAILURE_TEXT: Readonly<Record<FailureReason, string>> = {
  signed_out: 'You have been signed out. Sign in again to continue.',
  step_up_required: 'Confirm it is you first, then try again.',
  enroll_factor: 'Set up an authenticator app first.',
  limit_reached: 'Too many attempts. Wait a minute and try again.',
  invalid: 'That did not look right. Try again.',
  not_found: 'That suggestion was already handled or is no longer available.',
  unavailable: 'Insights are not available right now. Try again in a minute.',
};

export const INSIGHT_NOTICES = {
  accepted: 'Marked as taken. We will keep tracking how it goes.',
  dismissed: 'Dismissed. It will not come back unless the numbers change a lot.',
} as const;
export type InsightNotice = keyof typeof INSIGHT_NOTICES;
export const isInsightNotice = (v: string | undefined): v is InsightNotice =>
  v !== undefined && Object.hasOwn(INSIGHT_NOTICES, v);

export const pct = (v: number): string => `${String(Math.round(v * 100))}%`;

export const sampleSize = (i: InsightView): number => i.better.n + i.worse.n;

export function headline(i: InsightView): string {
  switch (i.action.kind) {
    case 'set_min_fit':
      return `Applying only to roles with a fit of ${String(i.action.value)} or higher is getting more replies`;
    case 'attach_cover_letter':
      return 'Applications with a cover letter are getting more replies';
    case 'apply_early':
      return `Applying within ${String(i.action.maxPostingAgeDays)} days of a posting is getting more replies`;
  }
}

/** What the user would do, in one sentence. Nothing is done for them. */
export function actionSentence(i: InsightView): string {
  switch (i.action.kind) {
    case 'set_min_fit':
      return `Suggested: set your minimum fit to ${String(i.action.value)}.`;
    case 'attach_cover_letter':
      return 'Suggested: add a cover letter to your applications.';
    case 'apply_early':
      return `Suggested: apply within ${String(i.action.maxPostingAgeDays)} days of a posting.`;
  }
}

/** One group's evidence line: the reply rate with its range and the sample behind it. */
export function evidenceLine(g: InsightView['better']): string {
  return `${g.label}: ${pct(g.mean)} replied (likely ${pct(g.lo)} to ${pct(g.hi)}), ${String(g.n)} applications`;
}

export const confidenceLine = (i: InsightView): string =>
  `About ${pct(i.confidence)} sure the first group really does better.`;

/** Progress toward the first suggestion when there is none to show. */
export function progressLine(r: InsightsResponse): string {
  return `${String(r.totals.resolved)} of your ${String(r.totals.submitted)} submitted applications have an outcome. Each group we compare needs ${String(r.minSample)}.`;
}

export const isOpen = (i: InsightView): boolean => i.status === 'new';

/** The Today card: the strongest open suggestion, else how far along the user is. */
export function topCard(r: InsightsResponse): InsightCard | null {
  const open = r.items.filter(isOpen).sort((a, b) => b.confidence - a.confidence)[0];
  if (open !== undefined) {
    return {
      status: 'ready',
      id: open.id,
      headline: headline(open),
      detail: `${evidenceLine(open.better)}; ${evidenceLine(open.worse)}.`,
      sampleSize: sampleSize(open),
    };
  }
  if (r.items.length === 0 && r.totals.resolved < r.minSample) {
    return { status: 'too_small', sampleSize: r.totals.resolved, needed: r.minSample };
  }
  return null;
}
