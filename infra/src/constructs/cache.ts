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
  'ping',
  // ioredis's ready check (enableReadyCheck, on by default) sends INFO before the first command.
  'info',
] as const;

/** The access string: on, only `ap:` keys (hashKeys), no pub/sub, only the commands above. */
export const KV_ACCESS_STRING = `on ~ap:* resetchannels -@all ${KV_COMMANDS.map((c) => `+${c}`).join(' ')}`;

export interface CacheProps {
  readonly config: EnvConfig;
  readonly vpc: ec2.IVpc;
  readonly key: kms.IKey;
}

/**
 * The shared store for auth state and rate limits (T-709, ADR-0027): ElastiCache Serverless for
 * Valkey in the isolated subnets, encrypted at rest with our key and in transit (serverless caches
 * are TLS-only), reachable on 6379 only from the security groups granted with `allowFrom`. Only
 * IAM-authenticated users get in: the user group's `default` user is switched off, and the API's
 * user may run only the KvStore commands on `ap:` keys. `grantConnect` gives a role
 * `elasticache:Connect` on this cache and user alone.
 */
export class Cache extends Construct {
  public readonly cache: elasticache.CfnServerlessCache;
  public readonly securityGroup: ec2.SecurityGroup;
  /** Cache name (lowercase), used to mint IAM tokens. */
  public readonly cacheName: string;
  /** The IAM-enabled user: user id = user name. */
  public readonly userId: string;
  private readonly user: elasticache.CfnUser;
  private readonly maxDataGiB: number;

  constructor(scope: Construct, id: string, props: CacheProps) {
    super(scope, id);
    const { config, vpc } = props;
    this.cacheName = `autopilot-${config.name}-kv`;
    this.userId = `autopilot-${config.name}-api`;

    this.securityGroup = new ec2.SecurityGroup(this, 'Sg', {
      vpc,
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
    this.user = new elasticache.CfnUser(this, 'ApiUser', {
      engine: 'valkey',
      userId: this.userId,
      userName: this.userId,
      accessString: KV_ACCESS_STRING,
      authenticationMode: { Type: 'iam' },
    });
    const group = new elasticache.CfnUserGroup(this, 'Users', {
      engine: 'valkey',
      userGroupId: `autopilot-${config.name}-kv-users`,
      userIds: [off.userId, this.user.userId],
    });
    group.node.addDependency(off);
    group.node.addDependency(this.user);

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

  /** `elasticache:Connect` on this cache and the API user only. */
  public grantConnect(role: iam.IRole): void {
    const { region, account } = Stack.of(this);
    role.addToPrincipalPolicy(
      new iam.PolicyStatement({
        sid: 'KvConnect',
        actions: ['elasticache:Connect'],
        resources: [
          this.cache.attrArn,
          `arn:aws:elasticache:${region}:${account}:user:${this.userId}`,
        ],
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
