import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as ses from 'aws-cdk-lib/aws-ses';
import type { Construct } from 'constructs';
import { forwardingHost } from '@autopilot/inbox/job-mail';
import { GATE_METRIC, GATE_NAMESPACE } from '../../lambda/job-mail-gate/metric.js';
import type { EnvConfig } from '../config.js';
import { JobMailCopies } from '../constructs/job-mail-copies.js';
import { JobMailSetupKey } from '../constructs/job-mail-setup-key.js';
import { JobMailChangeAlarm } from '../constructs/job-mail-change-alarm.js';
import { JobMailDns } from '../constructs/job-mail-dns.js';
import { JobMailForward } from '../constructs/job-mail-forward.js';
import { JobMailForwarderAccess } from '../constructs/job-mail-forwarder-access.js';
import { JobMailGate } from '../constructs/job-mail-gate.js';
import {
  APPLICATION_PREFIX,
  FORWARDING_PREFIX,
  JobMailStore,
} from '../constructs/job-mail-store.js';
import { JobMailSorterAccess } from '../constructs/job-mail-sorter-access.js';
import { KeyUseAlarm } from '../constructs/key-use-alarm.js';
import { SecretReadAlarm } from '../constructs/secret-read-alarm.js';
import { apiExecutionRoleName, taskRoleName } from '../org-guardrails.js';
import type { PlatformStack } from './platform-stack.js';

interface JobMailStackProps extends StackProps {
  readonly config: EnvConfig;
  readonly platform: PlatformStack;
}

/** The two services that may open received mail: the sorter (T-1014 part 3) and the forwarder (T-1016). */
const JOB_MAIL_READERS = ['mail-workers', 'mail-forwarder'] as const;
const runbook = 'See docs/runbooks/inbound-mail.md.';
/** Unknown addresses in an hour, all senders together, before the operators hear of it (section 4.1). */
const UNKNOWN_PER_HOUR = 2000;

/**
 * Employers' replies to addresses of ours (T-1013, T-1014 part 1): the domain, the gate and the store.
 * SES runs the gate, then stores the message under the prefix of its way and announces it. Nothing
 * here sends mail, and nothing is received before an operator makes the rule set the active one,
 * which CloudFormation cannot do (docs/runbooks/inbound-mail.md).
 *
 * Its own stack, deployed by hand, because the platform stack is at CloudFormation's resource limit
 * and must never depend on it. The services stack
 * does: it runs the mail service with the image of the deploy. Built only when the environment names a job mail domain.
 */
export class JobMailStack extends Stack {
  public readonly dns: JobMailDns;
  public readonly gate: JobMailGate;
  public readonly store: JobMailStore;
  /** The 7-day readable copies: their bucket and key, apart from the raw mail (T-1015). */
  public readonly copies: JobMailCopies;
  /** The key that seals Gmail's confirmation code until it is shown once (T-1017). */
  public readonly setupKey: JobMailSetupKey;
  /** The mail service's roles; the services stack runs it with the image of the deploy. */
  public readonly sorter: JobMailSorterAccess;
  public readonly domain: string;
  /** The hashes of messages and senders. Read by the sorter only. */
  public readonly messageKey: secretsmanager.Secret;
  /** Sending of forwards (T-1016 section 9): identity, configuration set and the events. */
  public readonly forward: JobMailForward;
  /** The forwarder's roles; the services stack runs it with the image of the deploy. */
  public readonly forwarder: JobMailForwarderAccess;

