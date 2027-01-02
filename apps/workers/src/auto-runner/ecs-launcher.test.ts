import { DescribeTasksCommand, RunTaskCommand, StopTaskCommand } from '@aws-sdk/client-ecs';
import {
  DeleteObjectCommand,
  ListObjectVersionsCommand,
  type PutObjectCommand,
} from '@aws-sdk/client-s3';
import { describe, expect, it } from 'vitest';
import { createEcsLauncher, LaunchRefusedError, type EcsLauncherConfig } from './ecs-launcher.js';

const config: EcsLauncherConfig = {
  cluster: 'cluster-1',
  taskDefinition: 'autopilot-dev-auto-runner',
  subnetsByVendor: {
    greenhouse: ['subnet-gh-a', 'subnet-gh-b'],
    lever: ['subnet-lv-a', 'subnet-lv-b'],
    ashby: ['subnet-as-a', 'subnet-as-b'],
  },
  securityGroups: ['sg-1'],
  bucket: 'handoff-bucket',
  kmsKeyId: 'arn:aws:kms:us-east-1:111111111111:key/abc',
};
const ATTEMPT = '01a29056-4fd9-71e7-93c9-bf0b9ef80c77';
const TOKEN = 'user.attempt.secretsecretsecretsecretsecretsecretsecret1';

function fakes(opts: { runFails?: boolean; versions?: string[] } = {}) {
  const ecsCalls: unknown[] = [];
  const s3Calls: unknown[] = [];
  const ecs = {
    send: (cmd: unknown) => {
      ecsCalls.push(cmd);
      if (cmd instanceof RunTaskCommand)
        return Promise.resolve(
          opts.runFails
            ? { tasks: [], failures: [{ reason: 'capacity' }] }
            : { tasks: [{ taskArn: 'arn:task/1' }], failures: [] },
        );
      if (cmd instanceof DescribeTasksCommand)
        return Promise.resolve({ tasks: [{ lastStatus: 'RUNNING' }] });
      return Promise.resolve({});
    },
  };
  const s3 = {
    send: (cmd: unknown) => {
      s3Calls.push(cmd);
      if (cmd instanceof ListObjectVersionsCommand)
        return Promise.resolve({
          Versions: (opts.versions ?? ['v1', 'v2']).map((VersionId) => ({
            Key: `attempts/${ATTEMPT}.env`,
            VersionId,
          })),
          DeleteMarkers: [{ Key: `attempts/${ATTEMPT}.env`, VersionId: 'm1' }],
        });
      return Promise.resolve({});
    },
  };
  return { ecs, s3, ecsCalls, s3Calls };
}

const launch = (l: ReturnType<typeof createEcsLauncher>, targetHost = 'boards.greenhouse.io') =>
  l.launch({
    attemptId: ATTEMPT,
    userId: 'u',
    applicationId: 'a',
    targetHost,
    token: TOKEN,
  });

