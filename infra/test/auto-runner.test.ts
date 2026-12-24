/**
 * T-409 part 3a (docs/design/T-409.md section 5): the Auto runner task has no task role, a
 * read-only root filesystem, no capabilities and no secret in its definition; the attempt token
 * is handed over by an S3 env file that only the execution role reads; and the launcher can
 * start, stop and hand off but not read the hand-off back.
 */
import { App, Stack } from 'aws-cdk-lib';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as ecs from 'aws-cdk-lib/aws-ecs';
import * as kms from 'aws-cdk-lib/aws-kms';
import * as s3 from 'aws-cdk-lib/aws-s3';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { AutoRunner } from '../src/constructs/auto-runner.js';
import {
  asArray,
  build,
  allResources,
  RUNNER_CONTEXT,
  TEST_CONTEXT,
  TEST_IMAGES,
  type CfnResource,
} from './helpers.js';

const built = build(RUNNER_CONTEXT);
const all = allResources(built.stacks.dev.platform);

type Statement = {
  Sid?: string;
  Effect: string;
  Action: string | string[];
  Resource: unknown;
  Condition?: unknown;
};
type Container = {
  Name: string;
  Image: unknown;
  User: string;
  ReadonlyRootFilesystem: boolean;
  Environment: { Name: string; Value: string }[];
  Secrets?: unknown;
  LinuxParameters: { Capabilities: { Drop: string[] }; InitProcessEnabled: boolean };
  MountPoints: { ContainerPath: string }[];
};

const taskDef = all.find(
  ([id, r]) => r.Type === 'AWS::ECS::TaskDefinition' && id.startsWith('AutoRunnerTask'),
)?.[1] as CfnResource;
const props = taskDef.Properties ?? {};
const container = (props.ContainerDefinitions as Container[])[0] as Container;

const statementsFor = (roleIdPrefix: string): Statement[] =>
  all
    .filter(
      ([, r]) =>
        r.Type === 'AWS::IAM::Policy' && JSON.stringify(r.Properties?.Roles).includes(roleIdPrefix),
    )
    .flatMap(([, r]) =>
      asArray((r.Properties?.PolicyDocument as { Statement: Statement[] }).Statement),
    );

