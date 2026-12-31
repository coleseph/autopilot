import { CfnElement, Names, Stack, Token, Validations } from 'aws-cdk-lib';
import type { IConstruct } from 'constructs';
import type { EnvName } from './config.js';
import {
  GUEST_OBJECT_PREFIX,
  SHARED_OBJECT_PREFIX,
  USER_OBJECT_PREFIXES,
} from './constructs/storage.js';
import { MOBILE_SYMBOLS_PREFIX, mobileSymbolsBucketName } from './names.js';

interface Ack {
  /** Construct path below the stack, e.g. `Edge/Sg`. A trailing `*` matches one path segment by prefix. */
  readonly path: string;
  /** Rule id, or granular finding ids built from the stack (logical ids, account, region). */
  readonly ids: (ctx: Ctx) => string[];
  readonly reason: string;
  readonly only?: 'dev' | 'prod';
}

interface Ctx {
  readonly account: string;
  readonly region: string;
  readonly envName: string;
  /** Account of the previous environment in the promotion order, once configured. */
  readonly previousAccount: string | undefined;
  /** `<LogicalId.Arn>` for the construct at this path, as cdk-nag prints it. */
  readonly arnOf: (path: string) => string;
  /**
   * The same ARN as the platform stack's own resources see it when the construct lives in a nested
   * stack: `<NestedStackLogicalId.Outputs.Name>`, the output CDK creates for the reference.
   */
  readonly arnFromParent: (path: string) => string;
}

const IAM5 = 'AwsSolutions::AwsSolutions-IAM5';
const IAM4 = 'AwsSolutions::AwsSolutions-IAM4';
const res = (r: string): string => `${IAM5}[Resource::${r}]`;

/** T-863: delete every version of visitors' files, in the two buckets that can hold them. */
const guestFiles = (c: Ctx): string[] =>
  ['Storage/Documents', 'Storage/Quarantine'].map((b) =>
    res(`${c.arnOf(b)}/${GUEST_OBJECT_PREFIX}*`),
  );

const RESOURCE_SCOPED =
  'Actions are listed explicitly (no action wildcards; test/policy.test.ts enforces this). The wildcard is ' +
  'only in the resource: objects in one bucket, streams in one log group, repositories under autopilot/, ' +
  'CDK bootstrap roles of this account and region, or an API that has no resource-level permissions.';

/**
 * Every cdk-nag finding we accept, with its reason. Anything not listed fails
 * synth. Findings are acknowledged one by one (granular ids), never whole rules
 * on IAM, so a new wildcard fails until someone writes down why it is needed.
 */