describe('ecs launcher', () => {
  it('hands the token over in an encrypted env file and passes only its ARN', async () => {
    const f = fakes();
    const out = await launch(createEcsLauncher({ ...f, config }));
    expect(out.taskArn).toBe('arn:task/1');
    const put = f.s3Calls[0] as PutObjectCommand;
    expect(put.input).toMatchObject({
      Bucket: 'handoff-bucket',
      Key: `attempts/${ATTEMPT}.env`,
      ServerSideEncryption: 'aws:kms',
      SSEKMSKeyId: config.kmsKeyId,
    });
    expect(put.input.Body).toBe(`ATTEMPT_TOKEN=${TOKEN}\n`);
    const run = f.ecsCalls[0] as RunTaskCommand;
    // The token is in no RunTask parameter at all (CloudTrail logs them).
    expect(JSON.stringify(run.input)).not.toContain(TOKEN);
    expect(run.input.overrides?.containerOverrides?.[0]).toEqual({
      name: 'runner',
      environmentFiles: [
        { type: 's3', value: `arn:aws:s3:::handoff-bucket/attempts/${ATTEMPT}.env` },
      ],
    });
    expect(run.input.tags).toEqual([
      { key: 'autopilot:role', value: 'auto-runner' },
      { key: 'autopilot:vendor', value: 'greenhouse' },
    ]);
    expect(run.input.startedBy).toBe(ATTEMPT);
    expect(run.input.networkConfiguration?.awsvpcConfiguration?.assignPublicIp).toBe('DISABLED');
  });

  it.each([
    ['boards.greenhouse.io', 'greenhouse', ['subnet-gh-a', 'subnet-gh-b']],
    ['BOARDS.GreenHouse.io.', 'greenhouse', ['subnet-gh-a', 'subnet-gh-b']],
    ['jobs.lever.co', 'lever', ['subnet-lv-a', 'subnet-lv-b']],
    ['jobs.ashbyhq.com', 'ashby', ['subnet-as-a', 'subnet-as-b']],
  ])('CO-17: starts a %s attempt only in the %s subnets', async (host, vendor, subnets) => {
    const f = fakes();
    await launch(createEcsLauncher({ ...f, config }), host);
    const run = f.ecsCalls[0] as RunTaskCommand;
    expect(run.input.networkConfiguration?.awsvpcConfiguration?.subnets).toEqual(subnets);
    expect(run.input.tags).toContainEqual({ key: 'autopilot:vendor', value: vendor });
  });

  it.each([
    'evilboards.greenhouse.io',
    'boards.greenhouse.io.evil.com',
    'greenhouse.io',
    'boards-api.greenhouse.io',
    'jobs.lever.co:443',
    'evil.example',
    '',
  ])('CO-17: refuses %j before writing or starting anything', async (host) => {
    const f = fakes();
    await expect(launch(createEcsLauncher({ ...f, config }), host)).rejects.toBeInstanceOf(
      LaunchRefusedError,
    );
    expect(f.s3Calls).toEqual([]);
    expect(f.ecsCalls).toEqual([]);
  });

  it('CO-17: refuses a vendor with no configured subnets (fail closed)', async () => {
    const f = fakes();
    const bare = { ...config, subnetsByVendor: { ...config.subnetsByVendor, lever: [] } };
    await expect(
      launch(createEcsLauncher({ ...f, config: bare }), 'jobs.lever.co'),
    ).rejects.toBeInstanceOf(LaunchRefusedError);
    expect(f.s3Calls).toEqual([]);
  });

  it('deletes the env file when the task does not start', async () => {
    const f = fakes({ runFails: true });
    await expect(launch(createEcsLauncher({ ...f, config }))).rejects.toThrow();
    expect(f.s3Calls.some((c) => c instanceof DeleteObjectCommand)).toBe(true);
  });

  it('release stops the task and deletes every version and delete marker', async () => {
    const f = fakes({ versions: ['v1', 'v2', 'v3'] });
    const l = createEcsLauncher({ ...f, config });
    await l.release({ attemptId: ATTEMPT, taskArn: 'arn:task/1' });
    expect(f.ecsCalls.some((c) => c instanceof StopTaskCommand)).toBe(true);
    const deleted = f.s3Calls
      .filter((c): c is DeleteObjectCommand => c instanceof DeleteObjectCommand)
      .map((c) => c.input.VersionId)
      .sort();
    expect(deleted).toEqual(['m1', 'v1', 'v2', 'v3']);
  });

  it('release still deletes the file when the task is already gone', async () => {
    const f = fakes();
    f.ecs.send = (cmd: unknown) =>
      cmd instanceof StopTaskCommand
        ? Promise.reject(
            Object.assign(new Error('The referenced task was not found.'), {
              name: 'InvalidParameterException',
            }),
          )
        : Promise.resolve({});
    const l = createEcsLauncher({ ...f, config });
    await l.release({ attemptId: ATTEMPT, taskArn: 'arn:task/1' });
    expect(f.s3Calls.some((c) => c instanceof DeleteObjectCommand)).toBe(true);
  });

  it('T-759: release throws when the task could not be stopped, after deleting the env file', async () => {
    const f = fakes();
    f.ecs.send = (cmd: unknown) =>
      cmd instanceof StopTaskCommand ? Promise.reject(new Error('throttled')) : Promise.resolve({});
    const l = createEcsLauncher({ ...f, config });
    await expect(l.release({ attemptId: ATTEMPT, taskArn: 'arn:task/1' })).rejects.toThrow();
    expect(f.s3Calls.some((c) => c instanceof DeleteObjectCommand)).toBe(true);
  });

  it.each([
    ['a missing cluster', 'ClusterNotFoundException', 'Cluster not found.'],
    ['another refused parameter', 'InvalidParameterException', 'taskId length should be one of'],
    ['a missing resource of another kind', 'ResourceNotFoundException', 'not found'],
    ['a task reported MISSING', 'ServerException', 'MISSING'],
  ])('T-759: release does not take %s for a task that is gone', async (_what, name, message) => {
    const f = fakes();
    f.ecs.send = (cmd: unknown) =>
      cmd instanceof StopTaskCommand
        ? Promise.reject(Object.assign(new Error(message), { name }))
        : Promise.resolve({});
    const l = createEcsLauncher({ ...f, config });
    await expect(l.release({ attemptId: ATTEMPT, taskArn: 'arn:task/1' })).rejects.toThrow();
  });

  it('status reports stopped for a stopped or unknown task', async () => {
    const f = fakes();
    const l = createEcsLauncher({ ...f, config });
    expect(await l.status('arn:task/1')).toBe('running');
    f.ecs.send = () => Promise.resolve({ tasks: [] });
    expect(await l.status('arn:task/1')).toBe('stopped');
  });
});