  constructor(scope: Construct, id: string, props: JobMailStackProps) {
    super(scope, id, props);
    const { config, platform } = props;
    const domain = config.jobMailDomain;
    if (domain === undefined) throw new Error('JobMailStack needs config.jobMailDomain');
    const { name: envName } = config;
    this.domain = domain;
    const ruleSetName = `autopilot-${envName}-job-mail`;
    const receiptRuleArn = `arn:aws:ses:${this.region}:${this.account}:receipt-rule-set/${ruleSetName}:receipt-rule/*`;

    this.dns = new JobMailDns(this, 'Dns', { envName, domain });
    this.store = new JobMailStore(this, 'Store', {
      envName,
      receiptRuleArn,
      alarmTopic: platform.alarmTopic,
      retainData: config.retainData,
    });
    this.copies = new JobMailCopies(this, 'Copies', {
      envName,
      alarmTopic: platform.alarmTopic,
      trailLogGroup: platform.trailLogGroup,
      retainData: config.retainData,
    });
    this.setupKey = new JobMailSetupKey(this, 'SetupKey', {
      envName,
      alarmTopic: platform.alarmTopic,
      trailLogGroup: platform.trailLogGroup,
      retainData: config.retainData,
    });
    // Attached from here: the platform stack must not depend on this one.
    const apiRole = iam.Role.fromRoleName(this, 'ApiTaskRole', taskRoleName(envName, 'api'));
    apiRole.addManagedPolicy(this.copies.apiPolicy);
    apiRole.addManagedPolicy(this.setupKey.apiPolicy);
    const database = platform.database.instance;
    this.gate = new JobMailGate(this, 'Gate', {
      envName,
      domain,
      vpc: platform.network.vpc,
      vpcCidr: config.vpcCidr,
      databaseSecurityGroupId: platform.database.securityGroup.securityGroupId,
      databaseHost: database.dbInstanceEndpointAddress,
      databaseResourceId: database.instanceResourceId ?? '',
      logKey: platform.keys.telemetry,
      secretsKey: platform.keys.secrets,
      retainData: config.retainData,
    });
    // The hashes of messages and senders (T-1017): only the sorter reads it, and unlike the address key it may be replaced.
    this.messageKey = new secretsmanager.Secret(this, 'MessageKey', {
      secretName: `autopilot/${envName}/job-mail-message-key`,
      description: `Autopilot ${envName}: hashes of job mail messages and senders. Read by the mail sorter only`,
      encryptionKey: platform.keys.secrets,
      generateSecretString: { passwordLength: 64, excludePunctuation: true },
      removalPolicy: config.retainData ? RemovalPolicy.RETAIN : RemovalPolicy.DESTROY,
    });
    this.forward = new JobMailForward(this, 'Forward', {
      envName,
      domain,
      zone: this.dns.zone,
      store: this.store,
      secretsKey: platform.keys.secrets,
      retainData: config.retainData,
    });
    this.sorter = new JobMailSorterAccess(this, 'Sorter', {
      envName,
      vpc: platform.network.vpc,
      store: this.store,
      databaseSecurityGroupId: platform.database.securityGroup.securityGroupId,
      databaseResourceId: database.instanceResourceId ?? '',
      logKey: platform.keys.telemetry,
      secretsKey: platform.keys.secrets,
      secrets: [
        this.gate.addressKey,
        this.messageKey,
        this.forward.tripKey,
        platform.appSecrets.secrets['anthropic-api-key'],
      ],
      retainData: config.retainData,
    });
    this.sorter.taskRole.addManagedPolicy(this.copies.sorterPolicy);
    this.sorter.taskRole.addManagedPolicy(this.setupKey.sorterPolicy);
    this.forwarder = new JobMailForwarderAccess(this, 'Forwarder', {
      envName,
      domain,
      vpc: platform.network.vpc,
      store: this.store,
      forward: this.forward,
      databaseSecurityGroupId: platform.database.securityGroup.securityGroupId,
      databaseResourceId: database.instanceResourceId ?? '',
      logKey: platform.keys.telemetry,
      secretsKey: platform.keys.secrets,
      retainData: config.retainData,
    });
    this.addressKeyReaders(envName, platform);
    new SecretReadAlarm(this, 'TripKeyReadByOther', {
      envName,
      trailLogGroup: platform.trailLogGroup,
      topic: platform.alarmTopic,
      name: 'JobMailTripKeyReadByOther',
      secretName: 'job-mail-trip-key',
      allowedRole: this.sorter.executionRole,
      alsoAllowed: [this.forwarder.executionRole],
      description: `Page: something other than the mail sorter or the forwarder read the job mail trip key. ${runbook}`,
    });
    this.receive(domain, ruleSetName, receiptRuleArn);
    this.gateAlarms(envName);
    this.verdictAlarms(envName);
    this.keyAlarm(envName, platform);
    new JobMailChangeAlarm(this, 'Changes', {
      envName,
      trailLogGroup: platform.trailLogGroup,
      store: this.store,
      copies: this.copies,
      hostedZoneId: this.dns.zone.hostedZoneId,
      forwardTopicArn: this.forward.topic.topicArn,
    });
    new CfnOutput(this, 'RuleSetName', {
      description: 'Make it the active one by hand (docs/runbooks/inbound-mail.md)',
      value: ruleSetName,
    });
  }

