/**
 * T-714 AC 4: writes the capacity table into docs/policies/crawler-policy.md.
 * T-832 AC 4: writes the last recorded crawl rehearsal into docs/runbooks/capacity.md.
 * `--check` fails on any diff.
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withCapacityTable } from '../../packages/sources/src/core/capacity.js';
import { withRehearsal } from '../crawl-sim/capacity-doc.js';
import type { RunRecord } from '../crawl-sim/record.js';
import { withMockCosts } from './mock-cost-doc.js';
import * as prettier from 'prettier';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const run = async (name: string): Promise<RunRecord> =>
  JSON.parse(await readFile(path.join(root, 'tools/crawl-sim/runs', name), 'utf8')) as RunRecord;
const recorded = { full: await run('recorded.json'), week: await run('recorded-week.json') };

const documents: readonly { readonly file: string; readonly write: (doc: string) => string }[] = [
  { file: 'docs/policies/crawler-policy.md', write: (doc) => withCapacityTable(doc) },
  {
    file: 'docs/runbooks/capacity.md',
    write: (doc) => withMockCosts(withRehearsal(doc, recorded)),
  },
];

let stale = false;
for (const { file, write } of documents) {
  const full = path.join(root, file);
  const current = await readFile(full, 'utf8');
  const options = (await prettier.resolveConfig(full)) ?? {};
  const next = await prettier.format(write(current), { ...options, filepath: full });
  if (next === current) continue;
  if (process.argv.includes('--check')) {
    console.error(`${file} is out of date: run pnpm gen:capacity`);
    stale = true;
  } else {
    await writeFile(full, next);
  }
}
if (stale) process.exit(1);
