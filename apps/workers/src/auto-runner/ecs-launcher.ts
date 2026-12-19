/**
 * The production `RunnerLauncher` (T-409 part 3a): one Fargate task per attempt.
 *
 * The attempt token never goes into `RunTask` parameters (CloudTrail logs them). It is written to
 * a one-attempt env file in the hand-off bucket and only that object's ARN is passed as
 * `environmentFiles`; the task execution role reads it once at start. Release stops the task and
 * deletes EVERY version of the file (the bucket is versioned). Tasks are tagged at RunTask, which
 * is what lets the launcher's IAM stop only runner tasks (never an API or worker task).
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
import type { RunnerLauncher } from './attempt.js';

export const RUNNER_TAG = { key: 'autopilot:role', value: 'auto-runner' } as const;
export const HANDOFF_PREFIX = 'attempts/';
const CONTAINER = 'runner';

export interface EcsLauncherConfig {
  readonly cluster: string;
  /** The task definition family (the latest active revision runs). */
  readonly taskDefinition: string;
  readonly subnets: readonly string[];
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
            tags: [{ key: RUNNER_TAG.key, value: RUNNER_TAG.value }],
            networkConfiguration: {
              awsvpcConfiguration: {
                subnets: [...config.subnets],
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
      if (taskArn !== 'none') {
        await deps.ecs
          .send(
            new StopTaskCommand({
              cluster: config.cluster,
              task: taskArn,
              reason: 'attempt finished',
            }),
          )
          // Already stopped is fine; the env file is deleted either way.
          .catch(() => undefined);
      }
      await deleteEnvFile(deps, attemptId);
    },
  };
}
