#!/usr/bin/env tsx
/**
 * `pnpm ops:bootstrap-jobs --file <directory.csv|json> [--stages 100,1000,all] [--i-mean-production]`
 * (T-834). The same command starts the load and resumes it after an interruption; see
 * docs/runbooks/job-database.md. Exit codes: 0 done, 3 still waiting for a stage to settle (run it
 * again), 4 stopped on a limit (read the reason, fix, run it again), 2 bad use.
 *
 *   DATABASE_URL   database (worker connection)
 *   ENV            dev, staging or prod; prod needs --i-mean-production
 */
import { readFileSync } from 'node:fs';
import { createDataAccess } from '@autopilot/db';
import { initTracing, withSystemTrace } from '@autopilot/observability';
import { DEFAULT_STAGES, runBootstrap, type Stage } from './bootstrap-jobs.js';

const fail = (msg: string): never => {
  console.error(msg);
  return process.exit(2);
};
const url = process.env['DATABASE_URL'];
if (url === undefined || url === '') fail('DATABASE_URL is required');
const env = process.env['ENV'] ?? 'dev';
if (!['dev', 'staging', 'prod'].includes(env)) fail('ENV must be dev, staging or prod');
const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args[i + 1];
};
const file = flag('--file');
const stagesText = flag('--stages');
const stages: readonly Stage[] =
  stagesText === undefined
    ? DEFAULT_STAGES
    : stagesText.split(',').map((x) => (x === 'all' ? 'all' : Number(x)));
if (stages.some((s) => s !== 'all' && !(Number.isInteger(s) && s > 0))) fail('bad --stages');

const data = createDataAccess({
  connectionString: url as string,
  max: 2,
  userRole: 'autopilot_worker',
});
const tracing = initTracing({ service: 'ops' });
let code: number;
try {
  const out = await withSystemTrace('ops_script', () =>
    runBootstrap(
      {
        data,
        directoryText: file === undefined ? undefined : readFileSync(file, 'utf8'),
        sleep: (ms) => new Promise<void>((r) => setTimeout(r, ms)),
        log: (l) => {
          console.log(l);
        },
      },
      {
        env: env as 'dev' | 'staging' | 'prod',
        allowProd: args.includes('--i-mean-production'),
        stages,
      },
    ),
  );
  console.log(JSON.stringify(out));
  code = out.status === 'done' ? 0 : out.status === 'waiting' ? 3 : 4;
} finally {
  await data.close();
  await tracing.shutdown().catch(() => undefined);
}
process.exit(code);
