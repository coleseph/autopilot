/**
 * The per-environment deploy sequence (T-702 section 8), kept out of YAML so its ordering and its
 * rollback are unit-tested. The workflow only authenticates, builds and pushes, then runs this.
 *
 *   platform stack (migrate task definition, infra) → migrate task (exit 0 or stop)
 *   → services stack (CloudFormation waits for steady state; the circuit breaker rolls a bad task back)
 *   → smoke test → record last good digests
 *   on smoke failure: redeploy the services stack with the last good digests, then fail.
 *
 * The schema stays migrated on a rollback: migrations are expand/contract, so the previous release
 * runs on it (CLAUDE.md). No credential is read here; AWS access comes from the runner's OIDC session.
 */
import { z } from 'zod';
import {
  clusterName,
  deployParameterPrefix,
  migrateFamily,
  migrateLogGroupName,
  platformStackName,
  servicesStackName,
} from '../../infra/src/names.ts';
import { formatSmoke, smoke, type SmokeResult } from './smoke.ts';

const Digest = z.string().regex(/^sha256:[0-9a-f]{64}$/u, 'image must be a sha256 digest');

export const ImagesSchema = z.strictObject({
  api: Digest,
  workers: Digest,
  web: Digest,
  admin: Digest,
  clamav: Digest,
  // CO-17: the Auto runner image. Its task definition lives in the platform stack, not services.
  runner: Digest,
});
export type Images = z.infer<typeof ImagesSchema>;

export const LastGoodSchema = z.strictObject({
  // A record written before CO-17 has no runner digest; a rollback fills it from this deploy.
  images: ImagesSchema.partial({ runner: true }),
  commit: z.string().regex(/^[0-9a-f]{7,40}$/u),
  at: z.iso.datetime(),
});
export type LastGood = z.infer<typeof LastGoodSchema>;

export type DeployEnv = 'dev' | 'staging' | 'prod';

export interface Exec {
  (
    cmd: string,
    args: readonly string[],
    opts?: { cwd?: string },
  ): Promise<{
    code: number;
    stdout: string;
    stderr: string;
  }>;
}

export interface DeployInput {
  readonly env: DeployEnv;
  readonly images: Images;
  readonly commit: string;
  readonly domain: string;
  readonly infraDir: string;
  readonly exec: Exec;
  readonly log: (line: string) => void;
  readonly now?: () => Date;
  readonly smokeFn?: (o: { apiOrigin: string; appOrigin: string }) => Promise<SmokeResult>;
}

export class DeployError extends Error {
  constructor(
    readonly step: string,
    message: string,
  ) {
    super(`${step}: ${message}`);
    this.name = 'DeployError';
  }
}

export const lastGoodName = (env: string): string => `${deployParameterPrefix(env)}/last-good`;

async function must(
  input: DeployInput,
  step: string,
  cmd: string,
  args: readonly string[],
  cwd?: string,
): Promise<string> {
  const r = await input.exec(cmd, args, cwd === undefined ? undefined : { cwd });
  if (r.code !== 0) {
    throw new DeployError(step, `${cmd} exited ${String(r.code)}: ${r.stderr.trim().slice(-500)}`);
  }
  return r.stdout;
}

const StackOutputs = z.array(z.strictObject({ OutputKey: z.string(), OutputValue: z.string() }));

async function platformOutputs(input: DeployInput): Promise<Record<string, string>> {
  const out = await must(input, 'read platform outputs', 'aws', [
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    platformStackName(input.env),
    '--query',
    'Stacks[0].Outputs',
    '--output',
    'json',
  ]);
  return Object.fromEntries(
    StackOutputs.parse(JSON.parse(out)).map((o) => [o.OutputKey, o.OutputValue]),
  );
}

function cdkDeploy(input: DeployInput, stack: string, images: Images): Promise<string> {
  return must(
    input,
    `cdk deploy ${stack}`,
    'pnpm',
    [
      'exec',
      'cdk',
      'deploy',
      stack,
      '--exclusively',
      '--require-approval',
      'never',
      '-c',
      `images=${JSON.stringify(images)}`,
    ],
    input.infraDir,
  );
}