  private receive(domain: string, ruleSetName: string, receiptRuleArn: string): void {
    const invoke = new lambda.CfnPermission(this, 'SesInvokesGate', {
      action: 'lambda:InvokeFunction',
      functionName: this.gate.fn.functionArn,
      principal: 'ses.amazonaws.com',
      sourceAccount: this.account,
      sourceArn: receiptRuleArn,
    });

    const rules = new ses.CfnReceiptRuleSet(this, 'Rules', { ruleSetName });
    // Two rules because SES matches by host: the way decides the prefix with no code of ours.
    let previous: ses.CfnReceiptRule | undefined;
    for (const [ruleName, host, prefix] of [
      ['application', domain, APPLICATION_PREFIX],
      ['forwarding', forwardingHost(domain), FORWARDING_PREFIX],
    ] as const) {
      const rule = new ses.CfnReceiptRule(this, `Rule-${ruleName}`, {
        ruleSetName,
        ...(previous === undefined ? {} : { after: previous.ref }),
        rule: {
          name: ruleName,
          enabled: true,
          recipients: [host],
          scanEnabled: true,
          // An employer's server without TLS would otherwise lose its reply.
          tlsPolicy: 'Optional',
          actions: [
            {
              lambdaAction: {
                functionArn: this.gate.fn.functionArn,
                invocationType: 'RequestResponse',
              },
            },
            {
              s3Action: {
                bucketName: this.store.bucket.bucketName,
                objectKeyPrefix: prefix,
                topicArn: this.store.topic.topicArn,
              },
            },
          ],
        },
      });
      rule.addResourceDependency(rules);
      // SES tries each permission when the rule is made.
      rule.addResourceDependency(invoke);
      rule.node.addDependency(this.store);
      previous = rule;
    }
  }

  private keyAlarm(envName: string, platform: PlatformStack): void {
    new KeyUseAlarm(this, 'MailKeyUse', {
      envName,
      trailLogGroup: platform.trailLogGroup,
      dataKey: this.store.key,
      topic: platform.alarmTopic,
      name: 'JobMailKeyUsedByOther',
      threshold: 1,
      exceptRoles: JOB_MAIL_READERS.map((r) =>
        iam.Role.fromRoleName(this, `Reader-${r}`, taskRoleName(envName, r)),
      ),
      exceptAwsServices: true,
      eventNames: ['Decrypt', 'GenerateDataKey'],
      description:
        'Page: something other than the mail sorter or the forwarder used the job mail key. Follow docs/runbooks/inbound-mail.md.',
    });
  }