export const ACKNOWLEDGEMENTS: readonly Ack[] = [
  {
    path: 'ServiceConnectTlsStack/ServiceConnectTls/InfrastructureRole',
    ids: () => [res('arn:aws:secretsmanager:*:*:secret:ecs-sc!*')],
    reason:
      'ECS names the Service Connect TLS key secrets itself (ecs-sc!<generated>), so the prefix is the narrowest ' +
      "resource there is. AWS's own managed policy for this role scopes them the same way and adds tag and account " +
      'conditions, which are kept; acm-pca actions are narrowed to the one CA.',
  },
  {
    path: 'Edge/Sg',
    ids: () => ['AwsSolutions::AwsSolutions-EC23'],
    reason: 'Public load balancer: TCP 443 from the internet is its purpose; WAF is attached.',
  },
  {
    path: 'Compute/ApiExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`arn:aws:ecr:${c.region}:${c.account}:repository/autopilot/*`),
      res(`${c.arnOf('Compute/ApiLogs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Compute/WorkersExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`arn:aws:ecr:${c.region}:${c.account}:repository/autopilot/*`),
      res(`${c.arnOf('Compute/WorkersLogs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Compute/PrivacyWorkersExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`arn:aws:ecr:${c.region}:${c.account}:repository/autopilot/*`),
      res(`${c.arnOf('Compute/PrivacyWorkersLogs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  ...[
    'GmailWorkers',
    'CrawlWorkers',
    'Web',
    'Admin',
    'Scanner',
    'EmployerApi',
    'EmployerWeb',
    'EmployerWorker',
  ].map((name): Ack => ({
    path: `Compute/${name}ExecutionRole`,
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`arn:aws:ecr:${c.region}:${c.account}:repository/autopilot/*`),
      res(`${c.arnOf(`Compute/${name}Logs`)}:*`),
    ],
    reason: RESOURCE_SCOPED,
  })),
  {
    path: 'Compute/MigrateExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`${c.arnOf('Compute/MigrateLogs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'MigrateTask',
    ids: () => ['AwsSolutions::AwsSolutions-ECS2'],
    reason:
      'The environment holds only non-secret settings (IAM auth switch, region, database host and login). ' +
      'The task has no password: it signs a short-lived token with its task role.',
  },
  ...[
    'apiTask',
    'webTask',
    'workersTask',
    'privacy-workersTask',
    'gmail-workersTask',
    'crawl-workersTask',
    'adminTask',
    'scannerTask',
    'employer-apiTask',
    'employer-webTask',
    'employer-workerTask',
  ].map((path) => ({
    path,
    ids: () => ['AwsSolutions::AwsSolutions-ECS2'],
    reason:
      'The plain environment holds only settings (hosts, regions, ARNs, bucket names, ports); every ' +
      'credential is a Secrets Manager field injected by the execution role (test/services.test.ts keeps ' +
      'secret names out of it).',
  })),
  {
    path: 'Compute/ApiTaskRole',
    ids: (c) => [
      res(`${c.arnOf('Storage/Documents')}/*`),
      res(`${c.arnOf('Storage/PracticeAudio')}/*`),
      res(`${c.arnOf('Storage/Quarantine')}/users/*`), // T-716 presigned PUT and HEAD only
      res(`${c.arnOf('Storage/Quarantine')}/users/*/audio/*`), // T-602 audio retention tag
      res(`${c.arnOf('Storage/Documents')}/users/*/audio/*`), // T-602 tag on the clean copy
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Compute/WorkersTaskRole',
    ids: (c) => [
      res(`${c.arnOf('Storage/Documents')}/*`),
      res(`${c.arnOf('Storage/Traces')}/*`),
      // T-602: StartTranscriptionJob has no resource type (output bucket, key prefix and KMS key
      // are pinned by condition).
      res('*'),
      res(`arn:aws:transcribe:${c.region}:${c.account}:transcription-job/stt-*`),
      res(`${c.arnOf('Storage/Quarantine')}/users/*/audio/*`),
      res(`${c.arnOf('Storage/Documents')}/users/*/audio/*`),
      res(`${c.arnOf('Storage/Documents')}/stt/*`),
      // T-716 files.scan: quarantine versions, review/ write-only, tagging of the clean copy.
      res(`${c.arnOf('Storage/Quarantine')}/users/*`),
      res(`${c.arnOf('Storage/Quarantine')}/review/*`),
      res(`${c.arnOf('Storage/Documents')}/users/*`),
      // CO-20: put-only into the audit export bucket, two prefixes.
      res(`${c.arnOf('Storage/AuditExport')}/audit/*`),
      res(`${c.arnOf('Storage/AuditExport')}/staff-audit/*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Compute/WorkersTaskRole',
    ids: (c) => {
      // The Auto runner launcher grants exist only where the runner is deployed (T-409 part 3a).
      try {
        return [
          res(
            `arn:aws:ecs:${c.region}:${c.account}:task-definition/autopilot-${c.envName}-auto-runner:*`,
          ),
          res(`arn:aws:ecs:${c.region}:${c.account}:task/<ComputeCluster4F8E5F81>/*`),
          res(`${c.arnFromParent('AutoLane/AutoRunner/Handoff')}/attempts/*`),
        ];
      } catch {
        return [];
      }
    },
    reason:
      'The launcher may start only the runner task definition family, stop and describe tasks of this ' +
      'cluster, and write or delete per-attempt env files under attempts/ in the hand-off bucket (never read them).',
  },
  {
    path: 'AutoLane/AutoRunner/ExecutionRole',
    ids: (c) => [
      res('*'), // ecr:GetAuthorizationToken has no resource-level permissions
      res(`${c.arnOf('AutoLane/AutoRunner/Logs')}:*`),
      res(`${c.arnOf('AutoLane/AutoRunner/Handoff')}/attempts/*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'AutoLane/AWS679f53fac002430cb0da5b7982bd2287',
    ids: () => [
      `${IAM4}[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]`,
      'AwsSolutions::AwsSolutions-L1',
    ],
    reason:
      'The CDK AwsCustomResource singleton (RunnerNetwork reads each AZ firewall endpoint id). It runs only at ' +
      'deploy time, its policy is limited to network-firewall:DescribeFirewall on one firewall, and its ' +
      'runtime is managed by the CDK version this repo pins.',
  },
  {
    path: 'AutoLane/AttemptApi/Nlb',
    ids: () => ['AwsSolutions::AwsSolutions-ELB2'],
    reason:
      'NLB access logs exist only for TLS listeners; this NLB passes TCP through to the internal ALB, which ' +
      'logs every request (access logs on AttemptApi/Alb) after terminating TLS.',
  },
  {
    path: 'AutoLane/AutoRunner/Task',
    ids: () => ['AwsSolutions::AwsSolutions-ECS2'],
    reason:
      'Only ENV and the private attempt API URL are set, neither a secret. The per-attempt token is never ' +
      'in the task definition or in RunTask overrides: it arrives as an env file the execution role reads.',
  },
  {
    path: 'Compute/PrivacyWorkersTaskRole',
    ids: (c) => [
      res(`${c.arnOf('Storage/Documents')}/*`),
      res(`${c.arnOf('Storage/DeletionLedger')}/deletion-ledger/*`),
      res(`${c.arnOf('Storage/Documents')}/exports/*`), // T-210 export archive delete at expiry
      res(`${c.arnOf('Storage/Documents')}/exports-tmp/*`), // T-210 download copy cleanup
      res('*'), // T-602 organizations:DescribeEffectivePolicy (AI opt-out check): no resource type
      res(`${c.arnOf('Storage/Quarantine')}/users/*/audio/*`), // T-602 audio sweeper
      res(`${c.arnOf('Storage/Documents')}/users/*/audio/*`),
      res(`${c.arnOf('Storage/Documents')}/stt/*`),
      // T-701 account deletion: every version under the user prefixes of the three user buckets.
      ...['Storage/Documents', 'Storage/Quarantine', 'Storage/Traces'].flatMap((b) =>
        USER_OBJECT_PREFIXES.map((p) => res(`${c.arnOf(b)}/${p}*`)),
      ),
      ...guestFiles(c),
      res(`${c.arnOf('Storage/Documents')}/${SHARED_OBJECT_PREFIX}*`), // T-969: the sweep of shared copies
      // T-512 (CO-15): the break-glass review reads the database's pgaudit log group, only that one.
      res(
        `arn:aws:logs:${c.region}:${c.account}:log-group:/aws/rds/instance/<DatabasePostgres277EF4CB>/postgresql:*`,
      ),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Storage/AuditVerifierRole',
    ids: (c) => [res(`${c.arnOf('Storage/AuditExport')}/*`)], // CO-20: read the export objects
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Storage/RestoreOperatorRole',
    ids: (c) => [res(`${c.arnOf('Storage/DeletionLedger')}/deletion-ledger/*`), ...guestFiles(c)],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'ResumeSandbox/Role',
    ids: (c) => [
      res('*'), // ec2:CreateNetworkInterface and friends: Lambda VPC attachment, no resource-level ARNs
      res(`${c.arnOf('ResumeSandbox/Logs')}:*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Breakglass/BrokerRole',
    ids: (c) => [res(`${c.arnOf('Breakglass/BrokerLogs')}:*`)],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Breakglass/ReviewerRole',
    ids: (c) => [res(`${c.arnOf('Breakglass/ReviewerLogs')}:*`)],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Bastion/InstanceRole',
    ids: () => [res('*')], // SSM agent channel (ssm/ssmmessages/ec2messages): no resource types
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Breakglass/AccessRole',
    ids: (c) => [res(`arn:aws:ssm:${c.region}:${c.account}:session/*`)],
    reason:
      'Terminate or resume a Session Manager session: the resource is any session, and the ' +
      "ssm:resourceTag/aws:ssmmessages:session-id condition limits it to the caller's own (T-512 CO-15).",
  },
  {
    path: 'Bastion/Instance',
    ids: () => ['AwsSolutions::AwsSolutions-EC29'],
    reason:
      'Dev bastion is stateless and replaced by a deploy; prod sets termination protection (retainData).',
    only: 'dev',
  },
  {
    path: 'GithubDeployRole',
    ids: (c) => [
      res(`arn:aws:iam::${c.account}:role/cdk-hnb659fds-*-role-${c.account}-${c.region}`),
      res('*'), // ecr:GetAuthorizationToken and ecs:DescribeTaskDefinition have no resource-level permissions
      res(`arn:aws:ecs:${c.region}:${c.account}:task-definition/autopilot-${c.envName}-migrate:*`),
      res(`arn:aws:ecs:${c.region}:${c.account}:task/autopilot-${c.envName}/*`),
      res(
        `arn:aws:logs:${c.region}:${c.account}:log-group:/autopilot/${c.envName}/migrate:log-stream:*`,
      ),
      res(
        `arn:aws:cloudformation:${c.region}:${c.account}:stack/Autopilot-${c.envName}-platform/*`,
      ),
      res(`arn:aws:ssm:${c.region}:${c.account}:parameter/autopilot/${c.envName}/deploy/*`),
      // Promotion decrypts the previous registry's image layers through ECR only (kms:ViaService); the
      // key id is unknown here, so the resource is every key of that account in this region.
      ...(c.previousAccount === undefined
        ? []
        : [res(`arn:aws:kms:${c.region}:${c.previousAccount}:key/*`)]),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'MobileSymbolsUploadRole',
    ids: (c) => [
      // T-936 D7: put-only under symbols/ of the phone's symbols bucket; the object key holds the build id.
      res(
        `arn:aws:s3:::${mobileSymbolsBucketName(c.envName, c.account)}/${MOBILE_SYMBOLS_PREFIX}*`,
      ),
      // Encrypts those uploads only through S3 for that bucket (kms:ViaService and the encryption
      // context); the object key id is in the platform stack, so the resource is the account's keys.
      res(`arn:aws:kms:${c.region}:${c.account}:key/*`),
    ],
    reason: RESOURCE_SCOPED,
  },
  {
    path: 'Database/Postgres/MonitoringRole',
    ids: () => [
      `${IAM4}[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AmazonRDSEnhancedMonitoringRole]`,
    ],
    reason:
      'AmazonRDSEnhancedMonitoringRole is the AWS-maintained, minimal policy for RDS enhanced monitoring.',
  },
  {
    path: 'Database/Postgres',
    ids: () => ['AwsSolutions::AwsSolutions-RDS11'],
    reason:
      'Default port kept: the instance is in isolated subnets and reachable only from app security groups.',
  },
  {
    path: 'Database/Postgres',
    ids: () => ['AwsSolutions::AwsSolutions-RDS3'],
    reason: 'Dev runs single-AZ to save cost; prod is Multi-AZ.',
    only: 'dev',
  },
  {
    path: 'LogRetention*',
    ids: () => [
      `${IAM4}[Policy::arn:<AWS::Partition>:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole]`,
      res('*'),
    ],
    reason: 'CDK log-retention helper: sets retention on log groups that RDS creates at runtime.',
  },
  {
    path: 'Secrets/*',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'Vendor-issued API keys and OAuth clients rotate at the vendor (docs/runbooks/infra.md); the DB secret rotates every 30 days.',
  },
  {
    path: 'Mail/Vapid',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'The VAPID key pair identifies this application server to the browsers push services. Replacing it ' +
      'drops every existing push subscription, so it is replaced by hand when a key is exposed (docs/runbooks/notify-mail.md).',
  },
  {
    path: 'Mail/Apns',
    ids: () => ['AwsSolutions::AwsSolutions-SMG4'],
    reason:
      'The APNs auth key is issued by Apple and replaced by hand in the Apple developer account when ' +
      'it is exposed (docs/runbooks/native-push.md); there is no rotation API to call.',
  },
];

function matches(stack: Stack, node: IConstruct, pattern: string): boolean {
  const rel = node.node.path.slice(stack.node.path.length + 1);
  return pattern.endsWith('*')
    ? rel.startsWith(pattern.slice(0, -1)) && !rel.slice(pattern.length - 1).includes('/')
    : rel === pattern;
}

export function applySuppressions(stack: Stack, envName: EnvName, previousAccount?: string): void {
  const ctx: Ctx = {
    // cdk-nag prints unresolved pseudo-parameters as <AWS::AccountId>.
    account: Token.isUnresolved(stack.account) ? '<AWS::AccountId>' : stack.account,
    region: Token.isUnresolved(stack.region) ? '<AWS::Region>' : stack.region,
    envName,
    previousAccount,
    arnOf: (path) => {
      const node = stack.node.findChild(path.split('/')[0] ?? '');
      const target = path
        .split('/')
        .slice(1)
        .reduce<IConstruct>((n, part) => n.node.findChild(part), node);
      const cfn = target.node.defaultChild;
      if (!(cfn instanceof CfnElement)) throw new Error(`No CloudFormation resource at ${path}`);
      return `<${Stack.of(cfn).getLogicalId(cfn)}.Arn>`;
    },
    arnFromParent: (path) => {
      const [first, ...rest] = path.split('/');
      const lane = stack.node.findChild(first ?? '');
      const target = rest.reduce<IConstruct>((n, part) => n.node.findChild(part), lane);
      const cfn = target.node.defaultChild;
      const nestedResource = (lane as unknown as { nestedStackResource?: CfnElement })
        .nestedStackResource;
      if (!(cfn instanceof CfnElement) || nestedResource === undefined)
        throw new Error(`No nested CloudFormation resource at ${path}`);
      return `<${stack.getLogicalId(nestedResource)}.Outputs.${Names.uniqueId(cfn)}Arn>`;
    },
  };
  for (const ack of ACKNOWLEDGEMENTS) {
    if (ack.only !== undefined && ack.only !== envName) continue;
    const targets = stack.node.findAll().filter((n) => n !== stack && matches(stack, n, ack.path));
    if (targets.length === 0) continue;
    const ids = ack.ids(ctx);
    for (const node of targets) {
      for (const id of ids) Validations.of(node).acknowledge({ id, reason: ack.reason });
    }
  }
}