const RunTask = z.object({
  tasks: z.array(z.object({ taskArn: z.string() })),
  failures: z.array(z.object({ reason: z.string().optional() })),
});
const DescribeTasks = z.object({
  tasks: z.array(
    z.object({
      stoppedReason: z.string().optional(),
      containers: z.array(
        z.object({ exitCode: z.number().optional(), reason: z.string().optional() }),
      ),
    }),
  ),
});
const LogEvents = z.object({ events: z.array(z.object({ message: z.string() })) });

const FULL_COMMIT = /^[0-9a-f]{40}$/u;

/**
 * T-959: the migrate task records the commit this deploy runs, so a pilot review counts only for
 * the build it read. The commit is public, not a secret, so a RunTask override is fine. A short
 * commit is not passed: the task then clears the record and no route can widen (fails closed).
 */
export function commitOverride(commit: string): string[] {
  if (!FULL_COMMIT.test(commit)) return [];
  const environment = [{ name: 'DEPLOY_COMMIT_SHA', value: commit }];
  return [
    '--overrides',
    JSON.stringify({ containerOverrides: [{ name: 'migrate', environment }] }),
  ];
}

/** The RunTask call for the migrate task, with the deployed commit passed in (T-959). */
function runTaskArgs(
  input: DeployInput,
  cluster: string,
  network: { subnets: string; sg: string },
  recordCommit: boolean,
): string[] {
  const { subnets, sg } = network;
  return [
    'ecs',
    'run-task',
    '--cluster',
    cluster,
    '--task-definition',
    migrateFamily(input.env),
    '--launch-type',
    'FARGATE',
    '--count',
    '1',
    '--started-by',
    `deploy-${input.commit.slice(0, 7)}`,
    '--network-configuration',
    `awsvpcConfiguration={subnets=[${subnets}],securityGroups=[${sg}],assignPublicIp=DISABLED}`,
    ...(recordCommit ? commitOverride(input.commit) : []),
    '--output',
    'json',
  ];
}

/**
 * Runs the migrate task once and requires exit code 0 (AC 3). Returns the log lines it printed.
 * With recordCommit false it passes no DEPLOY_COMMIT_SHA, so the task clears the deployed commit
 * (T-959); the schema is already migrated then, so nothing else changes.
 */
export async function runMigrate(input: DeployInput, recordCommit = true): Promise<string[]> {
  const outputs = await platformOutputs(input);
  const subnets = outputs['PrivateSubnetIds'];
  const sg = outputs['MigrateSecurityGroupId'];
  if (subnets === undefined || sg === undefined)
    throw new DeployError(
      'migrate',
      'platform stack lacks PrivateSubnetIds or MigrateSecurityGroupId',
    );
  const cluster = clusterName(input.env);
  const started = RunTask.parse(
    JSON.parse(
      await must(
        input,
        'migrate: run task',
        'aws',
        runTaskArgs(input, cluster, { subnets, sg }, recordCommit),
      ),
    ),
  );
  const taskArn = started.tasks[0]?.taskArn;
  if (taskArn === undefined || started.failures.length > 0)
    throw new DeployError(
      'migrate',
      `could not start: ${started.failures[0]?.reason ?? 'no task'}`,
    );
  await must(input, 'migrate: wait', 'aws', [
    'ecs',
    'wait',
    'tasks-stopped',
    '--cluster',
    cluster,
    '--tasks',
    taskArn,
  ]);
  const described = DescribeTasks.parse(
    JSON.parse(
      await must(input, 'migrate: describe', 'aws', [
        'ecs',
        'describe-tasks',
        '--cluster',
        cluster,
        '--tasks',
        taskArn,
        '--output',
        'json',
      ]),
    ),
  );
  const container = described.tasks[0]?.containers[0];
  const taskId = taskArn.split('/').at(-1) ?? '';
  const logs = LogEvents.parse(
    JSON.parse(
      await must(input, 'migrate: logs', 'aws', [
        'logs',
        'get-log-events',
        '--log-group-name',
        migrateLogGroupName(input.env),
        '--log-stream-name',
        `migrate/migrate/${taskId}`,
        '--limit',
        '100',
        '--output',
        'json',
      ]),
    ),
  );
  const lines = logs.events.map((e) => e.message);
  for (const line of lines) input.log(`  migrate: ${line}`);
  if (container?.exitCode !== 0) {
    throw new DeployError(
      'migrate',
      `exit code ${String(container?.exitCode)} (${container?.reason ?? described.tasks[0]?.stoppedReason ?? 'no reason'}); services were not changed`,
    );
  }
  return lines;
}