  /**
   * Who reads the address key (Security, T-1017): the gate, the sorter's execution role and the API's
   * execution role. The API's right is attached from here, so that the platform stack does not depend on this one.
   */
  private addressKeyReaders(envName: string, platform: PlatformStack): void {
    const { region } = Stack.of(this);
    const apiExec = iam.Role.fromRoleName(this, 'ApiExecRole', apiExecutionRoleName(envName));
    apiExec.addManagedPolicy(
      new iam.ManagedPolicy(this, 'ApiAddressKeyPolicy', {
        description: 'API execution role: start with the job mail address key; nothing else',
        statements: [
          new iam.PolicyStatement({
            sid: 'AddressKeyRead',
            actions: ['secretsmanager:GetSecretValue'],
            resources: [this.gate.addressKey.secretArn],
          }),
          new iam.PolicyStatement({
            sid: 'AddressKeyOpen',
            actions: ['kms:Decrypt'],
            resources: [platform.keys.secrets.keyArn],
            conditions: {
              StringEquals: { 'kms:ViaService': `secretsmanager.${region}.amazonaws.com` },
            },
          }),
        ],
      }),
    );
    new SecretReadAlarm(this, 'AddressKeyReadByOther', {
      envName,
      trailLogGroup: platform.trailLogGroup,
      topic: platform.alarmTopic,
      name: 'JobMailAddressKeyReadByOther',
      secretName: 'job-mail-address-key',
      allowedRole: this.gate.role,
      alsoAllowed: [this.sorter.executionRole, apiExec],
      description: `Page: something other than the gate, the mail sorter or the API read the job mail address key. It can never be changed. ${runbook}`,
    });
  }

  private gateAlarms(envName: string): void {
    const { fn } = this.gate;
    this.store.page('GateErrors', {
      alarmName: `autopilot-${envName}-job-mail-gate-errors`,
      alarmDescription: `Page: the job mail gate failed or was refused an instance. ${runbook}`,
      metric: new cw.MathExpression({
        expression: 'errors + throttles',
        usingMetrics: {
          errors: fn.metricErrors({ period: Duration.minutes(5) }),
          throttles: fn.metricThrottles({ period: Duration.minutes(5) }),
        },
        period: Duration.minutes(5),
      }),
      threshold: 0,
      evaluationPeriods: 1,
    });
    this.store.page('GateSlow', {
      alarmName: `autopilot-${envName}-job-mail-gate-slow`,
      alarmDescription: `Page: the job mail gate takes over two seconds, so it judges without the database. ${runbook}`,
      metric: fn.metricDuration({ period: Duration.minutes(5), statistic: 'p95' }),
      threshold: 2000,
      evaluationPeriods: 2,
    });
  }

  private verdictAlarms(envName: string): void {
    const verdicts = (reason: string, period: Duration): cw.Metric =>
      new cw.Metric({
        namespace: GATE_NAMESPACE,
        metricName: GATE_METRIC,
        dimensionsMap: { reason },
        statistic: 'Sum',
        period,
      });
    this.store.page('GateBlind', {
      alarmName: `autopilot-${envName}-job-mail-gate-blind`,
      alarmDescription: `Page: the gate got no answer from the database. It stored employers' mail unjudged and stopped forwarded copies. ${runbook}`,
      // A quiet hour may bring mail of only one way, so each way counts.
      metric: new cw.MathExpression({
        expression: 'FILL(kept, 0) + FILL(stopped, 0)',
        usingMetrics: {
          kept: verdicts('no_record_kept', Duration.minutes(5)),
          stopped: verdicts('no_record_stopped', Duration.minutes(5)),
        },
        period: Duration.minutes(5),
      }),
      threshold: 0,
      evaluationPeriods: 1,
    });
    this.store.page('GateUnreadable', {
      alarmName: `autopilot-${envName}-job-mail-gate-unreadable`,
      alarmDescription: `Page: the gate could not read what SES sent it, so forwarded copies are stopped. ${runbook}`,
      metric: verdicts('event_unreadable', Duration.minutes(5)),
      threshold: 0,
      evaluationPeriods: 1,
    });
    this.store.page('UnknownAddresses', {
      alarmName: `autopilot-${envName}-job-mail-unknown`,
      alarmDescription: `Someone may be trying out addresses: over ${String(UNKNOWN_PER_HOUR)} unknown ones in an hour. ${runbook}`,
      metric: verdicts('unknown', Duration.hours(1)),
      threshold: UNKNOWN_PER_HOUR,
      evaluationPeriods: 1,
    });
  }
}