describe('auto runner task definition', () => {
  it('has no task role: the container holds no AWS credentials', () => {
    expect(props.TaskRoleArn).toBeUndefined();
    expect(props.ExecutionRoleArn).toBeDefined();
  });

  it('is locked down: read-only root, non-root, no capabilities, scratch only at /tmp', () => {
    expect(container.ReadonlyRootFilesystem).toBe(true);
    expect(container.User).toBe('65532:65532');
    expect(container.LinuxParameters.Capabilities.Drop).toEqual(['ALL']);
    expect(container.LinuxParameters.InitProcessEnabled).toBe(true);
    expect(container.MountPoints.map((m) => m.ContainerPath)).toEqual(['/tmp']);
  });

  it('CO-17: runs the scanned runner image by digest from its own repository', () => {
    const image = JSON.stringify(container.Image);
    // `<runner repository uri>@<digest>`: the URI is a reference to the registry's runner repository.
    expect(image).toContain(`@${TEST_IMAGES.runner}`);
    expect(image).toMatch(/Registryrunner[0-9A-F]{8}/u);
    expect(image).not.toMatch(/:(latest|bootstrap|not-deployed)/u);
    const pull = statementsFor('AutoRunnerExecutionRole').find((s) =>
      asArray(s.Action).includes('ecr:BatchGetImage'),
    );
    expect(JSON.stringify(pull?.Resource)).toMatch(/repository\/autopilot\/runner"?\]?$/u);
  });

  it('carries no token or secret in its definition, and runs as staging in dev', () => {
    expect(container.Secrets).toBeUndefined();
    const names = container.Environment.map((e) => e.Name).sort();
    expect(names).toEqual(['ATTEMPT_API_URL', 'ENV']);
    expect(container.Environment.find((e) => e.Name === 'ENV')?.Value).toBe('staging');
    expect(JSON.stringify(props)).not.toMatch(/ATTEMPT_TOKEN/u);
  });

  it('runs in the runner VPC security group: 443 out only, no ingress', () => {
    const sg = all.find(
      ([id, r]) => r.Type === 'AWS::EC2::SecurityGroup' && id.startsWith('RunnerNetworkRunnerSg'),
    )?.[1];
    const inline = asArray(
      sg?.Properties?.SecurityGroupEgress as { FromPort?: number; ToPort?: number }[],
    );
    const extra = all
      .filter(([, r]) => r.Type === 'AWS::EC2::SecurityGroupEgress')
      .map(([, r]) => r.Properties as { FromPort?: number; ToPort?: number; GroupId?: unknown })
      .filter((p) => JSON.stringify(p.GroupId).includes('RunnerNetworkRunnerSg'));
    expect(inline.length + extra.length).toBeGreaterThan(0);
    for (const e of [...inline, ...extra]) expect(e).toMatchObject({ FromPort: 443, ToPort: 443 });
    expect(sg?.Properties?.SecurityGroupIngress).toBeUndefined();
  });
});

describe('auto runner hand-off', () => {
  it('the execution role reads only attempt env files, and decrypts only via S3 on that bucket', () => {
    const statements = statementsFor('AutoRunnerExecutionRole');
    const read = statements.find((s) => s.Sid === 'ReadAttemptEnvFile');
    expect(read?.Action).toBe('s3:GetObject');
    expect(JSON.stringify(read?.Resource)).toMatch(/attempts\/\*/u);
    const decrypt = statements.find((s) => s.Sid === 'DecryptAttemptEnvFile');
    expect(JSON.stringify(decrypt?.Condition)).toMatch(/kms:ViaService/u);
    expect(JSON.stringify(decrypt?.Condition)).toMatch(/kms:EncryptionContext:aws:s3:arn/u);
    const actions = statements.flatMap((s) => asArray(s.Action)).sort();
    expect(actions).not.toContain('secretsmanager:GetSecretValue');
    expect(actions.some((a) => a.startsWith('ssm:'))).toBe(false);
  });

  it('the launcher can start, stop, hand off and delete, but never read the hand-off back', () => {
    const statements = statementsFor('WorkersTaskRole').filter((s) =>
      [
        'RunAutoRunner',
        'WatchAutoRunner',
        'StopAutoRunner',
        'TagRunnerTasksAtLaunch',
        'PassRunnerExecutionRole',
        'HandOffAttemptEnvFile',
        'ListAttemptEnvFileVersions',
        'EncryptAttemptEnvFile',
      ].includes(s.Sid ?? ''),
    );
    expect(statements.map((s) => s.Sid).sort()).toEqual([
      'EncryptAttemptEnvFile',
      'HandOffAttemptEnvFile',
      'ListAttemptEnvFileVersions',
      'PassRunnerExecutionRole',
      'RunAutoRunner',
      'StopAutoRunner',
      'TagRunnerTasksAtLaunch',
      'WatchAutoRunner',
    ]);
    const handoff = statements.find((s) => s.Sid === 'HandOffAttemptEnvFile');
    expect(asArray(handoff?.Action)).not.toContain('s3:GetObject');
    const list = statements.find((s) => s.Sid === 'ListAttemptEnvFileVersions');
    expect(JSON.stringify(list?.Condition)).toMatch(/s3:prefix/u);
    const kms = statements.find((s) => s.Sid === 'EncryptAttemptEnvFile');
    expect(asArray(kms?.Action)).not.toContain('kms:Decrypt');
  });

  it('the hand-off bucket expires env files within a day and is private and encrypted', () => {
    const bucket = all.find(
      ([id, r]) => r.Type === 'AWS::S3::Bucket' && id.startsWith('AutoRunnerHandoff'),
    )?.[1];
    expect(JSON.stringify(bucket?.Properties?.LifecycleConfiguration)).toMatch(
      /"ExpirationInDays":1/u,
    );
    expect(JSON.stringify(bucket?.Properties?.BucketEncryption)).toMatch(/aws:kms/u);
    expect(JSON.stringify(bucket?.Properties?.PublicAccessBlockConfiguration)).toMatch(
      /"BlockPublicAcls":true/u,
    );
  });
});

describe('auto runner launcher limits', () => {
  const launcher = statementsFor('WorkersTaskRole');
  it('starts only tagged tasks and stops only tasks carrying the runner tag', () => {
    const run = launcher.find((s) => s.Sid === 'RunAutoRunner');
    expect(JSON.stringify(run?.Condition)).toMatch(/aws:RequestTag\/autopilot:role/u);
    const stop = launcher.find((s) => s.Sid === 'StopAutoRunner');
    expect(JSON.stringify(stop?.Condition)).toMatch(/aws:ResourceTag\/autopilot:role/u);
    expect(asArray(stop?.Action)).toEqual(['ecs:StopTask']);
  });
});

describe('auto runner hand-off bucket policy', () => {
  it('denies reading attempt env files to everyone but the execution role', () => {
    const policy = all.find(
      ([id, r]) => r.Type === 'AWS::S3::BucketPolicy' && id.startsWith('AutoRunnerHandoff'),
    )?.[1];
    const statements = asArray(
      (policy?.Properties?.PolicyDocument as { Statement: (Statement & { Principal?: unknown })[] })
        .Statement,
    );
    const deny = statements.find((s) => s.Sid === 'OnlyRunnerExecutionRoleReadsAttemptEnvFiles');
    expect(deny?.Effect).toBe('Deny');
    expect(asArray(deny?.Action)).toEqual(['s3:GetObject', 's3:GetObjectVersion']);
    expect(JSON.stringify(deny?.Condition)).toMatch(/ArnNotEquals/u);
    expect(JSON.stringify(deny?.Condition)).toMatch(/aws:PrincipalArn/u);
  });
});

describe('auto runner is opt-in', () => {
  it('refuses a prod runner that is not marked egress-isolated', () => {
    const stack = new Stack(new App(), 'T', {
      env: { account: '222222222222', region: 'us-east-1' },
    });
    const vpc = new ec2.Vpc(stack, 'V');
    const key = new kms.Key(stack, 'K');
    const props = {
      config: loadConfig('prod', (k) => TEST_CONTEXT[k]),
      vpc,
      cluster: new ecs.Cluster(stack, 'C', { vpc }),
      secretsKey: key,
      logKey: key,
      accessLogs: new s3.Bucket(stack, 'B'),
      attemptApiUrl: 'https://api.internal.example',
    };
    expect(() => new AutoRunner(stack, 'R', props)).toThrow(/egress is isolated/u);
  });

  it('builds for prod only with the runner VPC, both firewalls and the private path', () => {
    const prod = allResources(
      build({ ...RUNNER_CONTEXT, prodAutoRunnerApiUrl: 'https://api.internal.example' }).stacks.prod
        .platform,
    );
    const types = new Set(prod.map(([, r]) => r.Type));
    for (const t of [
      'AWS::NetworkFirewall::Firewall',
      'AWS::Route53Resolver::FirewallRuleGroupAssociation',
      'AWS::EC2::VPCEndpointService',
    ])
      expect(types.has(t)).toBe(true);
  });

  it('is not deployed without its private attempt API URL', () => {
    const plain = build();
    const names = allResources(plain.stacks.dev.platform).map(([id]) => id);
    expect(names.some((id) => id.startsWith('AutoRunner'))).toBe(false);
  });
});
