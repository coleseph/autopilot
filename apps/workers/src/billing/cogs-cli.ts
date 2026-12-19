#!/usr/bin/env tsx
/**
 * `pnpm billing:cogs --from=YYYY-MM-DD --to=YYYY-MM-DD [--csv]` (T-508 section 9). Reads as the
 * analytics role in one read-only transaction and prints aggregates only: no user ids.
 *
 *   DATABASE_URL   a connection allowed to SET ROLE autopilot_analytics (the analytics login)
 */
import { loadCogsReport, withAnalyticsTx } from '@autopilot/db';
import { cogsCsv, cogsMarkdown } from './cogs.js';

const fail = (msg: string): never => {
  console.error(msg);
  process.exit(2);
};
const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') fail('DATABASE_URL is required');
const arg = (name: string) =>
  process.argv
    .slice(2)
    .find((a) => a.startsWith(`--${name}=`))
    ?.slice(name.length + 3);
const day = (name: string): Date => {
  const v = arg(name) ?? '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return fail(`--${name}=YYYY-MM-DD is required`);
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? fail(`--${name} is not a date`) : d;
};
const from = day('from');
const to = day('to');
if (!(from < to)) fail('--from must be before --to');

const report = await withAnalyticsTx({ connectionString: url as string }, (tx) =>
  loadCogsReport(tx, { from, to }),
);
process.stdout.write(process.argv.includes('--csv') ? cogsCsv(report) : cogsMarkdown(report));
