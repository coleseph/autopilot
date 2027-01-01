/** T-980 D7: the COGS report warns when a draft costs more than the estimate the limits are built on. */
import type { CogsReport } from '@autopilot/db';
import { DRAFT_COST_MICROS } from '@autopilot/llm-gateway';
import { describe, expect, it } from 'vitest';
import { cogsCsv, cogsMarkdown, draftCostWarnings } from './cogs.js';

const row = (p95Usd: number) => ({
  lane: 'one_tap',
  ats: 'greenhouse',
  applications: 20,
  users: 12,
  p50Usd: 0.05,
  p90Usd: 0.07,
  p95Usd,
  meanUsd: 0.05,
});
const report = (p95Usd: number): CogsReport => ({
  window: { from: '2027-01-01', to: '2027-01-08' },
  minGroup: 10,
  perApplication: [row(p95Usd)],
  perUserMonth: [],
  sharedLlmUsd: 1,
});

describe('draft cost check (T-980 D7)', () => {
  const limit = DRAFT_COST_MICROS / 1_000_000;
  it('says nothing while the 95th percentile is at or under the estimate', () => {
    expect(draftCostWarnings(report(limit))).toEqual([]);
    expect(cogsMarkdown(report(0.05))).not.toContain('Warning');
  });
  it('warns above it and names the constant', () => {
    const md = cogsMarkdown(report(limit + 0.01));
    expect(md).toContain('## Warning: a draft costs more than the estimate');
    expect(md).toContain('DRAFT_COST_MICROS');
    expect(md).toContain('one_tap on greenhouse');
  });
  it('keeps every csv row as wide as its header', () => {
    const lines = cogsCsv({
      ...report(0.06),
      perUserMonth: [
        {
          month: '2027-01',
          users: 12,
          llmMeanUsd: 0.1,
          llmP90Usd: 0.2,
          embedMeanUsd: 0.01,
          voiceMeanUsd: 0.02,
          totalMeanUsd: 0.13,
        },
      ],
    })
      .trim()
      .split('\n');
    const width = (lines[0] ?? '').split(',').length;
    for (const l of lines) expect(l.split(',').length).toBe(width);
  });
});