async function readLastGood(input: DeployInput): Promise<LastGood | undefined> {
  const r = await input.exec('aws', [
    'ssm',
    'get-parameter',
    '--name',
    lastGoodName(input.env),
    '--query',
    'Parameter.Value',
    '--output',
    'text',
  ]);
  if (r.code !== 0) {
    if (r.stderr.includes('ParameterNotFound')) return undefined;
    throw new DeployError('last good', `could not read: ${r.stderr.trim().slice(-300)}`);
  }
  return LastGoodSchema.parse(JSON.parse(r.stdout.trim()));
}

export async function deploy(input: DeployInput): Promise<void> {
  const { env, images, log } = input;
  const steps = (s: string): void => {
    log(`[${env}] ${s}`);
  };
  const previous = await readLastGood(input);
  steps(`platform stack ${platformStackName(env)}`);
  await cdkDeploy(input, platformStackName(env), images);
  steps('migrate task');
  await runMigrate(input);
  steps(`services stack ${servicesStackName(env)}`);
  try {
    await cdkDeploy(input, servicesStackName(env), images);
  } catch (err) {
    // CloudFormation already rolled the failed update back (circuit breaker); nothing to redo.
    const why = `${err instanceof Error ? err.message : 'deploy failed'} (rolled back by CloudFormation)`;
    throw new DeployError('services', await clearDeployedCommit(input, why));
  }
  steps('smoke test');
  const origins = {
    apiOrigin: `https://api.${input.domain}`,
    appOrigin: `https://app.${input.domain}`,
  };
  const result = await (input.smokeFn ?? smoke)(origins);
  log(formatSmoke(result));
  if (!result.ok) {
    if (previous === undefined)
      throw new DeployError('smoke', 'failed and there is no last good release to roll back to');
    steps(`smoke failed: rolling services back to ${previous.commit.slice(0, 7)}`);
    // Only the services stack moves back. The runner digest is used only by the platform stack,
    // which keeps this deploy's image, so an old record without one takes the current digest.
    await cdkDeploy(input, servicesStackName(env), {
      ...previous.images,
      runner: previous.images.runner ?? images.runner,
    });
    const why = `failed; services rolled back to ${previous.commit.slice(0, 7)}`;
    throw new DeployError('smoke', await clearDeployedCommit(input, why));
  }
  const record: LastGood = {
    images,
    commit: input.commit,
    at: (input.now?.() ?? new Date()).toISOString(),
  };
  await must(input, 'record last good', 'aws', [
    'ssm',
    'put-parameter',
    '--name',
    lastGoodName(env),
    '--type',
    'String',
    '--overwrite',
    '--value',
    JSON.stringify(LastGoodSchema.parse(record)),
  ]);
  steps(`done: ${input.commit.slice(0, 7)} is the last good release`);
}

/**
 * T-959: after the services stack moves back (CloudFormation rollback or smoke rollback), the
 * deployed-commit record would still name this commit while the previous build runs, and a pilot
 * review of this commit could then widen a route. Clear it (fails closed) and say if that failed.
 */
async function clearDeployedCommit(input: DeployInput, why: string): Promise<string> {
  input.log(`[${input.env}] clearing the deployed commit: the services are not on this build`);
  try {
    await runMigrate(input, false);
    return `${why}; deployed commit cleared`;
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    return `${why}; clearing the deployed commit ALSO FAILED (${reason}), so it still names ${input.commit.slice(0, 7)}: clear it before any pilot review`;
  }
}

/** The planned steps, printed instead of run when DEPLOY_DRY_RUN=1 (CI checks the sequence). */
export function plan(env: DeployEnv, domain: string): string[] {
  return [
    `read ${lastGoodName(env)}`,
    `cdk deploy ${platformStackName(env)} --exclusively -c images=<digests>`,
    `ecs run-task ${migrateFamily(env)} on ${clusterName(env)}; require exit code 0`,
    `cdk deploy ${servicesStackName(env)} --exclusively -c images=<digests>`,
    `smoke https://api.${domain}/readyz, https://app.${domain}/login, https://app.${domain}/readyz`,
    `on smoke failure: cdk deploy ${servicesStackName(env)} with the last good digests, then fail`,
    `after any services rollback: ecs run-task ${migrateFamily(env)} without DEPLOY_COMMIT_SHA (clears the deployed commit)`,
    `write ${lastGoodName(env)}`,
  ];
}
