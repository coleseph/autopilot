import { Duration, Stack } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as elasticache from 'aws-cdk-lib/aws-elasticache';
import * as iam from 'aws-cdk-lib/aws-iam';
import type * as kms from 'aws-cdk-lib/aws-kms';
import type * as sns from 'aws-cdk-lib/aws-sns';
import { Construct } from 'constructs';
import type { EnvConfig } from '../config.js';

/** Valkey ACL commands the API's KvStore uses (kv-valkey.ts), including those inside its scripts. */
export const KV_COMMANDS = [
  'get',
  'set',
  'del',
  'getdel',
  'incr',
  'eval',
  'evalsha',
  'expire',
  'pexpire',
  'pttl',
  // T-863: sets with a size limit (which different jobs a visitor was shown).
  'sadd',
  'scard',
  'sismember',
  'ping',
  // ioredis's ready check (enableReadyCheck, on by default) sends INFO before the first command.
  'info',
] as const;

const accessString = (keys: string) =>
  `on ~${keys} resetchannels -@all ${KV_COMMANDS.map((c) => `+${c}`).join(' ')}`;

/** The API's access string: on, only `ap:` keys (hashKeys), no pub/sub, only the commands above. */
export const KV_ACCESS_STRING = accessString('ap:*');

/**
 * The workers' access string (T-714): only `crawl:` keys, the shared crawl budget. The workers'
 * user cannot read or overwrite auth state, and the API's user cannot touch the crawl budget.
 */
export const KV_WORKERS_ACCESS_STRING = accessString('crawl:*');

/**
 * The employer API's access string (T-965 part 5): only `emp:` keys, its own rate limits. It can
 * never read or spend the candidate API's `ap:` auth state, and neither can reach its keys.
 */
export const KV_EMPLOYER_ACCESS_STRING = accessString('emp:*');

/** The roles that connect, each as its own IAM-authenticated cache user. */
export type CacheRole = 'api' | 'workers' | 'employer';

export interface CacheProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly key: kms.IKey;
}

/**
 * The shared store for auth state and rate limits (T-709, ADR-0027): ElastiCache Serverless for
 * Valkey in the isolated subnets, encrypted at rest with our key and in transit (serverless caches
 * are TLS-only), reachable on 6379 only from the security groups granted with `allowFrom`. Only
 * IAM-authenticated users get in: the user group's `default` user is switched off, the API's user
 * may run only the KvStore commands on `ap:` keys, and the workers' user (T-714) the same commands
 * on `crawl:` keys only. `grantConnect` gives a role `elasticache:Connect` as its own user alone.
 */
export class Cache extends Construct {
  public readonly cache: elasticache.CfnServerlessCache;
  public readonly securityGroup: ec2.SecurityGroup;
  /** Cache name (lowercase), used to mint IAM tokens. */
  public readonly cacheName: string;
  /** The API's IAM-enabled user: user id = user name. */
  public readonly userId: string;
  /** The workers' IAM-enabled user (T-714), limited to `crawl:` keys. */
  public readonly workersUserId: string;
  /** The employer API's user (T-965), limited to `emp:` keys; only where employer is configured. */
  public readonly employerUserId: string | undefined;
  private readonly maxDataGiB: number;

