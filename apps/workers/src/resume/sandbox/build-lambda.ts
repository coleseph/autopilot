/** Builds the Lambda bundle (entry lambda.ts) into apps/workers/dist/resume-extract/. */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSandbox } from './build.js';

const here = dirname(fileURLToPath(import.meta.url));
const out = await buildSandbox(join(here, '../../../dist/resume-extract'), join(here, 'lambda.ts'));
process.stdout.write(`${out}\n`);
