/**
 * `pnpm crawl:rehearsal`: one rehearsal from the command line (T-832).
 * CRAWL_SIM_BOARDS and CRAWL_SIM_DAYS change the size; the full size is the default.
 * Writes the run record (JSON) and the report (Markdown) to CRAWL_SIM_OUT.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { installTestTracer } from '../../packages/observability/src/test-support.js';
import { failed, judge } from './gates.js';
import { rehearse } from './rehearsal.js';
import { FULL_SIZE } from './sizes.js';
import { renderReport } from './report.js';

function numberFrom(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0)
    throw new Error(`${name} must be a whole number above 0`);
  return value;
}

async function main(): Promise<void> {
  // Every system transaction wants a live trace; the rehearsal exports none.
  installTestTracer();
  const out = process.env['CRAWL_SIM_OUT'] ?? 'crawl-rehearsal';
  const record = await rehearse({
    ...FULL_SIZE,
    boards: numberFrom('CRAWL_SIM_BOARDS', FULL_SIZE.boards),
    days: numberFrom('CRAWL_SIM_DAYS', FULL_SIZE.days),
    keepDatabase: process.env['CRAWL_SIM_KEEP'] === '1',
    log: (line) => {
      process.stdout.write(`${line}\n`);
    },
  });
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, 'record.json'), `${JSON.stringify(record, null, 1)}\n`);
  writeFileSync(join(out, 'report.md'), renderReport(record));
  const red = failed(judge(record));
  for (const verdict of red)
    process.stdout.write(`RED ${verdict.name}: ${verdict.value} (target ${verdict.target})\n`);
  process.exitCode = red.length === 0 ? 0 : 1;
}

await main();
