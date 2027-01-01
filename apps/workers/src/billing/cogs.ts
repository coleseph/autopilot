/**
 * COGS report rendering (T-508 section 9): Markdown for people, CSV for spreadsheets. The input is
 * already aggregated with a minimum group size (packages/db cogs.ts); nothing here adds detail.
 */
import type { CogsReport } from '@autopilot/db';
import { DRAFT_COST_MICROS } from '@autopilot/llm-gateway';

const money = (n: number) => n.toFixed(4);

/**
 * T-980 D7: the user limits are computed from DRAFT_COST_MICROS, an estimate nothing had measured. When
 * the 95th percentile of what a finished application cost is above it, say so and name the constant:
 * a Pro user's 25 applications a day may not fit their people share.
 */
export function draftCostWarnings(r: CogsReport): string[] {
  const limit = DRAFT_COST_MICROS / 1_000_000;
  const over = r.perApplication.filter((a) => a.p95Usd > limit);
  if (over.length === 0) return [];
  return [
    '## Warning: a draft costs more than the estimate',
    '',
    `The 95th percentile of the cost of a finished application is above ${money(limit)} (DRAFT_COST_MICROS in packages/llm-gateway/src/plan-limits.ts) for: ${over.map((a) => `${a.lane} on ${a.ats} (${money(a.p95Usd)})`).join(', ')}. Raise the constant, which raises every user's people share, and check the daily ceiling still carries the active users (docs/runbooks/capacity.md).`,
    '',
  ];
}

export function cogsMarkdown(r: CogsReport): string {
  const out = [
    `# COGS report ${r.window.from} to ${r.window.to}`,
    '',
    `Groups with fewer than ${String(r.minGroup)} users are left out. Amounts in USD.`,
    '',
    '## Per submitted application (model cost)',
    '',
    '| Lane | ATS | Applications | Users | p50 | p90 | p95 | Mean |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...r.perApplication.map(
      (a) =>
        `| ${a.lane} | ${a.ats} | ${String(a.applications)} | ${String(a.users)} | ${money(a.p50Usd)} | ${money(a.p90Usd)} | ${money(a.p95Usd)} | ${money(a.meanUsd)} |`,
    ),
    '',
    '## Per active user per month',
    '',
    '| Month | Users | Model mean | Model p90 | Embeddings mean | Voice mean | Total mean |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
    ...r.perUserMonth.map(
      (m) =>
        `| ${m.month} | ${String(m.users)} | ${money(m.llmMeanUsd)} | ${money(m.llmP90Usd)} | ${money(m.embedMeanUsd)} | ${money(m.voiceMeanUsd)} | ${money(m.totalMeanUsd)} |`,
    ),
    '',
    `Shared model cost (job enrichment, no user): ${money(r.sharedLlmUsd)}`,
    '',
    ...draftCostWarnings(r),
  ];
  return out.join('\n');
}

export function cogsCsv(r: CogsReport): string {
  const rows = [
    'section,lane,ats,month,applications,users,p50_usd,p90_usd,p95_usd,mean_usd,embed_mean_usd,voice_mean_usd,total_mean_usd',
    ...r.perApplication.map((a) =>
      [
        'application',
        a.lane,
        a.ats,
        '',
        a.applications,
        a.users,
        money(a.p50Usd),
        money(a.p90Usd),
        money(a.p95Usd),
        money(a.meanUsd),
        '',
        '',
        '',
      ].join(','),
    ),
    ...r.perUserMonth.map((m) =>
      [
        'user_month',
        '',
        '',
        m.month,
        '',
        m.users,
        '',
        money(m.llmP90Usd),
        '',
        money(m.llmMeanUsd),
        money(m.embedMeanUsd),
        money(m.voiceMeanUsd),
        money(m.totalMeanUsd),
      ].join(','),
    ),
    ['shared', '', '', '', '', '', '', '', '', money(r.sharedLlmUsd), '', '', ''].join(','),
  ];
  return `${rows.join('\n')}\n`;
}
