/**
 * COGS report rendering (T-508 section 9): Markdown for people, CSV for spreadsheets. The input is
 * already aggregated with a minimum group size (packages/db cogs.ts); nothing here adds detail.
 */
import type { CogsReport } from '@autopilot/db';

const money = (n: number) => n.toFixed(4);

export function cogsMarkdown(r: CogsReport): string {
  const out = [
    `# COGS report ${r.window.from} to ${r.window.to}`,
    '',
    `Groups with fewer than ${String(r.minGroup)} users are left out. Amounts in USD.`,
    '',
    '## Per submitted application (model cost)',
    '',
    '| Lane | ATS | Applications | Users | p50 | p90 | Mean |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
    ...r.perApplication.map(
      (a) =>
        `| ${a.lane} | ${a.ats} | ${String(a.applications)} | ${String(a.users)} | ${money(a.p50Usd)} | ${money(a.p90Usd)} | ${money(a.meanUsd)} |`,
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
  ];
  return out.join('\n');
}

export function cogsCsv(r: CogsReport): string {
  const rows = [
    'section,lane,ats,month,applications,users,p50_usd,p90_usd,mean_usd,embed_mean_usd,voice_mean_usd,total_mean_usd',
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
        money(m.llmMeanUsd),
        money(m.embedMeanUsd),
        money(m.voiceMeanUsd),
        money(m.totalMeanUsd),
      ].join(','),
    ),
    ['shared', '', '', '', '', '', '', '', money(r.sharedLlmUsd), '', '', ''].join(','),
  ];
  return `${rows.join('\n')}\n`;
}
