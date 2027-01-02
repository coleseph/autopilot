/**
 * The production `RunnerLauncher` (T-409 part 3a): one Fargate task per attempt.
 *
 * The attempt token never goes into `RunTask` parameters (CloudTrail logs them). It is written to
 * a one-attempt env file in the hand-off bucket and only that object's ARN is passed as
 * `environmentFiles`; the task execution role reads it once at start. Release stops the task and
 * deletes EVERY version of the file (the bucket is versioned). Tasks are tagged at RunTask, which
 * is what lets the launcher's IAM stop only runner tasks (never an API or worker task).
 *
 * CO-17: an attempt runs only in its vendor's runner subnets, which the Network Firewall lets reach
 * only that vendor's exact hosts. The vendor comes from the target host by exact membership in the
 * vendor's target list (lowercased, trailing dot stripped, never a suffix match); any other host is
 * refused before anything is written or started.
 */
import {
  DescribeTasksCommand,
  RunTaskCommand,
  StopTaskCommand,
  type ECSClient,
} from '@aws-sdk/client-ecs';
import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  PutObjectCommand,
  type S3Client,
} from '@aws-sdk/client-s3';
import { vendorForTarget, type AutoVendor } from '@autopilot/contracts/auto-egress';
import type { RunnerLauncher } from './attempt.js';

export const RUNNER_TAG = { key: 'autopilot:role', value: 'auto-runner' } as const;
/** Second tag: which vendor's subnets the task ran in (audit and the flow-log join). */
export const VENDOR_TAG_KEY = 'autopilot:vendor';

/** The target host is not one of any vendor's exact targets: nothing was written or started. */
export class LaunchRefusedError extends Error {
  constructor() {
    super('the target host is not an Auto vendor target');
    this.name = 'LaunchRefusedError';
  }
}
export const HANDOFF_PREFIX = 'attempts/';
const CONTAINER = 'runner';

export interface EcsLauncherConfig {
  readonly cluster: string;
  /** The task definition family (the latest active revision runs). */
  readonly taskDefinition: string;
  /** Each vendor's runner subnet ids (infra RunnerNetwork.vendorSubnets). */
  readonly subnetsByVendor: Readonly<Record<AutoVendor, readonly string[]>>;
  readonly securityGroups: readonly string[];
  readonly bucket: string;
  /** KMS key the hand-off bucket encrypts with (S3 SSE-KMS). */
  readonly kmsKeyId: string;
}

export interface EcsLauncherDeps {
  readonly ecs: Pick<ECSClient, 'send'>;
  readonly s3: Pick<S3Client, 'send'>;
  readonly config: EcsLauncherConfig;
}

const keyFor = (attemptId: string): string => `${HANDOFF_PREFIX}${attemptId}.env`;

/** Deletes every version and delete marker of the attempt's env file. Idempotent. */
async function deleteEnvFile(deps: EcsLauncherDeps, attemptId: string): Promise<void> {
  const key = keyFor(attemptId);
  const listed = await deps.s3.send(
    new ListObjectVersionsCommand({ Bucket: deps.config.bucket, Prefix: key }),
  );
  const versions = [...(listed.Versions ?? []), ...(listed.DeleteMarkers ?? [])].filter(
    (v) => v.Key === key,
  );
  for (const v of versions)
    await deps.s3.send(
      new DeleteObjectCommand({
        Bucket: deps.config.bucket,
        Key: key,
        ...(v.VersionId ? { VersionId: v.VersionId } : {}),
      }),
    );
}

export function createEcsLauncher(deps: EcsLauncherDeps): RunnerLauncher {
  const { config } = deps;
  return {
    async launch(req) {
      const vendor = vendorForTarget(req.targetHost);
      const subnets = vendor === undefined ? [] : config.subnetsByVendor[vendor];
      if (vendor === undefined || subnets.length === 0) throw new LaunchRefusedError();
      const key = keyFor(req.attemptId);
      await deps.s3.send(
        new PutObjectCommand({
          Bucket: config.bucket,
          Key: key,
          // The task's own variables (ENV, the API URL) are in the task definition.
          Body: `ATTEMPT_TOKEN=${req.token}\n`,
          ServerSideEncryption: 'aws:kms',
          SSEKMSKeyId: config.kmsKeyId,
          ContentType: 'text/plain',
          CacheControl: 'no-store',
        }),
      );
      try {
        const out = await deps.ecs.send(
          new RunTaskCommand({
            cluster: config.cluster,
            taskDefinition: config.taskDefinition,
            launchType: 'FARGATE',
            count: 1,
            // An attempt id (a UUID) fits ECS's 36-character limit and ties the task to its file.
            startedBy: req.attemptId,
            tags: [
              { key: RUNNER_TAG.key, value: RUNNER_TAG.value },
              { key: VENDOR_TAG_KEY, value: vendor },
            ],
            networkConfiguration: {
              awsvpcConfiguration: {
                subnets: [...subnets],
                securityGroups: [...config.securityGroups],
                assignPublicIp: 'DISABLED',
              },
            },
            overrides: {
              containerOverrides: [
                {
                  name: CONTAINER,
                  environmentFiles: [{ type: 's3', value: `arn:aws:s3:::${config.bucket}/${key}` }],
                },
              ],
            },
          }),
        );
        const taskArn = out.tasks?.[0]?.taskArn;
        if (taskArn === undefined || (out.failures?.length ?? 0) > 0)
          throw new Error('the runner task did not start');
        return { taskArn };
      } catch (err) {
        // No task will read the file: it must not outlive the failed launch.
        await deleteEnvFile(deps, req.attemptId).catch(() => undefined);
        throw err;
      }
    },

    async status(taskArn) {
      const out = await deps.ecs.send(
        new DescribeTasksCommand({ cluster: config.cluster, tasks: [taskArn] }),
      );
      const task = out.tasks?.[0];
      return task === undefined || task.lastStatus === 'STOPPED' ? 'stopped' : 'running';
    },

    async release({ attemptId, taskArn }) {
      // T-759 AC 3: a stop that failed for a reason other than "no such task" is thrown, after the
      // env file is deleted, so the caller keeps the attempt's place until it lapses. A place is
      // given back only when the task is known to be stopped.
      let stopError: unknown;
      if (taskArn !== 'none') {
        await deps.ecs
          .send(
            new StopTaskCommand({
              cluster: config.cluster,
              task: taskArn,
              reason: 'attempt finished',
            }),
          )
          .catch((err: unknown) => {
            if (!isNoSuchTask(err)) stopError = err;
          });
      }
      await deleteEnvFile(deps, attemptId);
      if (stopError !== undefined) throw new Error('the runner task could not be stopped');
    },
  };
}

/**
 * ECS answers StopTask for a task it no longer knows with an InvalidParameterException whose
 * message is "The referenced task was not found."; that task is already gone. Nothing else counts:
 * a missing cluster, a malformed task id or any other refused parameter means the task may still
 * run, so the release fails and the attempt keeps its place until it lapses.
 */
function isNoSuchTask(err: unknown): boolean {
  const e = err as { name?: unknown; message?: unknown } | null;
  return (
    e?.name === 'InvalidParameterException' &&
    typeof e.message === 'string' &&
    /^the referenced task was not found\.?$/iu.test(e.message.trim())
  );
}
