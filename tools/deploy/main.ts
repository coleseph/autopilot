/**
 * CLI for the deploy workflow:  tsx tools/deploy/main.ts deploy|smoke
 *   deploy: DEPLOY_ENV, DEPLOY_IMAGES (JSON of sha256 digests), DEPLOY_COMMIT, DEPLOY_DOMAIN
 *           (DEPLOY_DRY_RUN=1 prints the plan and runs nothing)
 *   smoke:  DEPLOY_DOMAIN
 */
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { deploy, ImagesSchema, plan, type Exec } from './deploy.ts';
import { formatSmoke, smoke } from './smoke.ts';

const Env = z.object({
  DEPLOY_ENV: z.enum(['dev', 'staging', 'prod']),
  DEPLOY_DOMAIN: z.string().regex(/^[a-z0-9.-]+$/u),
});

const exec: Exec = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      [...args],
      { cwd: opts?.cwd, maxBuffer: 32 * 1024 * 1024, env: process.env },
      (err, stdout, stderr) => {
        const code = err === null ? 0 : typeof err.code === 'number' ? err.code : 1;
        resolve({ code, stdout, stderr });
      },
    );
  });

async function main(): Promise<number> {
  const mode = process.argv[2];
  const env = Env.parse(process.env);
  if (mode === 'smoke') {
    const r = await smoke({
      apiOrigin: `https://api.${env.DEPLOY_DOMAIN}`,
      appOrigin: `https://app.${env.DEPLOY_DOMAIN}`,
    });
    console.log(formatSmoke(r));
    return r.ok ? 0 : 1;
  }
  if (mode !== 'deploy') throw new Error('usage: main.ts deploy|smoke');
  if (process.env['DEPLOY_DRY_RUN'] === '1') {
    for (const line of plan(env.DEPLOY_ENV, env.DEPLOY_DOMAIN)) console.log(`[dry-run] ${line}`);
    return 0;
  }
  await deploy({
    env: env.DEPLOY_ENV,
    domain: env.DEPLOY_DOMAIN,
    images: ImagesSchema.parse(JSON.parse(process.env['DEPLOY_IMAGES'] ?? '{}')),
    commit: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/u)
      .parse(process.env['DEPLOY_COMMIT']),
    infraDir: 'infra',
    exec,
    log: (l) => {
      console.log(l);
    },
  });
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    console.error(err instanceof Error ? err.message : 'deploy failed');
    process.exit(1);
  },
);
