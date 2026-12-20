/** T-714 AC 4: writes the capacity table into docs/policies/crawler-policy.md. `--check` fails on any diff. */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { withCapacityTable } from '../../packages/sources/src/core/capacity.js';
import * as prettier from 'prettier';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const file = path.join(root, 'docs/policies/crawler-policy.md');

const current = await readFile(file, 'utf8');
const options = (await prettier.resolveConfig(file)) ?? {};
const next = await prettier.format(withCapacityTable(current), { ...options, filepath: file });
if (process.argv.includes('--check')) {
  if (next !== current) {
    console.error('docs/policies/crawler-policy.md is out of date: run pnpm gen:capacity');
    process.exit(1);
  }
} else if (next !== current) {
  await writeFile(file, next);
}