  constructor(scope: Construct, id: string, props: CacheProps) {
    super(scope, id);
    const { config, vpc } = props;
    this.cacheName = `autopilot-${config.name}-kv`;
    this.userId = `autopilot-${config.name}-api`;
    this.workersUserId = `autopilot-${config.name}-workers`;
    this.employerUserId =
      config.services.employer === undefined ? undefined : `autopilot-${config.name}-employer`;

    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc,
      // Kept as is: changing a security group's description replaces the group.
      description: 'Valkey: ingress only from the API tasks on 6379',
      allowAllOutbound: false,
    });

    const off = new elasticache.CfnUser(this, 'DefaultUser', {
      engine: 'valkey',
      userId: `autopilot-${config.name}-kv-default`,
      userName: 'default',
      accessString: 'off -@all',
      noPasswordRequired: true,
    });
    const api = new elasticache.CfnUser(this, 'ApiUser', {
      engine: 'valkey',
      userId: this.userId,
      userName: this.userId,
      accessString: KV_ACCESS_STRING,
      authenticationMode: { Type: 'iam' },
    });
    const workers = new elasticache.CfnUser(this, 'WorkersUser', {
      engine: 'valkey',
      userId: this.workersUserId,
      userName: this.workersUserId,
      accessString: KV_WORKERS_ACCESS_STRING,
      authenticationMode: { Type: 'iam' },
    });
    const employer =
      this.employerUserId === undefined
        ? undefined
        : new elasticache.CfnUser(this, 'EmployerUser', {
            engine: 'valkey',
            userId: this.employerUserId,
            userName: this.employerUserId,
            accessString: KV_EMPLOYER_ACCESS_STRING,
            authenticationMode: { Type: 'iam' },
          });
    const group = new elasticache.CfnUserGroup(this, 'Users', {
      engine: 'valkey',
      userGroupId: `autopilot-${config.name}-kv-users`,
      userIds: [off.userId, api.userId, workers.userId, ...(employer ? [employer.userId] : [])],
    });
    if (employer !== undefined) group.node.addDependency(employer);
    group.node.addDependency(off);
    group.node.addDependency(api);
    group.node.addDependency(workers);

    const limits = config.cache;
    this.maxDataGiB = limits.maxDataGiB;
    this.cache = new elasticache.CfnServerlessCache(this, 'Valkey', {
      serverlessCacheName: this.cacheName,
      engine: 'valkey',
      majorEngineVersion: '8',
      description: 'Autopilot shared auth state and rate limits (T-709)',
      kmsKeyId: props.key.keyArn,
      subnetIds: vpc.selectSubnets({ subnetType: ec2.SubnetType.PRIVATE_ISOLATED }).subnetIds,
      securityGroupIds: [this.securityGroup.securityGroupId],
      userGroupId: group.userGroupId,
      cacheUsageLimits: {
        dataStorage: { maximum: limits.maxDataGiB, unit: 'GB' },
        ecpuPerSecond: { maximum: limits.maxEcpuPerSecond },
      },
      // Nothing here outlives its TTL; a snapshot would only copy auth state.
      snapshotRetentionLimit: 0,
    });
    this.cache.node.addDependency(group);
  }

  /** Allow one app security group to reach the cache on 6379 (and nothing else). */
  public allowFrom(peer: ec2.SecurityGroup, description: string): void {
    this.securityGroup.addIngressRule(peer, ec2.Port.tcp(6379), description);
    peer.addEgressRule(this.securityGroup, ec2.Port.tcp(6379), 'Valkey');
  }

  /** `elasticache:Connect` on this cache, as that role's own cache user only. */
  public grantConnect(role: iam.IRole, as: CacheRole): void {
    const { region, account } = Stack.of(this);
    const user = { api: this.userId, workers: this.workersUserId, employer: this.employerUserId }[
      as
    ];
    if (user === undefined) throw new Error(`no ${as} cache user in this environment`);
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KvConnect',
        actions: ['elasticache:Connect'],
        resources: [this.cache.attrArn, `arn:aws:elasticache:${region}:${account}:user:${user}`],
      }),
    );
  }

  /** Throttling, connection errors and a near-full cache page the alarm topic. */
  public alarms(envName: string, topic: sns.ITopic): cw.Alarm[] {
    const action = new cwActions.SnsAction(topic);
    const metric = (metricName: string, statistic: string) =>
      new cw.Metric({
        namespace: 'AWS/ElastiCache',
        metricName,
        dimensionsMap: { clusterId: this.cacheName },
        statistic,
        period: Duration.minutes(5),
      });
    const defs: [string, cw.IMetric, number, string][] = [
      [
        'KvThrottled',
        metric('ThrottledCmds', 'Sum'),
        1,
        'Valkey throttled commands: raise the ECPU limit',
      ],
      [
        'KvNearFull',
        metric('BytesUsedForCache', 'Maximum'),
        0.8 * this.maxDataGiB * 1024 ** 3,
        'Valkey data above 80% of its limit',
      ],
    ];
    return defs.map(([id, m, threshold, description]) => {
      const a = new cw.Alarm(this, id, {
        alarmName: `autopilot-${envName}-${id}`,
        alarmDescription: description,
        metric: m,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(action);
      return a;
    });
  }
}
